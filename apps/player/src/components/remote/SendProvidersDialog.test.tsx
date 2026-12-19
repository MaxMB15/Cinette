// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import type { Link } from "@/lib/remote-control";
import { deferred } from "@/test/deferred";
import { createCinetteDestination } from "@/lib/cinette-destination";
import type { KeyService, RemoteTransferNotice } from "@/lib/tauri";
import type { Provider } from "@/lib/types";

const events = vi.hoisted(() => new Map<string, (payload: unknown) => void>());
vi.mock("@/hooks/useRemoteTarget", () => ({
	useTauriEvent: (event: string, handler: (payload: unknown) => void) => {
		events.set(event, handler);
	},
}));
const channels = vi.hoisted(() => ({ providers: [] as Provider[] }));
vi.mock("@/hooks/useChannels", () => ({ useChannels: () => channels }));
const os = vi.hoisted(() => ({ platform: "macos" }));
vi.mock("@/lib/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/platform")>()),
	getPlatform: () => os.platform,
}));
vi.mock("@/lib/tauri", () => ({
	remoteKeyServices: vi.fn(),
	remoteSendProviders: vi.fn(() => Promise.resolve()),
	remoteCancelTransfer: vi.fn(() => Promise.resolve()),
}));

import { remoteCancelTransfer, remoteKeyServices, remoteSendProviders } from "@/lib/tauri";
import { SendProvidersDialog } from "./SendProvidersDialog";

const provider = (id: string, name: string, url = `http://${id}.example`): Provider => ({
	id,
	name,
	type: url.startsWith("file:") ? "m3u" : "xtream",
	url,
	channelCount: 1,
});

const link = (code: string | null = "123456"): Link => ({
	id: 3,
	deviceId: "tv1",
	name: "Living Room",
	deviceType: "fire-tv",
	phase: { phase: "connected" },
	code,
	features: ["providers", "apiKeys"],
	away: false,
	destination: createCinetteDestination("tv1", "Living Room", () => Promise.resolve(1)),
});

const notify = (notice: Partial<RemoteTransferNotice> & { step: string }) =>
	act(() => events.get("remote://transfer")!({ deviceId: "tv1", link: 3, ...notice }));

const onClose = vi.fn();

beforeEach(() => {
	channels.providers = [
		provider("xt-1", "Home"),
		provider("xt-2", "Sports"),
		provider("m3u-f", "Mine", "file:///home/me/a.m3u"),
	];
	onClose.mockClear();
	vi.mocked(remoteSendProviders).mockClear().mockResolvedValue(undefined);
	vi.mocked(remoteCancelTransfer).mockClear();
	// Most of these have no keys to send, and don't wait for the answer.
	vi.mocked(remoteKeyServices)
		.mockReset()
		.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
	vi.useRealTimers();
	os.platform = "macos";
});

/** Picks providers by name and sends them. */
const pickAndSend = (...names: string[]) => {
	for (const name of names) fireEvent.click(screen.getByRole("checkbox", { name }));
	fireEvent.click(screen.getByRole("button", { name: "Send to the TV" }));
};

/** The dialog once it knows which services have a key on this device. */
const showWithKeys = async (saved: KeyService[], to: Partial<Link> = {}) => {
	vi.mocked(remoteKeyServices).mockResolvedValue(saved);
	const view = render(<SendProvidersDialog link={{ ...link(), ...to }} onClose={onClose} />);
	await act(async () => {});
	return view;
};

