// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import type { Channel } from "@/lib/types";
import type { RemoteHistoryImported } from "@/lib/tauri";

const events = vi.hoisted(() => new Map<string, (payload: unknown) => void>());
vi.mock("@/hooks/useRemoteTarget", () => ({
	useTauriEvent: (event: string, handler: (payload: unknown) => void) => {
		events.set(event, handler);
	},
}));
const os = vi.hoisted(() => ({ platform: "macos" }));
vi.mock("@/lib/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/platform")>()),
	getPlatform: () => os.platform,
	controlsOthers: () => os.platform !== "tv",
}));
/** The device this one controls, if any, kept the way the app's store keeps it. */
const remote = vi.hoisted(() => {
	let link: { phase: { phase: string } } | null = null;
	const listeners = new Set<() => void>();
	return {
		followed: vi.fn(),
		get: () => link,
		set: (next: typeof link) => {
			link = next;
			listeners.forEach((listener) => listener());
		},
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
});
vi.mock("@/hooks/useRemoteControl", async () => {
	const { useSyncExternalStore } = await import("react");
	return {
		useRemoteControl: () => {
			remote.followed();
			return { link: useSyncExternalStore(remote.subscribe, remote.get) };
		},
	};
});
const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router", () => ({ useNavigate: () => navigate }));
vi.mock("@/lib/tauri", () => ({
	mpvStop: vi.fn(() => Promise.resolve()),
	getPlaybackPosition: vi.fn(),
}));
const target = vi.hoisted(() => ({ load: vi.fn(() => Promise.resolve()) }));
vi.mock("@/lib/remote-target", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/remote-target")>()),
	getMountedPlayer: () => null,
	waitForMountedPlayer: () => Promise.resolve({ load: target.load }),
}));

import { channelsQuery } from "@/lib/queries";
import { getPlaybackPosition } from "@/lib/tauri";
import {
	NOTICE_AWAY,
	NOTICE_ENTER_GUARD,
	NOTICE_FADE,
	NOTICE_LIFE,
	NOTICE_LIFE_NEAR,
} from "@/components/remote/NoticePanel";
import { createTestQueryClient, wrapperFor } from "@/test/query";
import { HistoryImportedNotice } from "./HistoryImportedNotice";

const heat: Channel = {
	id: "xt-tv-movie-8",
	name: "Heat",
	url: "http://panel.example/movie/8.mkv",
	groupTitle: "Films",
	isFavorite: false,
	contentType: "movie",
	sources: [],
} as unknown as Channel;

const tally = { added: 1, updated: 0, unchanged: 0 };
const imported = (extra: Partial<RemoteHistoryImported> = {}): RemoteHistoryImported => ({
	from: "Mac",
	report: {
		history: tally,
		positions: tally,
		favorites: tally,
		pins: tally,
		unmatched: [],
		unmatchedTotal: 0,
		resume: { channelId: heat.id, name: "Heat", position: 1234 },
	},
	favorites: [],
	channel: heat,
	...extra,
});

const show = (event: RemoteHistoryImported) =>
	act(() => events.get("remote://history-imported")!(event));

const saved = (positionSeconds: number, finished = false) => ({
	contentKey: "movie:heat",
	positionSeconds,
	durationSeconds: 7000,
	updatedAt: 1,
	finished,
});

beforeEach(() => {
	navigate.mockClear();
	remote.set(null);
	remote.followed.mockClear();
	target.load.mockClear();
	vi.mocked(getPlaybackPosition).mockReset().mockResolvedValue(saved(1234));
});

afterEach(() => {
	vi.useRealTimers();
	os.platform = "macos";
});

