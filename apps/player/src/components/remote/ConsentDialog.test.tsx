// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, waitFor, fireEvent, within } from "@testing-library/react";
import type { EventCallback } from "@tauri-apps/api/event";

const handlers = vi.hoisted(() => new Map<string, EventCallback<unknown>>());
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn((event: string, handler: EventCallback<unknown>) => {
		handlers.set(event, handler);
		return Promise.resolve(() => handlers.delete(event));
	}),
}));

const os = vi.hoisted(() => ({ platform: "macos" }));
vi.mock("@/lib/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/platform")>()),
	getPlatform: () => os.platform,
}));

vi.mock("@/lib/tauri", () => ({
	remoteAnswerConsent: vi.fn(() => Promise.resolve()),
	remotePendingConsent: vi.fn(() => Promise.resolve(null)),
}));

import { remoteAnswerConsent, remotePendingConsent } from "@/lib/tauri";
import { FOCUSABLE } from "@/hooks/useFocusTrap";
import { installPointerEvent } from "@/test/pointer-event";
import { ARM_MS, ConsentDialog } from "./ConsentDialog";

const ask = (request = 3, expiresInMs = 30_000, asked?: object) =>
	act(() =>
		handlers.get("remote://consent")!({
			event: "remote://consent",
			id: 1,
			payload: {
				request,
				deviceId: "abc",
				name: "Max's iPhone",
				deviceType: "iphone",
				code: "042917",
				expiresInMs,
				asked,
			},
		})
	);

const hide = (request: number) =>
	act(() =>
		handlers.get("remote://consent-hidden")!({
			event: "remote://consent-hidden",
			id: 2,
			payload: { request },
		})
	);

const shown = async () => {
	render(<ConsentDialog />);
	await waitFor(() => expect(handlers.size).toBe(2));
};

/** The dialog with fake time, so a test can wait out the arm delay. */
const shownOnFakeTime = async () => {
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
	render(<ConsentDialog />);
	await act(async () => {});
};

const armed = () => act(() => vi.advanceTimersByTime(ARM_MS));

const QUESTION = "Max's iPhone wants to control this Mac";

installPointerEvent();

beforeEach(() => {
	handlers.clear();
	vi.clearAllMocks();
});

afterEach(() => {
	vi.useRealTimers();
	os.platform = "macos";
});