describe("SendProvidersDialog", () => {
	it("lists the providers, leaving out files on this device", () => {
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		expect(screen.getByRole("dialog")).toHaveTextContent(
			"Send providers and API keys to Living Room"
		);
		expect(screen.getByRole("dialog")).toHaveTextContent("A provider goes with its login.");
		expect(screen.getByRole("dialog")).toHaveTextContent(
			"Only what you pick is sent, once you allow it on the TV."
		);
		expect(screen.getByRole("checkbox", { name: "Home" })).toBeEnabled();
		const mine = screen.getByRole("checkbox", { name: /Mine/ });
		expect(mine).toBeDisabled();
		expect(screen.getByText("A file on this device").tagName).toBe("SPAN");
		expect(screen.queryAllByText("A file on this device")).toHaveLength(1);
		for (const box of screen.getAllByRole("checkbox")) expect(box).not.toBeChecked();
		expect(screen.getByRole("button", { name: "Send to the TV" })).toBeDisabled();
	});

	const NOTHING = "There are no providers or API keys to send.";

	it("says when there's nothing to send, once it knows", async () => {
		channels.providers = [];
		const { unmount } = render(<SendProvidersDialog link={link()} onClose={onClose} />);
		expect(screen.queryByText(NOTHING), "the keys aren't known yet").toBeNull();
		unmount();
		await showWithKeys([]);
		expect(screen.getByText(NOTHING)).toBeInTheDocument();
		expect(screen.queryByRole("group")).toBeNull();
	});

	it("shows only the groups with something in them", async () => {
		const { unmount } = await showWithKeys([]);
		const group = screen.getByRole("group", { name: "Providers" });
		expect(group.querySelector("p"), "no empty line under its name").toBeNull();
		expect(screen.queryByRole("group", { name: "API keys" })).toBeNull();
		expect(screen.queryByText(NOTHING)).toBeNull();
		unmount();
		channels.providers = [];
		await showWithKeys(["openSubtitles"]);
		expect(screen.queryByRole("group", { name: "Providers" })).toBeNull();
		expect(screen.getByRole("group", { name: "API keys" })).toHaveTextContent(
			/^API keysOpenSubtitles API key$/
		);
		expect(screen.getByRole("dialog")).not.toHaveTextContent("goes with its login");
		expect(screen.queryByText(NOTHING)).toBeNull();
	});

	it("has no keys to send when they can't be read", async () => {
		channels.providers = [];
		vi.mocked(remoteKeyServices).mockRejectedValue("store");
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		expect(await screen.findByText(NOTHING)).toBeInTheDocument();
	});

	it("sends only the keys picked, with or without a provider", async () => {
		const { unmount } = await showWithKeys(["omdb", "openSubtitles"]);
		pickAndSend("OMDb API key", "OpenSubtitles API key", "OMDb API key");
		expect(remoteSendProviders).toHaveBeenCalledWith(3, [], ["openSubtitles"]);
		unmount();
		await showWithKeys(["omdb"]);
		pickAndSend("Home", "OMDb API key");
		expect(remoteSendProviders).toHaveBeenLastCalledWith(3, ["xt-1"], ["omdb"]);
	});

	it("doesn't offer a TV Gemini's key", async () => {
		const { unmount } = await showWithKeys(["omdb", "gemini"]);
		expect(screen.queryByRole("checkbox", { name: "Gemini API key" })).toBeNull();
		unmount();
		await showWithKeys(["omdb", "gemini"], { deviceType: "mac" });
		expect(screen.getByRole("checkbox", { name: "Gemini API key" })).toBeEnabled();
	});

	it("says to update a device that can't take keys yet, and offers it none", async () => {
		const update = "Update Cinette on Living Room to send it API keys.";
		const { unmount } = await showWithKeys(["omdb"], { features: ["providers"] });
		const group = screen.getByRole("group", { name: "API keys" });
		expect(group.querySelector("p")).toHaveTextContent(update);
		expect(screen.getByRole("checkbox", { name: "OMDb API key" })).toBeDisabled();
		expect(screen.getByRole("checkbox", { name: "Home" })).toBeEnabled();
		unmount();
		await showWithKeys(["omdb"]);
		expect(screen.getByRole("dialog")).not.toHaveTextContent(update);
	});

	it("shows the keys from the second check when Strict Mode checks twice", async () => {
		const first = deferred<KeyService[]>();
		const second = deferred<KeyService[]>();
		vi.mocked(remoteKeyServices)
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise);
		render(<SendProvidersDialog link={link()} onClose={onClose} />, { wrapper: StrictMode });
		await act(async () => second.resolve(["omdb"]));
		await act(async () => first.resolve(["openSubtitles"]));
		expect(screen.getByRole("checkbox", { name: "OMDb API key" })).toBeInTheDocument();
	});

	it("sends the picked providers, and a second click unpicks one", () => {
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("checkbox", { name: "Sports" }));
		expect(screen.getByRole("checkbox", { name: "Sports" })).toBeChecked();
		fireEvent.click(screen.getByRole("checkbox", { name: "Sports" }));
		expect(screen.getByRole("checkbox", { name: "Sports" })).not.toBeChecked();
		pickAndSend("Home", "Sports");
		expect(remoteSendProviders).toHaveBeenCalledWith(3, ["xt-1", "xt-2"], []);
		expect(screen.getByRole("status")).toHaveTextContent("It's showing a question right now.");
	});

	it("shows the code and counts down while the other device asks", () => {
		vi.useFakeTimers();
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home");
		expect(screen.queryByText(/left to answer/)).toBeNull();
		notify({ step: "pending", expiresInMs: 30_000 });
		expect(screen.getByRole("dialog", { name: "Choose Allow on Living Room" })).toBeVisible();
		expect(screen.getByText("Code 1 2 3 4 5 6")).toBeInTheDocument();
		expect(screen.getByText("30 seconds left to answer")).toBeInTheDocument();
		act(() => vi.advanceTimersByTime(10_000));
		expect(screen.getByText("20 seconds left to answer")).toBeInTheDocument();
	});

	it("leaves the code out when it has none", () => {
		render(<SendProvidersDialog link={link(null)} onClose={onClose} />);
		pickAndSend("Home");
		expect(screen.queryByText(/^Code/)).toBeNull();
	});

	it("shows what became of each provider", () => {
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home", "Sports");
		notify({ step: "progress", transfer: "t", progress: { state: "saving" } });
		expect(screen.getByRole("dialog", { name: "Saving on Living Room" })).toBeVisible();
		expect(screen.queryByText(/^Code/)).toBeNull();
		notify({
			step: "progress",
			transfer: "t",
			progress: {
				state: "providersDone",
				data: {
					providers: [
						{ name: "Home", outcome: "added" },
						{ name: "Sports", outcome: "failed", error: "It didn't load." },
					],
					keys: [{ service: "omdb", outcome: "replaced" }],
				},
			},
		});
		const results = screen.getByRole("list", { name: "Results" });
		expect(results).toHaveTextContent("Home Added");
		expect(results).toHaveTextContent("Sports It didn't load.");
		expect(results).toHaveTextContent("OMDb API key Replaced the old key");
		expect(screen.getByText("It didn't load.")).toHaveClass("text-red-300");
		expect(screen.getByText("Added")).not.toHaveClass("text-red-300");
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		expect(onClose).toHaveBeenCalled();
		expect(remoteCancelTransfer).not.toHaveBeenCalled();
	});

	it("says why the other device didn't take them", () => {
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home");
		notify({ step: "refused", code: "denied" });
		expect(screen.getByRole("alert")).toHaveTextContent("Living Room said no.");
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(onClose).toHaveBeenCalled();
		expect(remoteCancelTransfer).not.toHaveBeenCalled();
	});

	it("says why it couldn't ask", async () => {
		vi.mocked(remoteSendProviders).mockRejectedValue("Pick a provider to send.");
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home");
		await waitFor(() =>
			expect(screen.getByRole("alert")).toHaveTextContent("Pick a provider to send.")
		);
	});

	it("ignores notices for another link", () => {
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home");
		act(() =>
			events.get("remote://transfer")!({
				deviceId: "x",
				link: 9,
				step: "refused",
				code: "denied",
			})
		);
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("cancels a send that's still going when closed", () => {
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(remoteCancelTransfer).toHaveBeenCalledWith(3);
		expect(onClose).toHaveBeenCalled();
	});

	it("says it's too late once the other device is saving, and doesn't cancel", () => {
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home");
		notify({ step: "progress", transfer: "t", progress: { state: "saving" } });
		expect(screen.getByText(/too late to stop it now/)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(onClose).toHaveBeenCalled();
		expect(remoteCancelTransfer).not.toHaveBeenCalled();
	});

	it("says on a TV to keep Cinette open while it waits, until the other device saves", () => {
		os.platform = "tv";
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home");
		notify({ step: "pending", expiresInMs: 30_000 });
		expect(screen.getByText(/Keep Cinette open until it's done/)).toBeInTheDocument();
		notify({ step: "progress", transfer: "t", progress: { state: "saving" } });
		expect(screen.queryByText(/Keep Cinette open/)).toBeNull();
	});

	it("says nothing about staying open on a computer", () => {
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home");
		notify({ step: "pending", expiresInMs: 30_000 });
		expect(screen.queryByText(/Keep Cinette open/)).toBeNull();
		// Not even an empty line in its place.
		expect(screen.getByRole("dialog").querySelectorAll("p:empty")).toHaveLength(0);
	});

	it("counts down from when the other device started asking", () => {
		vi.useFakeTimers();
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home");
		act(() => vi.advanceTimersByTime(10_000));
		notify({ step: "pending", expiresInMs: 30_000 });
		expect(screen.getByText("30 seconds left to answer")).toBeInTheDocument();
	});

	it("lists providers that share a name each on their own line", () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home");
		notify({
			step: "progress",
			transfer: "t",
			progress: {
				state: "providersDone",
				data: {
					providers: [
						{ name: "Home", outcome: "added" },
						{ name: "Home", outcome: "exists" },
					],
					keys: [],
				},
			},
		});
		expect(screen.getAllByRole("listitem")).toHaveLength(2);
		expect(error, "keys are unique").not.toHaveBeenCalled();
		error.mockRestore();
	});

	it("cancels while waiting, but not before sending", () => {
		const { unmount } = render(<SendProvidersDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(remoteCancelTransfer).not.toHaveBeenCalled();
		unmount();
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home");
		notify({ step: "pending", expiresInMs: 30_000 });
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		expect(remoteCancelTransfer).toHaveBeenCalledTimes(1);
	});

	it("keeps the others picked when one is unpicked", () => {
		render(<SendProvidersDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("checkbox", { name: "Home" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Sports" }));
		fireEvent.click(screen.getByRole("checkbox", { name: "Home" }));
		expect(screen.getByRole("checkbox", { name: "Sports" })).toBeChecked();
		fireEvent.click(screen.getByRole("button", { name: "Send to the TV" }));
		expect(remoteSendProviders).toHaveBeenCalledWith(3, ["xt-2"], []);
	});

	it("runs a clock only while it counts down", () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
		const { unmount } = render(<SendProvidersDialog link={link()} onClose={onClose} />);
		pickAndSend("Home");
		expect(vi.getTimerCount(), "nothing to count down yet").toBe(0);
		notify({ step: "pending", expiresInMs: 30_000 });
		expect(vi.getTimerCount()).toBe(1);
		unmount();
		expect(vi.getTimerCount()).toBe(0);
	});
});
