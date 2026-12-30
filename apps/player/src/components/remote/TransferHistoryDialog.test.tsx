// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { StrictMode } from "react";
import { render, screen, fireEvent, act, waitFor, within } from "@testing-library/react";
import type { Link } from "@/lib/remote-control";
import { createCinetteDestination } from "@/lib/cinette-destination";
import type { RemoteTransferNotice, TransferReport } from "@/lib/tauri";

const events = vi.hoisted(() => new Map<string, (payload: unknown) => void>());
vi.mock("@/hooks/useRemoteTarget", () => ({
	useTauriEvent: (event: string, handler: (payload: unknown) => void) => {
		events.set(event, handler);
	},
}));
const progress = vi.hoisted(() => ({ playing: "ch-7" as string | null }));
vi.mock("@/lib/player-progress", () => ({
	saveProgressNow: vi.fn(() => Promise.resolve(progress.playing)),
}));
const os = vi.hoisted(() => ({ platform: "macos" }));
vi.mock("@/lib/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/platform")>()),
	getPlatform: () => os.platform,
}));
vi.mock("@/lib/tauri", () => ({
	remoteAskHistory: vi.fn(() => Promise.resolve()),
	remoteCancelTransfer: vi.fn(() => Promise.resolve()),
	remoteHistoryCounts: vi.fn(() =>
		Promise.resolve({ history: 12, positions: 3, favorites: 5, pins: 2 })
	),
	remoteStartImport: vi.fn(() => Promise.resolve()),
}));

import { saveProgressNow } from "@/lib/player-progress";
import {
	remoteAskHistory,
	remoteCancelTransfer,
	remoteHistoryCounts,
	remoteStartImport,
} from "@/lib/tauri";
import { TransferHistoryDialog } from "./TransferHistoryDialog";

const link = (code: string | null = "123456"): Link => ({
	id: 3,
	deviceId: "tv1",
	name: "Living Room",
	deviceType: "fire-tv",
	phase: { phase: "connected" },
	code,
	features: ["history"],
	away: false,
	destination: createCinetteDestination("tv1", "Living Room", () => Promise.resolve(1)),
});

const notify = (notice: Partial<RemoteTransferNotice> & { step: string }) =>
	act(() => events.get("remote://transfer")!({ deviceId: "tv1", link: 3, ...notice }));

const tally = (added = 0, updated = 0, unchanged = 0) => ({ added, updated, unchanged });
const report = (extra: Partial<TransferReport> = {}): TransferReport => ({
	history: tally(2),
	positions: tally(),
	favorites: tally(),
	pins: tally(),
	unmatched: [],
	unmatchedTotal: 0,
	...extra,
});

const onClose = vi.fn();

beforeEach(() => {
	onClose.mockClear();
	progress.playing = "ch-7";
	vi.mocked(remoteAskHistory).mockClear().mockResolvedValue(undefined);
	vi.mocked(remoteCancelTransfer).mockClear();
	vi.mocked(remoteHistoryCounts).mockClear();
	vi.mocked(remoteStartImport).mockClear().mockResolvedValue(undefined);
	vi.mocked(saveProgressNow).mockClear();
});

afterEach(() => {
	vi.useRealTimers();
	os.platform = "macos";
});

const status = () => screen.getByRole("status");
/** The rows to copy, with the numbers beside them. */
const rows = () => screen.getAllByRole("checkbox").map((box) => box.closest("label")!.textContent);
const COUNTED = ["History 12 titles, 3 places", "Favorites 5", "Pinned groups 2"];
/** The two ends of the copy, as they read from left to right. */
const ends = () =>
	[...screen.getByRole("button", { name: "Swap direction" }).parentElement!.children].map(
		(end) => end.textContent
	);