describe("ConsentDialog", () => {
	it("shows nothing until a device asks", async () => {
		await shown();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("names the device, its type and the code", async () => {
		await shown();
		ask();
		const dialog = screen.getByRole("dialog", { name: QUESTION });
		expect(screen.getByText("Max's iPhone").tagName, "the name is set apart").toBe("BDI");
		expect(dialog).toHaveTextContent("Allow it only if your iPhone shows the same code.");
		expect(dialog).toHaveTextContent("Deny also blocks this iPhone.");
		expect(
			[...dialog.querySelectorAll("p > span[aria-hidden]")].map((tile) => tile.textContent)
		).toEqual(["0", "4", "2", "9", "1", "7"]);
		expect(screen.getByText("Code 0 4 2 9 1 7")).toHaveClass("sr-only");
		expect(dialog).toHaveTextContent("30 seconds left to answer");
		expect(
			screen.getByRole("heading", { name: QUESTION }),
			"focus starts on the question, not on a button"
		).toHaveFocus();
		expect(screen.getByRole("button", { name: "Allow" })).toHaveAttribute(
			"aria-disabled",
			"true"
		);
	});

	it("answers nothing when a stray OK lands right as it opens", async () => {
		await shown();
		ask();

		const focused = screen.getByRole("heading", { name: QUESTION });
		expect(focused).toHaveFocus();
		fireEvent.keyDown(focused, { key: "Enter" });
		fireEvent.keyUp(focused, { key: "Enter" });
		fireEvent.click(focused);

		expect(remoteAnswerConsent).not.toHaveBeenCalled();
		expect(screen.getByRole("heading", { name: QUESTION })).toBeInTheDocument();
	});

	it("starts on Allow on a TV, which a center press uses once it has waited", async () => {
		os.platform = "tv";
		await shownOnFakeTime();
		ask(7);
		const allow = screen.getByRole("button", { name: "Allow" });
		expect(allow, "the remote's cursor is on a button it can press").toHaveFocus();
		expect(
			[...screen.getByRole("dialog").querySelectorAll(FOCUSABLE)],
			"the remote moves only between the two answers"
		).toEqual([screen.getByRole("button", { name: "Deny" }), allow]);
		// A center press is a click with no pointer press and no click count.
		fireEvent.click(allow);
		expect(remoteAnswerConsent, "a stray OK right as it opens").not.toHaveBeenCalled();
		armed();
		fireEvent.click(allow);
		expect(remoteAnswerConsent).toHaveBeenCalledWith(7, "allow");
	});

	it("asks about a transfer from a device in control, with the same code", async () => {
		await shown();
		ask(4, 30_000, { kind: "providers", providers: [{ name: "Home", kind: "xtream" }] });
		const dialog = screen.getByRole("dialog", {
			name: "Max's iPhone is sending you a provider",
		});
		expect(screen.getByText("Max's iPhone").tagName).toBe("BDI");
		expect(dialog).toHaveTextContent("Home, Xtream Codes");
		expect(screen.getByText("Code 0 4 2 9 1 7")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Add it" })).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Don't add it" }));
		expect(remoteAnswerConsent).toHaveBeenCalledWith(4, "deny");
	});

	it("names the services whose keys come and the one this device would lose", async () => {
		await shown();
		ask(4, 30_000, {
			kind: "providers",
			providers: [],
			keys: [
				{ service: "omdb", replaces: true },
				{ service: "gemini", replaces: false },
			],
		});
		const dialog = screen.getByRole("dialog", {
			name: "Max's iPhone is sending you 2 API keys",
		});
		expect(dialog).toHaveTextContent("OMDb API key, in place of the one saved here");
		expect(dialog).toHaveTextContent("Gemini API key");
	});

	it("scrolls a long list inside the dialog, so Deny and Allow stay on screen", async () => {
		const providers = Array.from({ length: 40 }, (_, i) => ({
			name: `Provider ${i}`,
			kind: "xtream" as const,
		}));
		await shown();
		ask(4, 30_000, { kind: "providers", providers });
		const dialog = screen.getByRole("dialog");
		const list = within(dialog).getByRole("list");
		expect(list).toHaveTextContent("Provider 39");
		const scrolls = list.closest(".overflow-y-auto")!;
		expect(scrolls).not.toContainElement(screen.getByRole("button", { name: "Add them" }));
	});

	it("allows once it has been on screen for a moment", async () => {
		await shownOnFakeTime();
		ask(7);
		const allow = screen.getByRole("button", { name: "Allow" });
		act(() => vi.advanceTimersByTime(ARM_MS - 250));
		fireEvent.click(allow);
		expect(remoteAnswerConsent, "too soon").not.toHaveBeenCalled();
		armed();
		expect(allow).not.toHaveAttribute("aria-disabled");
		fireEvent.click(allow);
		expect(remoteAnswerConsent).toHaveBeenCalledWith(7, "allow");
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("waits again when the window gains focus", async () => {
		await shownOnFakeTime();
		ask(7);
		armed();
		act(() => window.dispatchEvent(new Event("focus")));
		const allow = screen.getByRole("button", { name: "Allow" });
		expect(allow).toHaveAttribute("aria-disabled", "true");
		fireEvent.click(allow);
		expect(remoteAnswerConsent).not.toHaveBeenCalled();
		armed();
		fireEvent.click(allow);
		expect(remoteAnswerConsent).toHaveBeenCalledWith(7, "allow");
	});

	// On iOS the page gets its focus from the first touch, after the press
	// and before the click.
	it.each([
		["a first touch, which gives the page its focus", "touch", true],
		["a mouse click that brings the window back", "mouse", false],
	])("handles %s", async (_, pointerType, allows) => {
		await shownOnFakeTime();
		ask(7);
		armed();
		const allow = screen.getByRole("button", { name: "Allow" });
		fireEvent.pointerDown(allow, { pointerType });
		act(() => window.dispatchEvent(new Event("focus")));
		fireEvent.click(allow, { detail: 1 });
		expect(vi.mocked(remoteAnswerConsent).mock.calls).toEqual(allows ? [[7, "allow"]] : []);
	});

	it("ignores a touch too soon after the prompt shows or the app comes back", async () => {
		await shownOnFakeTime();
		ask(7);
		const allow = screen.getByRole("button", { name: "Allow" });
		const tap = () => {
			fireEvent.pointerDown(allow, { pointerType: "touch" });
			fireEvent.click(allow, { detail: 1 });
		};
		tap();
		armed();
		act(() => window.dispatchEvent(new Event("focus")));
		tap();
		expect(remoteAnswerConsent).not.toHaveBeenCalled();
		armed();
		tap();
		expect(remoteAnswerConsent).toHaveBeenCalledExactlyOnceWith(7, "allow");
	});

	it("doesn't count an earlier touch for a key pressed as the window comes back", async () => {
		await shownOnFakeTime();
		ask(7);
		armed();
		const allow = screen.getByRole("button", { name: "Allow" });
		fireEvent.pointerDown(allow, { pointerType: "touch" });
		act(() => window.dispatchEvent(new Event("focus")));
		fireEvent.click(allow);
		expect(remoteAnswerConsent).not.toHaveBeenCalled();
	});

	it("works exactly a moment after it shows", async () => {
		await shownOnFakeTime();
		ask(7);
		armed();
		expect(screen.getByRole("button", { name: "Allow" })).not.toHaveAttribute("aria-disabled");
	});

	it("stops listening for focus once it's answered", async () => {
		const added = vi.spyOn(window, "addEventListener");
		const removed = vi.spyOn(window, "removeEventListener");
		await shown();
		ask(7);
		const listener = added.mock.calls.find(([type]) => type === "focus")?.[1];
		expect(listener).toBeDefined();
		fireEvent.click(screen.getByRole("button", { name: "Deny" }));
		expect(removed).toHaveBeenCalledWith("focus", listener);
		added.mockRestore();
		removed.mockRestore();
	});

	it("ignores a click whose press began before the prompt showed", async () => {
		await shownOnFakeTime();
		ask(7);
		armed();
		const allow = screen.getByRole("button", { name: "Allow" });
		fireEvent.click(allow, { detail: 1 });
		expect(remoteAnswerConsent).not.toHaveBeenCalled();
		fireEvent.pointerDown(allow);
		fireEvent.click(allow, { detail: 1 });
		expect(remoteAnswerConsent).toHaveBeenCalledWith(7, "allow");
	});

	it("denies with the button, and Escape or a click outside only dismisses", async () => {
		await shown();
		ask(1);
		fireEvent.click(screen.getByRole("button", { name: "Deny" }));
		expect(remoteAnswerConsent).toHaveBeenLastCalledWith(1, "deny");

		ask(2);
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		expect(remoteAnswerConsent).toHaveBeenLastCalledWith(2, "dismiss");

		ask(3);
		fireEvent.click(screen.getByRole("dialog").parentElement!);
		expect(remoteAnswerConsent).toHaveBeenLastCalledWith(3, "dismiss");
		expect(remoteAnswerConsent).toHaveBeenCalledTimes(3);
	});

	it("shows a request that came before it listened", async () => {
		vi.mocked(remotePendingConsent).mockResolvedValueOnce({
			request: 4,
			deviceId: "abc",
			name: "Max's iPhone",
			deviceType: "iphone",
			code: "042917",
			expiresInMs: 12_000,
		});
		await shown();
		expect(await screen.findByRole("dialog", { name: QUESTION })).toHaveTextContent(
			"12 seconds left to answer"
		);
	});

	it("drops a waiting request that answers after its effect was cleaned up", async () => {
		// StrictMode runs the effect, cleans it up and runs it again, so the
		// first answer belongs to an effect that's gone.
		let first: (pending: Awaited<ReturnType<typeof remotePendingConsent>>) => void = () => {};
		vi.mocked(remotePendingConsent)
			.mockReturnValueOnce(new Promise((r) => (first = r)))
			.mockResolvedValueOnce(null);
		render(
			<StrictMode>
				<ConsentDialog />
			</StrictMode>
		);
		await act(async () => {});
		expect(remotePendingConsent).toHaveBeenCalledTimes(2);
		await act(async () =>
			first({
				request: 4,
				deviceId: "old",
				name: "Old",
				deviceType: "mac",
				code: "111111",
				expiresInMs: 10_000,
			})
		);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("keeps a request an event brought over the older one it asked for", async () => {
		let answer: (pending: Awaited<ReturnType<typeof remotePendingConsent>>) => void = () => {};
		vi.mocked(remotePendingConsent).mockReturnValueOnce(new Promise((r) => (answer = r)));
		await shown();
		ask(5);
		await act(async () =>
			answer({
				request: 4,
				deviceId: "old",
				name: "Old",
				deviceType: "mac",
				code: "111111",
				expiresInMs: 1_000,
			})
		);
		fireEvent.click(screen.getByRole("button", { name: "Deny" }));
		expect(remoteAnswerConsent).toHaveBeenCalledWith(5, "deny");
	});

	it("ignores a hidden request when none is shown", async () => {
		await shown();
		hide(9);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("stops its clock once it's answered", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
		render(<ConsentDialog />);
		await act(async () => {});
		ask(1);
		expect(vi.getTimerCount()).toBeGreaterThan(0);
		fireEvent.click(screen.getByRole("button", { name: "Deny" }));
		expect(vi.getTimerCount()).toBe(0);
	});

	it("goes away when its request is hidden, but not for another one", async () => {
		await shown();
		ask(5);
		hide(4);
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		hide(5);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(remoteAnswerConsent).not.toHaveBeenCalled();
	});

	it("shows the next request in place of the first, waiting again", async () => {
		await shownOnFakeTime();
		ask(1);
		armed();
		ask(2);
		fireEvent.click(screen.getByRole("button", { name: "Allow" }));
		expect(
			remoteAnswerConsent,
			"a double click can't allow the next one"
		).not.toHaveBeenCalled();
		armed();
		fireEvent.click(screen.getByRole("button", { name: "Allow" }));
		expect(remoteAnswerConsent).toHaveBeenCalledWith(2, "allow");
	});

	it("counts down and says when it ran out", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
		render(<ConsentDialog />);
		await act(async () => {});
		ask(1, 2_000);
		expect(screen.getByRole("dialog")).toHaveTextContent("2 seconds left to answer");
		const said = () =>
			Array.from(document.querySelectorAll("[aria-live]")).map((n) => n.textContent);
		expect(said(), "the count isn't read out").toStrictEqual([""]);
		act(() => vi.advanceTimersByTime(1_000));
		expect(screen.getByRole("dialog")).toHaveTextContent("1 second left to answer");
		expect(screen.getByRole("button", { name: "Allow" })).toBeEnabled();
		act(() => vi.advanceTimersByTime(1_000));
		expect(screen.getByRole("dialog")).toHaveTextContent("Expired");
		expect(said()).toStrictEqual(["The request expired."]);
		expect(screen.getByRole("button", { name: "Allow" })).toBeDisabled();
	});

	it("keeps going when answering fails", async () => {
		vi.mocked(remoteAnswerConsent).mockRejectedValueOnce("gone");
		await shownOnFakeTime();
		ask(1);
		armed();
		fireEvent.click(screen.getByRole("button", { name: "Allow" }));
		await act(async () => {});
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});
