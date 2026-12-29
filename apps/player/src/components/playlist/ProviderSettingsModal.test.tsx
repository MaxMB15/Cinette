// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import type { Provider } from "@/lib/types";

vi.mock("@/lib/tauri", () => ({
	refreshEpg: vi.fn(),
	setEpgUrl: vi.fn(),
	detectEpgUrl: vi.fn(),
}));

import { ProviderSettingsModal } from "./ProviderSettingsModal";
import { detectEpgUrl, refreshEpg } from "@/lib/tauri";

const mockRefreshEpg = vi.mocked(refreshEpg);

const provider: Provider = {
	id: "p1",
	name: "My IPTV",
	type: "xtream",
	url: "http://example.com:8080",
	username: "me",
	password: "secret",
	channelCount: 12,
};

const renderModal = (onRefreshNow = vi.fn(), overrides: Partial<Provider> = {}) => {
	const onClose = vi.fn();
	render(
		<ProviderSettingsModal
			provider={{ ...provider, ...overrides }}
			onClose={onClose}
			onRefreshNow={onRefreshNow}
			onUpdateProvider={vi.fn()}
		/>
	);
	return onClose;
};

describe("ProviderSettingsModal", () => {
	beforeEach(() => localStorage.clear());

	afterEach(() => {
		cleanup();
	});

	it("is a dialog that starts on its title, since a field would bring up a phone's keyboard", () => {
		renderModal();
		expect(screen.getByRole("dialog", { name: "Playlist Settings" })).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Playlist Settings" })).toHaveFocus();
	});

	it.each([
		["xtream", "Xtream Codes"],
		["m3u", "M3U playlist"],
	] as const)("says what kind a provider of type %s is", (type, kind) => {
		renderModal(undefined, { type });
		expect(screen.getByText(kind)).toBeInTheDocument();
	});

	it("reads the saved settings once, not on every render", () => {
		const getItem = vi.spyOn(Storage.prototype, "getItem");
		renderModal();
		fireEvent.change(screen.getByDisplayValue("My IPTV"), { target: { value: "Renamed" } });
		const reads = getItem.mock.calls.filter(([key]) => key === "provider-settings-p1");
		expect(reads).toHaveLength(1);
		getItem.mockRestore();
	});

	it("names each field with its label", () => {
		renderModal();
		const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;
		expect(value("Name")).toBe("My IPTV");
		expect(value("Server URL")).toBe("http://example.com:8080");
		expect(value("Username")).toBe("me");
		expect(value("Password")).toBe("secret");
		expect(value("EPG URL")).toBe("");
		expect(value("EPG refresh interval")).toBe("24");
	});

	it("marks the chosen auto-refresh option and shows the interval when on", () => {
		renderModal();
		const group = screen.getByRole("group", { name: "Auto-refresh" });
		const off = within(group).getByRole("button", { name: "Off" });
		const on = within(group).getByRole("button", { name: "On" });
		expect(off.getAttribute("aria-pressed")).toBe("true");
		expect(screen.queryByLabelText("Refresh interval")).toBeNull();

		fireEvent.click(on);
		expect(on.getAttribute("aria-pressed")).toBe("true");
		expect(off.getAttribute("aria-pressed")).toBe("false");
		expect(screen.getByLabelText("Refresh interval")).toBeTruthy();
	});

	it("shows a refresh error under the refresh button", async () => {
		let fail: (e: Error) => void = () => {};
		const onRefreshNow = vi.fn(() => new Promise<void>((_, reject) => (fail = reject)));
		renderModal(onRefreshNow);

		fireEvent.click(screen.getByRole("button", { name: "Refresh now" }));
		const busy = screen.getByRole("button", { name: "Refreshing…" }) as HTMLButtonElement;
		expect(busy.disabled).toBe(true);
		expect(onRefreshNow).toHaveBeenCalledWith("p1");

		fail(new Error("Server unreachable"));
		expect(await screen.findByText("Error: Server unreachable")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Refresh now" })).toBeTruthy();
	});

	it("says so when no EPG URL is found", async () => {
		vi.mocked(detectEpgUrl).mockResolvedValue(null);
		renderModal();
		fireEvent.click(screen.getByRole("button", { name: "Auto-detect" }));
		expect(await screen.findByText("No EPG URL detected")).toBeTruthy();
	});

	it("names only the server of the guide it found", async () => {
		const found = "http://example.com/xmltv.php?username=USER&password=SECRET";
		vi.mocked(detectEpgUrl).mockResolvedValue(found);
		renderModal();
		fireEvent.click(screen.getByRole("button", { name: "Auto-detect" }));
		expect(await screen.findByText("Found the guide on example.com")).toBeInTheDocument();
		expect(screen.getByLabelText("EPG URL")).toHaveValue(found);
		expect(screen.getByRole("dialog")).not.toHaveTextContent(/USER|SECRET/);
	});

	it.each([
		["Server URL", "Show server URL", {}],
		["Playlist URL", "Show playlist URL", { type: "m3u" as const }],
		["EPG URL", "Show EPG URL", { epgUrl: "http://example.com/epg.xml?token=SECRET" }],
	])("hides the %s until its button is pressed", (label, show, overrides) => {
		renderModal(undefined, overrides);
		const input = screen.getByLabelText(label);
		expect(input).toHaveAttribute("type", "password");

		fireEvent.click(screen.getByRole("button", { name: show }));
		expect(input).toHaveAttribute("type", "text");

		fireEvent.change(input, { target: { value: "http://new.test" } });
		expect(input).toHaveValue("http://new.test");
	});

	it("closes on Escape", () => {
		const onClose = renderModal();
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("stays open until a save finishes", async () => {
		let finish: () => void = () => {};
		const onUpdateProvider = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
		const onClose = vi.fn();
		render(
			<ProviderSettingsModal
				provider={provider}
				onClose={onClose}
				onRefreshNow={vi.fn()}
				onUpdateProvider={onUpdateProvider}
			/>
		);
		fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect(onUpdateProvider).toHaveBeenCalledOnce();
		expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();

		const close = screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement;
		expect(close.disabled).toBe(true);
		fireEvent.click(close);
		fireEvent.keyDown(document.body, { key: "Escape" });
		expect(onClose).not.toHaveBeenCalled();

		finish();
		await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
	});
});

/** Presses Refresh EPG and waits for the refresh to finish. */
const refreshGuide = async () => {
	fireEvent.click(screen.getByRole("button", { name: "Refresh EPG" }));
	await waitFor(() => expect(screen.getByRole("button", { name: "Refresh EPG" })).toBeEnabled());
};

describe("ProviderSettingsModal guide refresh", () => {
	beforeEach(() => localStorage.clear());

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("says nothing after a refresh that saved programs", async () => {
		mockRefreshEpg.mockResolvedValue({ saved: 120, runsOut: 1_800_000_000 });
		renderModal();
		await refreshGuide();
		expect(mockRefreshEpg).toHaveBeenCalledExactlyOnceWith("p1");
		expect(screen.queryByText(/no programs/)).toBeNull();
		// The poll then waits from now, and the channel list loads the guide again.
		expect(Number(localStorage.getItem("epg-last-refresh-p1"))).toBeGreaterThan(0);
		expect(localStorage.getItem("epg-runs-out-p1")).toBe("1800000000000");
	});

	it("says when the guide came back empty, as a note rather than an error", async () => {
		mockRefreshEpg.mockResolvedValueOnce({ saved: 0, runsOut: null });
		renderModal();
		await refreshGuide();
		const note = screen.getByText("The guide came back with no programs, so nothing changed.");
		expect(note).toHaveClass("text-muted-foreground");
		expect(note).not.toHaveClass("text-destructive");

		mockRefreshEpg.mockResolvedValueOnce({ saved: 120, runsOut: null });
		await refreshGuide();
		expect(screen.queryByText(/no programs/)).toBeNull();
	});

	it("shows why a refresh failed, and clears it on the next try", async () => {
		mockRefreshEpg.mockRejectedValueOnce("Failed to fetch EPG: timed out");
		renderModal();
		await refreshGuide();
		expect(screen.getByText("Failed to fetch EPG: timed out")).toBeInTheDocument();
		expect(localStorage.getItem("epg-last-refresh-p1")).toBeNull();

		mockRefreshEpg.mockResolvedValueOnce({ saved: 120, runsOut: null });
		await refreshGuide();
		expect(screen.queryByText("Failed to fetch EPG: timed out")).toBeNull();
	});
});