describe("TransferHistoryDialog", () => {
	it("shows what this device would send, and what stays behind", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		expect(screen.getByRole("dialog", { name: "Copy history and favorites" })).toBeVisible();
		await waitFor(() => expect(rows()).toEqual(COUNTED));
		expect(remoteHistoryCounts).toHaveBeenCalledWith({
			history: true,
			favorites: true,
			pins: true,
		});
		expect(ends()).toEqual(["FromThis Mac", "", "ToLiving Room"]);
		// The one that gives is blue.
		const tiles = screen.getByRole("dialog").querySelectorAll(".size-11.rounded-xl");
		expect([...tiles].map((tile) => tile.classList.contains("text-primary"))).toEqual([
			true,
			false,
		]);
		expect(screen.getByRole("dialog")).toHaveTextContent(
			"Nothing is deleted on either device. Logins, passwords and API keys aren't copied."
		);
		expect(screen.queryByText(/shows what it has/)).toBeNull();
	});

	it("counts again for what's picked, and copies nothing when nothing is", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("checkbox", { name: /^Favorites/ }));
		await waitFor(() =>
			expect(remoteHistoryCounts).toHaveBeenLastCalledWith({
				history: true,
				favorites: false,
				pins: true,
			})
		);
		fireEvent.click(screen.getByRole("checkbox", { name: /^History/ }));
		fireEvent.click(screen.getByRole("checkbox", { name: /^Pinned groups/ }));
		expect(rows()).toEqual(["History ", "Favorites ", "Pinned groups "]);
		expect(screen.getByRole("button", { name: "Copy to the TV" })).toBeDisabled();
	});

	it("shows the kinds without counts when they can't be read", async () => {
		vi.mocked(remoteHistoryCounts).mockRejectedValueOnce("down");
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		await waitFor(() => expect(remoteHistoryCounts).toHaveBeenCalled());
		expect(rows()).toEqual(["History ", "Favorites ", "Pinned groups "]);
	});

	it("saves the player's place, then sends", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() =>
			expect(remoteAskHistory).toHaveBeenCalledWith(
				3,
				"send",
				{ history: true, favorites: true, pins: true },
				"ch-7"
			)
		);
		expect(saveProgressNow).toHaveBeenCalled();
		expect(screen.getByRole("dialog", { name: "Choose Allow on Living Room" })).toBeVisible();
		expect(status()).toHaveTextContent("It's showing a question right now.");
		expect(screen.getByText("Code 1 2 3 4 5 6")).toBeInTheDocument();
	});

	it("counts down while the other device asks", () => {
		vi.useFakeTimers();
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		act(() => {
			fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		});
		notify({ step: "pending", expiresInMs: 30_000 });
		expect(screen.getByText("30 seconds left to answer")).toBeInTheDocument();
		act(() => vi.advanceTimersByTime(10_000));
		expect(screen.getByText("20 seconds left to answer")).toBeInTheDocument();
	});

	it("shows the progress and then the result, with what didn't match", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		notify({
			step: "progress",
			transfer: "t",
			progress: { state: "sending", data: { done: 2, total: 5 } },
		});
		expect(screen.getByRole("dialog", { name: "Copying to Living Room" })).toBeVisible();
		expect(status()).toHaveTextContent("Sending… 2 of 5");
		const bar = () => screen.getByRole("dialog").querySelector<HTMLElement>('[style*="width"]');
		expect(bar()!.style.width).toBe("40%");
		notify({ step: "progress", transfer: "t", progress: { state: "saving" } });
		expect(status()).toHaveTextContent("Saving…");
		expect(bar(), "nothing to measure any more").toBeNull();
		notify({
			step: "progress",
			transfer: "t",
			progress: {
				state: "done",
				data: report({
					unmatched: [{ name: "Heat", kind: "movie", reason: "missing" }],
					unmatchedTotal: 3,
				}),
			},
		});
		expect(screen.getByRole("dialog", { name: "The TV is up to date" })).toBeVisible();
		expect(screen.getByRole("list", { name: "Copied" })).toHaveTextContent("2 titles copied");
		expect(screen.getByText("3 titles weren't copied")).toBeInTheDocument();
		const unmatched = screen.getByRole("list", { name: "Couldn't match" });
		expect(unmatched).toHaveTextContent("Heat");
		expect(unmatched).toHaveTextContent("and 2 more");
		fireEvent.click(screen.getByRole("button", { name: "Done" }));
		expect(onClose).toHaveBeenCalled();
		expect(remoteCancelTransfer).not.toHaveBeenCalled();
	});

	it("says on a phone to keep Cinette open while it waits and moves, until it's saving", async () => {
		os.platform = "ios";
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		notify({ step: "pending", expiresInMs: 30_000 });
		// A line of its own, in both places.
		expect(screen.getByText(/Keep Cinette open until it's done/).tagName).toBe("P");
		notify({
			step: "progress",
			transfer: "t",
			progress: { state: "sending", data: { done: 1, total: 5 } },
		});
		expect(screen.getByText(/Keep Cinette open until it's done/).tagName).toBe("P");
		notify({ step: "progress", transfer: "t", progress: { state: "saving" } });
		expect(screen.queryByText(/Keep Cinette open/)).toBeNull();
		expect(screen.getByText(/too late to stop it now/)).toBeInTheDocument();
	});

	it("says nothing about staying open on a computer", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		notify({ step: "pending", expiresInMs: 30_000 });
		notify({
			step: "progress",
			transfer: "t",
			progress: { state: "sending", data: { done: 1, total: 5 } },
		});
		expect(screen.queryByText(/Keep Cinette open/)).toBeNull();
		// Not even an empty line in its place.
		expect(screen.getByRole("dialog").querySelectorAll("p:empty")).toHaveLength(0);
	});

	it("leaves out the unmatched list when everything matched", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		notify({ step: "progress", transfer: "t", progress: { state: "done", data: report() } });
		expect(screen.queryByRole("list", { name: "Couldn't match" })).toBeNull();
	});

	it("imports after showing what the other device has", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Swap direction" }));
		expect(ends()).toEqual(["FromLiving Room", "", "ToThis Mac"]);
		expect(screen.getByRole("dialog")).toHaveTextContent(
			"The TV shows what it has once you allow it there."
		);
		fireEvent.click(screen.getByRole("button", { name: "Ask the TV" }));
		await waitFor(() =>
			expect(remoteAskHistory).toHaveBeenCalledWith(
				3,
				"import",
				{ history: true, favorites: true, pins: true },
				null
			)
		);
		expect(saveProgressNow, "only a send saves the place").not.toHaveBeenCalled();
		notify({
			step: "preview",
			transfer: "t9",
			counts: { history: 4, positions: 1, favorites: 2, pins: 0 },
		});
		expect(screen.getByRole("dialog", { name: "Copy from Living Room?" })).toBeVisible();
		expect(
			within(screen.getByRole("list", { name: "What it has" }))
				.getAllByRole("listitem")
				.map((item) => item.textContent)
		).toEqual(["4 titles", "1 place", "2 favorites"]);
		fireEvent.click(screen.getByRole("button", { name: "Copy" }));
		expect(remoteStartImport).toHaveBeenCalledWith(3, "t9");
		expect(status()).toHaveTextContent("Receiving…");
		notify({
			step: "progress",
			transfer: "t9",
			progress: { state: "receiving", data: { received: 1 } },
		});
		expect(screen.getByRole("dialog", { name: "Copying from Living Room" })).toBeVisible();
		expect(status()).toHaveTextContent("Receiving…");
		notify({ step: "progress", transfer: "t9", progress: { state: "done", data: report() } });
		expect(screen.getByRole("dialog", { name: "This Mac is up to date" })).toBeVisible();
	});

	it("says why it couldn't ask, or start", async () => {
		vi.mocked(remoteAskHistory).mockRejectedValueOnce("Not connected to that device.");
		const { unmount } = render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() =>
			expect(screen.getByRole("alert")).toHaveTextContent("Not connected to that device.")
		);
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(onClose).toHaveBeenCalled();
		unmount();

		vi.mocked(remoteStartImport).mockRejectedValueOnce("gone");
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Swap direction" }));
		fireEvent.click(screen.getByRole("button", { name: "Ask the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		notify({
			step: "preview",
			transfer: "t9",
			counts: { history: 0, positions: 0, favorites: 0, pins: 0 },
		});
		fireEvent.click(screen.getByRole("button", { name: "Copy" }));
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("gone"));
	});

	it("says when the other device said no", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		notify({ step: "refused", code: "denied" });
		expect(screen.getByRole("alert")).toHaveTextContent("Living Room said no.");
	});

	it("ignores notices for another link", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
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

	it("cancels a transfer that's going on when closed, but not before or after", async () => {
		const first = render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(remoteCancelTransfer).not.toHaveBeenCalled();
		first.unmount();

		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Swap direction" }));
		fireEvent.click(screen.getByRole("button", { name: "Ask the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		notify({
			step: "preview",
			transfer: "t9",
			counts: { history: 0, positions: 0, favorites: 0, pins: 0 },
		});
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(remoteCancelTransfer).toHaveBeenCalledWith(3);
	});

	it("says it's too late once it's being written, and doesn't cancel", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		notify({
			step: "progress",
			transfer: "t",
			progress: { state: "sending", data: { done: 2, total: 5 } },
		});
		expect(screen.queryByText(/too late to stop it now/)).toBeNull();
		// While it moves, it can still be stopped.
		expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
		notify({ step: "progress", transfer: "t", progress: { state: "saving" } });
		expect(screen.getByText(/too late to stop it now/)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(onClose).toHaveBeenCalled();
		expect(remoteCancelTransfer).not.toHaveBeenCalled();
	});

	it("cancels while waiting or moving too", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(remoteCancelTransfer).toHaveBeenCalledTimes(1);
	});

	it("counts only for a send, and keeps the newest count", async () => {
		let first: (c: unknown) => void = () => {};
		vi.mocked(remoteHistoryCounts).mockImplementationOnce(
			() => new Promise((resolve) => (first = resolve as (c: unknown) => void))
		);
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("checkbox", { name: /^Favorites/ }));
		await waitFor(() => expect(rows()).toEqual([COUNTED[0], "Favorites ", COUNTED[2]]));
		await act(async () => first({ history: 99, positions: 99, favorites: 99, pins: 99 }));
		expect(rows()).toEqual([COUNTED[0], "Favorites ", COUNTED[2]]);
		fireEvent.click(screen.getByRole("button", { name: "Swap direction" }));
		fireEvent.click(screen.getByRole("checkbox", { name: /^Favorites/ }));
		expect(remoteHistoryCounts).toHaveBeenCalledTimes(2);
	});

	it("forgets the counts once they can't be read", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		await waitFor(() => expect(rows()).toEqual(COUNTED));
		vi.mocked(remoteHistoryCounts).mockRejectedValueOnce("down");
		fireEvent.click(screen.getByRole("checkbox", { name: /^Favorites/ }));
		await waitFor(() => expect(rows()).toEqual(["History ", "Favorites ", "Pinned groups "]));
	});

	it("doesn't ask once it's closed while the player saves its place", async () => {
		let saved: (playing: string | null) => void = () => {};
		vi.mocked(saveProgressNow).mockImplementationOnce(
			() => new Promise((resolve) => (saved = resolve))
		);
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		await act(async () => saved("ch-7"));
		expect(remoteAskHistory).not.toHaveBeenCalled();
	});

	it("doesn't ask once it's gone while the player saves its place", async () => {
		let saved: (playing: string | null) => void = () => {};
		vi.mocked(saveProgressNow).mockImplementationOnce(
			() => new Promise((resolve) => (saved = resolve))
		);
		const { unmount } = render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		unmount();
		await act(async () => saved("ch-7"));
		expect(remoteAskHistory).not.toHaveBeenCalled();
	});

	it("withdraws an ask that was closed while it went out", async () => {
		let asked: () => void = () => {};
		vi.mocked(remoteAskHistory).mockImplementationOnce(
			() => new Promise<void>((resolve) => (asked = resolve))
		);
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(remoteCancelTransfer).toHaveBeenCalledTimes(1);
		await act(async () => asked());
		expect(remoteCancelTransfer).toHaveBeenCalledTimes(2);
	});

	it("shows no countdown until the other device asks, nor after it allows", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		expect(screen.queryByText(/left to answer/)).toBeNull();
		notify({ step: "pending", expiresInMs: 30_000 });
		expect(screen.getByText(/left to answer/)).toBeInTheDocument();
		notify({ step: "granted", transfer: "t" });
		expect(screen.queryByText(/left to answer/)).toBeNull();
		expect(status()).toHaveTextContent("Sending…");
		expect(status()).not.toHaveTextContent("of");
	});

	it("doesn't cancel when closed after it finished or failed, and can try again", async () => {
		const first = render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		notify({ step: "progress", transfer: "t", progress: { state: "done", data: report() } });
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(1);
		first.unmount();

		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalledTimes(2));
		notify({ step: "refused", code: "busy" });
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(screen.getByRole("button", { name: "Copy to the TV" })).toBeEnabled();
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalledTimes(3));
		notify({ step: "refused", code: "busy" });
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(2);
		expect(remoteCancelTransfer).not.toHaveBeenCalled();
	});

	it("still asks under StrictMode, which mounts it twice", async () => {
		render(
			<StrictMode>
				<TransferHistoryDialog link={link()} onClose={onClose} />
			</StrictMode>
		);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
	});

	it("can send any one kind alone", () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		const send = () => screen.getByRole("button", { name: "Copy to the TV" });
		fireEvent.click(screen.getByRole("checkbox", { name: /^History/ }));
		fireEvent.click(screen.getByRole("checkbox", { name: /^Favorites/ }));
		expect(send()).toBeEnabled();
		fireEvent.click(screen.getByRole("checkbox", { name: /^Favorites/ }));
		fireEvent.click(screen.getByRole("checkbox", { name: /^Pinned groups/ }));
		expect(send()).toBeEnabled();
	});

	it("goes back to sending, with its counts", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		const swap = screen.getByRole("button", { name: "Swap direction" });
		fireEvent.click(swap);
		expect(rows()).toEqual(["History ", "Favorites ", "Pinned groups "]);
		fireEvent.click(swap);
		await waitFor(() => expect(rows()).toEqual(COUNTED));
		expect(ends()[0]).toBe("FromThis Mac");
		expect(screen.getByRole("button", { name: "Copy to the TV" })).toBeInTheDocument();
	});

	it("reads the code out one digit at a time", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		expect(screen.getByText("Code 1 2 3 4 5 6")).toBeInTheDocument();
	});

	it("lists each unmatched item once, with no line for the rest when there's none", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		const heat = { name: "Heat", kind: "movie" as const, reason: "missing" as const };
		notify({
			step: "progress",
			transfer: "t",
			progress: {
				state: "done",
				data: report({ unmatched: [heat, heat], unmatchedTotal: 2 }),
			},
		});
		const unmatched = screen.getByRole("list", { name: "Couldn't match" });
		expect(within(unmatched).getAllByRole("listitem")).toHaveLength(2);
		expect(error, "keys are unique").not.toHaveBeenCalled();
		error.mockRestore();
	});

	it("counts a single title that didn't match as one", async () => {
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		await waitFor(() => expect(remoteAskHistory).toHaveBeenCalled());
		const unmatched = [{ name: "Heat", kind: "movie" as const, reason: "missing" as const }];
		const data = report({ unmatched, unmatchedTotal: 1 });
		notify({ step: "progress", transfer: "t", progress: { state: "done", data } });
		expect(screen.getByText("1 title wasn't copied")).toBeInTheDocument();
	});

	it("keeps newer counts when an older read fails late", async () => {
		let fail: (e: unknown) => void = () => {};
		vi.mocked(remoteHistoryCounts).mockImplementationOnce(
			() => new Promise((_, reject) => (fail = reject))
		);
		render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		fireEvent.click(screen.getByRole("checkbox", { name: /^Favorites/ }));
		const counted = [COUNTED[0], "Favorites ", COUNTED[2]];
		await waitFor(() => expect(rows()).toEqual(counted));
		await act(async () => fail("down"));
		expect(rows()).toEqual(counted);
	});

	it("runs a clock only while it counts down", async () => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
		const { unmount } = render(<TransferHistoryDialog link={link()} onClose={onClose} />);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Copy to the TV" }));
		});
		expect(vi.getTimerCount(), "nothing to count down yet").toBe(0);
		notify({ step: "pending", expiresInMs: 30_000 });
		expect(vi.getTimerCount()).toBe(1);
		unmount();
		expect(vi.getTimerCount()).toBe(0);
	});
});