describe("HistoryImportedNotice", () => {
	it("brings a TV remote to the notice, not to Continue watching, and Back closes it", async () => {
		os.platform = "tv";
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(imported());
		const notice = screen.getByRole("status");
		expect(notice).toHaveFocus();
		expect(screen.getByRole("button", { name: /Continue watching Heat/ })).toBeInTheDocument();
		// A center press meant for the player, or a second one after Allow.
		fireEvent.keyDown(notice, { key: "Enter" });
		fireEvent.keyUp(notice, { key: "Enter" });
		await act(async () => {});
		expect(target.load, "nothing plays").not.toHaveBeenCalled();
		expect(navigate).not.toHaveBeenCalled();
		expect(screen.getByRole("status")).toBeInTheDocument();
		// No X: Back closes it.
		expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
		expect(notice.querySelector(".lucide-history")).not.toBeNull();
		fireEvent.keyDown(notice, { key: "Escape" });
		expect(screen.queryByRole("status")).toBeNull();
		expect(target.load, "Back plays nothing").not.toHaveBeenCalled();
		expect(remote.followed, "a TV controls nothing").not.toHaveBeenCalled();
	});

	it("ignores OK on Continue watching for half a second on a TV", async () => {
		vi.useFakeTimers();
		os.platform = "tv";
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(imported());
		await act(async () => {});
		const play = screen.getByRole("button", { name: /Continue watching/ });
		act(() => play.focus());
		act(() => vi.advanceTimersByTime(NOTICE_ENTER_GUARD - 1));
		// fireEvent returns false when the press was cancelled, so no click follows.
		expect(fireEvent.keyDown(play, { key: "Enter" })).toBe(false);
		act(() => vi.advanceTimersByTime(1));
		expect(fireEvent.keyDown(play, { key: "Enter" })).toBe(true);
	});

	it("fades on a TV 4 s after the focus moves off it", () => {
		vi.useFakeTimers();
		os.platform = "tv";
		render(
			<>
				<button type="button">Page</button>
				<HistoryImportedNotice />
			</>,
			{ wrapper: wrapperFor() }
		);
		show(imported());
		act(() => screen.getByRole("button", { name: "Page" }).focus());
		act(() => vi.advanceTimersByTime(NOTICE_AWAY + NOTICE_FADE - 1));
		expect(screen.getByRole("status")).toBeInTheDocument();
		act(() => vi.advanceTimersByTime(1));
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("leaves the focus alone on a TV with nothing to continue, and goes by itself", () => {
		vi.useFakeTimers();
		os.platform = "tv";
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(imported({ channel: undefined }));
		expect(screen.getByRole("status")).not.toHaveFocus();
		act(() => vi.advanceTimersByTime(NOTICE_LIFE + NOTICE_FADE));
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("stays off a TV while it offers to continue, and goes by itself once it doesn't", () => {
		vi.useFakeTimers();
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(imported());
		act(() => vi.advanceTimersByTime(NOTICE_LIFE_NEAR * 10));
		expect(screen.getByRole("button", { name: /Continue watching/ })).toBeInTheDocument();

		act(() => remote.set({ phase: { phase: "connected" } }));
		act(() => vi.advanceTimersByTime(NOTICE_LIFE_NEAR + NOTICE_FADE - 1));
		expect(screen.getByRole("status")).toBeInTheDocument();
		act(() => vi.advanceTimersByTime(1));
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("leaves the focus where it is off a TV", () => {
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(imported());
		expect(screen.getByRole("status")).not.toHaveFocus();
		expect(screen.getByRole("button", { name: /Continue watching/ })).not.toHaveFocus();
	});

	it("says where the history came from and loads the lists again", () => {
		const client = createTestQueryClient();
		const invalidate = vi.spyOn(client, "invalidateQueries");
		const { queryKey } = channelsQuery();
		const other = { ...heat, id: "xt-tv-movie-9" };
		client.setQueryData(queryKey, [heat, other]);
		render(<HistoryImportedNotice />, { wrapper: wrapperFor(client) });
		expect(screen.queryByRole("status")).toBeNull();
		show(imported({ favorites: [heat.id] }));
		expect(screen.getByRole("status")).toHaveTextContent("History added from Mac");
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ["local", "history"] });
		expect(invalidate).toHaveBeenCalledWith({ queryKey: ["local", "pinnedGroups"] });
		// A big library takes a TV a while to load, so only the new favorites change in it.
		expect(invalidate).toHaveBeenCalledTimes(2);
		expect(client.getQueryData(queryKey)).toEqual([{ ...heat, isFavorite: true }, other]);
		expect(target.load, "nothing plays by itself").not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("continues the other device's item here at its place", async () => {
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(imported());
		const resume = await screen.findByRole("button", {
			name: "Continue watching Heat at 20:34",
		});
		expect(resume).toHaveTextContent(/^Continue$/);
		expect(screen.getByText("Heat").parentElement).toHaveTextContent(/^Heat at 20:34$/);
		fireEvent.click(resume);
		await waitFor(() =>
			expect(target.load).toHaveBeenCalledWith(
				{ kind: "local", channel: heat },
				{ startAt: 1234 }
			)
		);
		expect(getPlaybackPosition).toHaveBeenCalledWith("movie:heat");
		expect(navigate).toHaveBeenCalledWith("/player");
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("names the place saved here, which may not be the one sent", async () => {
		vi.mocked(getPlaybackPosition).mockResolvedValue(saved(2000));
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(imported());
		expect(
			await screen.findByRole("button", { name: "Continue watching Heat at 33:20" })
		).toBeInTheDocument();
	});

	it("names no time when it was finished here, or for an import that was replaced", async () => {
		let answer: (p: ReturnType<typeof saved>) => void = () => {};
		vi.mocked(getPlaybackPosition)
			.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
			.mockResolvedValueOnce(saved(6990, true));
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(imported());
		show(imported({ from: "TV" }));
		await waitFor(() => expect(getPlaybackPosition).toHaveBeenCalledTimes(2));
		// The first one's answer comes last and is for an import no longer shown.
		await act(async () => answer(saved(900)));
		expect(screen.getByRole("status")).toHaveTextContent("History added from TV");
		expect(screen.getByRole("button", { name: "Continue watching Heat" })).toBeInTheDocument();
		expect(screen.getByText("Heat").parentElement).toHaveTextContent(/^Heat$/);
	});

	it("starts from the place saved here when it's pressed", async () => {
		vi.mocked(getPlaybackPosition).mockResolvedValue(saved(2000));
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(imported());
		fireEvent.click(screen.getByRole("button", { name: /Continue watching Heat/ }));
		await waitFor(() =>
			expect(target.load).toHaveBeenCalledWith(
				{ kind: "local", channel: heat },
				{ startAt: 2000 }
			)
		);
	});

	it("starts from the beginning when it was finished here or has no place", async () => {
		vi.mocked(getPlaybackPosition).mockResolvedValue(saved(6990, true));
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(imported());
		fireEvent.click(screen.getByRole("button", { name: /Continue watching Heat/ }));
		await waitFor(() => expect(target.load).toHaveBeenCalledTimes(1));
		expect(target.load).toHaveBeenCalledWith(
			{ kind: "local", channel: heat },
			{ startAt: undefined }
		);
		target.load.mockClear();
		vi.mocked(getPlaybackPosition).mockRejectedValue(new Error("no cache"));
		show(imported());
		fireEvent.click(screen.getByRole("button", { name: /Continue watching Heat/ }));
		await waitFor(() => expect(target.load).toHaveBeenCalledTimes(1));
		expect(target.load).toHaveBeenCalledWith(
			{ kind: "local", channel: heat },
			{ startAt: undefined }
		);
	});

	it("leaves the time out when there's no place, and reads nothing for live", async () => {
		const live = { ...heat, id: "xt-live-1", name: "News", contentType: "live" } as Channel;
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(
			imported({
				channel: live,
				report: { ...imported().report, resume: undefined },
			})
		);
		fireEvent.click(screen.getByRole("button", { name: "Continue watching News" }));
		await waitFor(() => expect(target.load).toHaveBeenCalledTimes(1));
		expect(getPlaybackPosition).not.toHaveBeenCalled();
	});

	it("offers nothing to continue without a match, and names an unnamed device", () => {
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(imported({ from: "", channel: undefined }));
		expect(screen.getByRole("status")).toHaveTextContent("History added from another device");
		expect(screen.queryByRole("button", { name: /Continue watching/ })).toBeNull();
	});

	it("has no line for what was added when it was all here already", () => {
		const nothing = { added: 0, updated: 0, unchanged: 4 };
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		show(
			imported({
				channel: undefined,
				report: {
					...imported().report,
					history: nothing,
					positions: nothing,
					favorites: nothing,
					pins: nothing,
				},
			})
		);
		expect(screen.getByRole("status")).toHaveTextContent(/^History added from Mac$/);
		expect(screen.getByRole("status").querySelectorAll("p")).toHaveLength(1);
	});

	it("offers nothing to continue while it controls another device, since it would play here", async () => {
		render(<HistoryImportedNotice />, { wrapper: wrapperFor() });
		for (const phase of ["connected", "reconnecting"]) {
			act(() => remote.set({ phase: { phase } }));
			show(imported());
			await act(async () => {});
			expect(screen.getByRole("status"), phase).toHaveTextContent(
				/^History added from Mac1 title, 1 place, 1 favorite and 1 pinned group$/
			);
			expect(screen.queryByRole("button", { name: /Continue watching/ }), phase).toBeNull();
		}
		// While it only waits to be let in, nothing is controlled yet.
		act(() => remote.set({ phase: { phase: "pending" } }));
		expect(
			await screen.findByRole("button", { name: "Continue watching Heat at 20:34" })
		).toBeInTheDocument();
	});
});
