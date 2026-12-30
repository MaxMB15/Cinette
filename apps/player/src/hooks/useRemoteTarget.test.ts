// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import type { EventCallback } from "@tauri-apps/api/event";

const handlers = vi.hoisted(() => new Map<string, EventCallback<unknown>>());
const unlisteners = vi.hoisted(() => [] as ReturnType<typeof vi.fn>[]);
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn((event: string, handler: EventCallback<unknown>) => {
		handlers.set(event, handler);
		const stop = vi.fn(() => handlers.delete(event));
		unlisteners.push(stop);
		return Promise.resolve(stop);
	}),
}));

vi.mock("@/lib/tauri", () => ({
	mpvStop: vi.fn(() => Promise.resolve()),
	remoteFinishCommand: vi.fn(() => Promise.resolve()),
	remoteProgressSaved: vi.fn(() => Promise.resolve()),
	remoteSessions: vi.fn(() => Promise.resolve([])),
	remoteBlocked: vi.fn(() => Promise.resolve([])),
	remoteSetState: vi.fn(() => Promise.resolve()),
}));

const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router", () => ({ useNavigate: () => navigate }));

const channels = vi.hoisted(() => ({ list: [] as Channel[] }));
vi.mock("@/hooks/useChannels", () => ({ useChannels: () => ({ channels: channels.list }) }));

const mpv = vi.hoisted(() => ({ player: null as LocalPlayer | null }));
vi.mock("@/hooks/useMpv", () => ({ useMpv: () => mpv.player }));
vi.mock("@/hooks/useLocalPlayback", async (importOriginal) => {
	const real = await importOriginal<typeof import("./useLocalPlayback")>();
	return { ...real, useLocalPlayback: vi.fn(real.useLocalPlayback) };
});

import { listen } from "@tauri-apps/api/event";
import {
	mpvStop,
	remoteFinishCommand,
	remoteBlocked,
	remoteProgressSaved,
	remoteSessions,
	remoteSetState,
} from "@/lib/tauri";
import { setProgressSaver } from "@/lib/player-progress";
import { channelsQuery, LOCAL, pinnedGroupsQuery, watchHistoryQuery } from "@/lib/queries";
import { remoteSource } from "@/lib/library";
import { createTestQueryClient, wrapperFor } from "@/test/query";
import {
	lastPageChannel,
	usePlayingOnTarget,
	usePublishRemoteState,
	useRemoteBlocked,
	useRemoteSessions,
	useRemoteTarget,
} from "./useRemoteTarget";
import { useLocalPlayback, type LocalPlayer } from "./useLocalPlayback";
import { getMountedPlayer, IDLE_REMOTE_STATE, setMountedPlayer } from "@/lib/remote-target";
import { localCapabilities, type PlaybackDestination, type PlaybackState } from "@/lib/destination";
import type { Channel, PolledMpvState } from "@/lib/types";

const channel: Channel = {
	id: "live-1",
	name: "News",
	url: "http://iptv.example/live/u/p/1.ts",
	groupTitle: "UK",
	isFavorite: false,
	contentType: "live",
	sources: [],
};

const emit = (event: string, payload: unknown) =>
	act(() => {
		handlers.get(event)?.({ event, id: 1, payload });
	});

const session = (connected: boolean) => ({
	sessionId: "s1",
	deviceId: "d1",
	name: "Phone",
	deviceType: "iphone",
	connected,
});

const playingState: PlaybackState = {
	status: "playing",
	item: { title: "News", contentType: "live", ref: "live-1" },
	position: 5,
	positionAt: 0,
	duration: 0,
	volume: 40,
	subtitles: [],
	subtitleId: null,
	audio: [],
	audioId: null,
	connection: "connected",
	error: null,
};

const fakeDestination = () => {
	const listeners = new Set<(s: PlaybackState) => void>();
	let current = playingState;
	const destination = {
		capabilities: localCapabilities(false, 0, 0),
		getState: () => current,
		subscribe: (l: (s: PlaybackState) => void) => {
			listeners.add(l);
			return () => listeners.delete(l);
		},
		load: vi.fn(() => Promise.resolve()),
		play: vi.fn(() => Promise.resolve()),
	};
	const push = (next: PlaybackState) => {
		current = next;
		for (const l of listeners) l(next);
	};
	return {
		destination: destination as unknown as PlaybackDestination,
		listeners,
		push,
		mocks: destination,
	};
};

beforeEach(() => {
	handlers.clear();
	unlisteners.length = 0;
	channels.list = [channel];
	setMountedPlayer(null);
});

afterEach(() => {
	vi.clearAllMocks();
});

/** Makes going to the player page open one, which registers `player`. */
const pageOpens = () => {
	const { destination, mocks } = fakeDestination();
	navigate.mockImplementation(() => setMountedPlayer(destination));
	return mocks;
};

const renderTarget = (client = createTestQueryClient()) =>
	renderHook(() => useRemoteTarget(), { wrapper: wrapperFor(client) });

describe("useRemoteTarget", () => {
	it("saves the player's place when a controller copies history, and says what's open", async () => {
		const stop = setProgressSaver(async () => "live-1");
		renderTarget();
		await waitFor(() => expect(handlers.has("remote://save-progress")).toBe(true));
		emit("remote://save-progress", null);
		await waitFor(() => expect(remoteProgressSaved).toHaveBeenCalledWith("live-1"));
		stop();
	});

	it("answers a save with nothing open", async () => {
		vi.mocked(remoteProgressSaved).mockClear();
		renderTarget();
		await waitFor(() => expect(handlers.has("remote://save-progress")).toBe(true));
		emit("remote://save-progress", null);
		await waitFor(() => expect(remoteProgressSaved).toHaveBeenCalledWith(null));
	});

	it("opens the player for a load when none is open, and plays there", async () => {
		const page = pageOpens();
		renderTarget();
		await waitFor(() => expect(handlers.has("remote://command")).toBe(true));
		emit("remote://command", {
			token: 4,
			command: { action: "load", itemId: "live-1", startAt: 30 },
		});
		await waitFor(() => expect(remoteFinishCommand).toHaveBeenCalledWith(4, "ok"));
		expect(navigate).toHaveBeenCalledWith("/player");
		expect(page.load).toHaveBeenCalledWith({ kind: "local", channel }, { startAt: 30 });
	});

	it("uses the channels as they are when the command comes", async () => {
		pageOpens();
		channels.list = [];
		const { rerender } = renderTarget();
		await waitFor(() => expect(handlers.has("remote://command")).toBe(true));
		channels.list = [channel];
		rerender();
		emit("remote://command", { token: 5, command: { action: "load", itemId: "live-1" } });
		await waitFor(() => expect(remoteFinishCommand).toHaveBeenCalledWith(5, "ok"));
		// One listener each for commands, saves and library changes, not one more per render.
		expect(vi.mocked(listen)).toHaveBeenCalledTimes(3);
	});

	it("sends other commands to the mounted player", async () => {
		const { destination, mocks } = fakeDestination();
		setMountedPlayer(destination);
		renderTarget();
		await waitFor(() => expect(handlers.has("remote://command")).toBe(true));
		emit("remote://command", { token: 6, command: { action: "play", itemId: "live-1" } });
		await waitFor(() => expect(remoteFinishCommand).toHaveBeenCalledWith(6, "ok"));
		expect(mocks.play).toHaveBeenCalledTimes(1);
	});

	it("plays an episode that comes with the command", async () => {
		const episode = { ...channel, id: "ep-1", name: "Pilot", url: "http://x.test/ep1.mkv" };
		const page = pageOpens();
		renderTarget();
		await waitFor(() => expect(handlers.has("remote://command")).toBe(true));
		emit("remote://command", {
			token: 8,
			command: { action: "load", itemId: "ep-1" },
			channel: episode,
		});
		await waitFor(() => expect(remoteFinishCommand).toHaveBeenCalledWith(8, "ok"));
		expect(page.load).toHaveBeenCalledWith(
			{ kind: "local", channel: episode },
			{ startAt: undefined }
		);
	});

	it("gives the player the series of an episode that comes with one", async () => {
		const episode = { ...channel, id: "ep-1", name: "Pilot", url: "http://x.test/ep1.mkv" };
		const page = pageOpens();
		renderTarget();
		await waitFor(() => expect(handlers.has("remote://command")).toBe(true));
		emit("remote://command", {
			token: 10,
			command: { action: "load", itemId: "ep-1" },
			channel: episode,
			episodes: [episode],
		});
		await waitFor(() => expect(remoteFinishCommand).toHaveBeenCalledWith(10, "ok"));
		expect(page.load).toHaveBeenCalledWith(
			{ kind: "local", channel: episode, episodes: [episode] },
			{ startAt: undefined }
		);
	});

	it("counts a movie's source among the movies of its name, as the player lists them", async () => {
		const movie = { ...channel, contentType: "movie" as const, name: "Heat" };
		const copy = { ...movie, id: "heat-2", url: "http://y.test/heat.mkv" };
		channels.list = [movie, copy];
		const page = pageOpens();
		renderTarget();
		await waitFor(() => expect(handlers.has("remote://command")).toBe(true));
		emit("remote://command", {
			token: 13,
			command: { action: "load", itemId: movie.id, source: 1 },
		});
		await waitFor(() => expect(remoteFinishCommand).toHaveBeenCalledWith(13, "ok"));
		expect(page.load).toHaveBeenCalledWith(
			{
				kind: "local",
				channel: { ...movie, url: copy.url, sourceList: [movie.url, copy.url] },
			},
			{ startAt: undefined }
		);
	});

	it("looks in the channel list when the episode is another one", async () => {
		const page = pageOpens();
		renderTarget();
		await waitFor(() => expect(handlers.has("remote://command")).toBe(true));
		emit("remote://command", {
			token: 9,
			command: { action: "load", itemId: "live-1" },
			channel: { ...channel, id: "ep-1", name: "Pilot" },
		});
		await waitFor(() => expect(remoteFinishCommand).toHaveBeenCalledWith(9, "ok"));
		expect(page.load).toHaveBeenCalledWith({ kind: "local", channel }, { startAt: undefined });
	});

	it("stops mpv for a stop when no player page is open", async () => {
		renderTarget();
		await waitFor(() => expect(handlers.has("remote://command")).toBe(true));
		emit("remote://command", { token: 8, command: { action: "stop" } });
		await waitFor(() => expect(remoteFinishCommand).toHaveBeenCalledWith(8, "ok"));
		expect(mpvStop).toHaveBeenCalledTimes(1);
	});

	it("reports what wasn't found", async () => {
		renderTarget();
		await waitFor(() => expect(handlers.has("remote://command")).toBe(true));
		emit("remote://command", { token: 7, command: { action: "load", itemId: "nope" } });
		await waitFor(() => expect(remoteFinishCommand).toHaveBeenCalledWith(7, "notFound"));
		expect(navigate).not.toHaveBeenCalled();
	});

	it("stops listening when unmounted, even before listening started", async () => {
		const view = renderTarget();
		await waitFor(() => expect(unlisteners).toHaveLength(3));
		view.unmount();
		for (const unlisten of unlisteners) expect(unlisten).toHaveBeenCalledTimes(1);

		let resolve: (stop: () => void) => void = () => {};
		vi.mocked(listen).mockImplementationOnce(
			() => new Promise((r) => (resolve = r as typeof resolve))
		);
		const early = renderTarget();
		early.unmount();
		const stop = vi.fn();
		await act(async () => resolve(stop));
		expect(stop).toHaveBeenCalledTimes(1);
	});

	it("shows a favorite a controller changed in this device's channels", async () => {
		const client = createTestQueryClient();
		const { queryKey } = channelsQuery(LOCAL);
		client.setQueryData(queryKey, [channel, { ...channel, id: "live-2" }]);
		renderTarget(client);
		await waitFor(() => expect(handlers.has("remote://library-changed")).toBe(true));
		const changed = (answer: unknown) =>
			emit("remote://library-changed", {
				call: { name: "toggleFavorite", id: "live-1" },
				answer,
			});

		changed(true);
		expect(client.getQueryData(queryKey)?.map((c) => c.isFavorite)).toEqual([true, false]);
		changed(false);
		expect(client.getQueryData(queryKey)?.map((c) => c.isFavorite)).toEqual([false, false]);
	});

	it("reloads the pinned groups a controller pinned or unpinned", async () => {
		const client = createTestQueryClient();
		const changed = pinnedGroupsQuery("p1", "live").queryKey;
		const other = pinnedGroupsQuery("p1", "movie").queryKey;
		renderTarget(client);
		await waitFor(() => expect(handlers.has("remote://library-changed")).toBe(true));
		for (const name of ["pinGroup", "unpinGroup"]) {
			client.setQueryData(changed, []);
			client.setQueryData(other, []);
			emit("remote://library-changed", {
				call: { name, providerId: "p1", contentType: "live", group: "News", order: 0 },
				answer: null,
			});
			expect(client.getQueryState(changed)?.isInvalidated).toBe(true);
			expect(client.getQueryState(other)?.isInvalidated).toBe(false);
		}
	});

	it("reloads this device's history after a controller changes it", async () => {
		const client = createTestQueryClient();
		const local = watchHistoryQuery(20).queryKey;
		const remote = watchHistoryQuery(20, undefined, remoteSource(2)).queryKey;
		renderTarget(client);
		await waitFor(() => expect(handlers.has("remote://library-changed")).toBe(true));
		for (const call of [
			{ name: "deleteHistory", channelId: "live-1" },
			{ name: "deleteHistorySeries", seriesTitle: "Show" },
			{ name: "clearHistory" },
		]) {
			client.setQueryData(local, []);
			client.setQueryData(remote, []);
			emit("remote://library-changed", { call, answer: null });
			expect(client.getQueryState(local)?.isInvalidated).toBe(true);
			expect(client.getQueryState(remote)?.isInvalidated).toBe(false);
		}
	});

	it("survives a failure to listen", async () => {
		vi.mocked(listen).mockRejectedValueOnce(new Error("no Tauri"));
		const view = renderTarget();
		await act(async () => {});
		view.unmount();
	});
});

describe("useRemoteSessions", () => {
	it("starts from the backend's list and follows the events", async () => {
		vi.mocked(remoteSessions).mockResolvedValueOnce([session(true)]);
		const { result } = renderHook(() => useRemoteSessions());
		await waitFor(() => expect(result.current).toEqual([session(true)]));
		await waitFor(() => expect(handlers.has("remote://sessions")).toBe(true));
		emit("remote://sessions", [session(false)]);
		expect(result.current).toEqual([session(false)]);
	});

	it("takes anything but a list from the backend as none", async () => {
		vi.mocked(remoteSessions).mockResolvedValueOnce(undefined as never);
		const { result } = renderHook(() => useRemoteSessions());
		await act(async () => {});
		expect(result.current).toEqual([]);
	});

	it("stays empty where remote control doesn't run", async () => {
		vi.mocked(remoteSessions).mockRejectedValueOnce("unavailable");
		const { result } = renderHook(() => useRemoteSessions());
		await act(async () => {});
		expect(result.current).toEqual([]);
	});

	it("keeps the newest list when a first load answers late", async () => {
		// StrictMode mounts twice, so the first load's answer comes for a
		// mount that has gone.
		let late: (list: ReturnType<typeof session>[]) => void = () => {};
		vi.mocked(remoteSessions)
			.mockImplementationOnce(() => new Promise((r) => (late = r)))
			.mockResolvedValueOnce([session(true)]);
		const { result } = renderHook(() => useRemoteSessions(), { wrapper: StrictMode });
		await waitFor(() => expect(result.current).toEqual([session(true)]));
		await act(async () => late([session(false)]));
		expect(result.current).toEqual([session(true)]);
	});

	it("ignores a list that arrives after unmounting", async () => {
		let resolve: (list: ReturnType<typeof session>[]) => void = () => {};
		vi.mocked(remoteSessions).mockImplementationOnce(() => new Promise((r) => (resolve = r)));
		const { result, unmount } = renderHook(() => useRemoteSessions());
		unmount();
		await act(async () => resolve([session(true)]));
		expect(result.current).toEqual([]);
	});
});

describe("useRemoteBlocked", () => {
	it("starts from the backend's list and follows its own event", async () => {
		const den = { deviceId: "d1", name: "Den" };
		vi.mocked(remoteBlocked).mockResolvedValueOnce([den]);
		const { result } = renderHook(() => useRemoteBlocked());
		await waitFor(() => expect(result.current).toEqual([den]));
		await waitFor(() => expect(handlers.has("remote://blocked")).toBe(true));
		emit("remote://sessions", [session(true)]);
		expect(result.current).toEqual([den]);
		emit("remote://blocked", []);
		expect(result.current).toEqual([]);
	});
});

describe("usePublishRemoteState", () => {
	it("leaves the page's channel for a hand-off, even once the page closes", () => {
		const { destination } = fakeDestination();
		const view = renderHook(() => usePublishRemoteState(destination, channel));
		expect(lastPageChannel()).toBe(channel);
		view.unmount();
		expect(lastPageChannel()).toBe(channel);
	});

	it("registers the player while mounted", () => {
		const { destination } = fakeDestination();
		const view = renderHook(() => usePublishRemoteState(destination, channel));
		expect(getMountedPlayer()).toBe(destination);
		view.unmount();
		expect(getMountedPlayer()).toBeNull();
	});

	it("registers the player the page uses now", () => {
		const first = fakeDestination().destination;
		const second = fakeDestination().destination;
		const view = renderHook(({ player }) => usePublishRemoteState(player, channel), {
			initialProps: { player: first },
		});
		view.rerender({ player: second });
		expect(getMountedPlayer()).toBe(second);
		view.unmount();
	});

	it("tells controllers the player is idle when the page closes", async () => {
		const { destination } = fakeDestination();
		const view = renderHook(() => usePublishRemoteState(destination, channel));
		view.unmount();
		await waitFor(() => expect(remoteSetState).toHaveBeenCalled());
		const calls = vi.mocked(remoteSetState).mock.calls;
		expect(calls[calls.length - 1][0]).toEqual({
			status: "idle",
			item: null,
			position: 0,
			duration: 0,
			volume: null,
			subtitles: [],
			subtitleId: null,
			audio: [],
			audioId: null,
			capabilities: {
				pause: false,
				seek: false,
				volume: false,
				subtitles: false,
				audioTracks: false,
				resumeAt: false,
				externalSubtitles: false,
			},
			error: null,
		});
	});

	it("sends no idle state when the page swaps in a new destination", async () => {
		const first = fakeDestination().destination;
		const second = fakeDestination().destination;
		const view = renderHook(({ player }) => usePublishRemoteState(player, channel), {
			initialProps: { player: first },
		});
		view.rerender({ player: second });
		await Promise.resolve();
		expect(remoteSetState).not.toHaveBeenCalledWith(IDLE_REMOTE_STATE);
		view.unmount();
	});

	it("leaves a newer player registered when an older one unmounts", () => {
		const older = fakeDestination().destination;
		const newer = fakeDestination().destination;
		const view = renderHook(() => usePublishRemoteState(older, channel));
		setMountedPlayer(newer);
		view.unmount();
		expect(getMountedPlayer()).toBe(newer);
	});

	it("sends nothing until a controller is connected", async () => {
		const { destination, push } = fakeDestination();
		renderHook(() => usePublishRemoteState(destination, channel));
		await waitFor(() => expect(handlers.has("remote://sessions")).toBe(true));
		push({ ...playingState, position: 9 });
		emit("remote://sessions", [session(false)]);
		expect(remoteSetState).not.toHaveBeenCalled();
	});

	it("says whether a controller is connected", async () => {
		const { destination } = fakeDestination();
		const view = renderHook(() => usePublishRemoteState(destination, channel));
		expect(view.result.current).toBe(false);
		await waitFor(() => expect(handlers.has("remote://sessions")).toBe(true));
		emit("remote://sessions", [session(false)]);
		expect(view.result.current).toBe(false);
		emit("remote://sessions", [session(true)]);
		expect(view.result.current).toBe(true);
	});

	it("sends the state at once and on every change while connected", async () => {
		vi.spyOn(performance, "now").mockReturnValue(0);
		const { destination, push, listeners } = fakeDestination();
		renderHook(() => usePublishRemoteState(destination, channel));
		await waitFor(() => expect(handlers.has("remote://sessions")).toBe(true));
		emit("remote://sessions", [session(true)]);
		expect(remoteSetState).toHaveBeenCalledTimes(1);
		expect(vi.mocked(remoteSetState).mock.calls[0][0]).toMatchObject({
			status: "playing",
			position: 5,
			item: { id: "live-1", name: "News" },
		});
		act(() => push({ ...playingState, status: "paused", position: 9 }));
		expect(vi.mocked(remoteSetState).mock.calls[1][0]).toMatchObject({
			status: "paused",
			position: 9,
		});
		emit("remote://sessions", []);
		expect(listeners.size, "stops listening when no one is connected").toBe(0);
		vi.restoreAllMocks();
	});

	it("says it shows a controller's subtitles only where the player takes them", async () => {
		const shown = async (destination: PlaybackDestination) => {
			vi.mocked(remoteSetState).mockClear();
			vi.mocked(remoteSessions).mockResolvedValueOnce([session(true)]);
			const view = renderHook(() => usePublishRemoteState(destination, channel));
			await waitFor(() => expect(remoteSetState).toHaveBeenCalled());
			view.unmount();
			return vi.mocked(remoteSetState).mock.calls[0][0].capabilities.externalSubtitles;
		};
		const { destination } = fakeDestination();
		expect(await shown(destination)).toBe(false);
		const takes = { ...destination, setExternalSubtitle: vi.fn() };
		expect(await shown(takes)).toBe(true);
		const capabilities = { ...destination.capabilities, externalSubtitles: false };
		expect(await shown({ ...takes, capabilities })).toBe(false);
	});

	it("keeps going when the backend refuses a state", async () => {
		vi.mocked(remoteSetState).mockRejectedValue("not running");
		const { destination } = fakeDestination();
		vi.mocked(remoteSessions).mockResolvedValueOnce([session(true)]);
		renderHook(() => usePublishRemoteState(destination, null));
		await waitFor(() => expect(remoteSetState).toHaveBeenCalled());
		expect(vi.mocked(remoteSetState).mock.calls[0][0].item).toBeNull();
	});
});

/** mpv as `useMpv` reports it, playing `currentUrl`. */
const mpvPlaying = (currentUrl: string | null): LocalPlayer => ({
	state: {
		isPlaying: true,
		isPaused: false,
		currentUrl,
		volume: 60,
		position: 12,
		duration: 0,
		playbackStarted: true,
		openFailed: false,
		reachedEnd: false,
		waiting: false,
		fallbackActive: false,
		tracks: [],
		buffered: null,
		positionAt: 0,
	} satisfies PolledMpvState,
	error: null,
	opening: false,
	buffering: false,
	reconnecting: false,
	loadFailed: false,
	openFailed: false,
	play: vi.fn(async () => {}),
	pause: vi.fn(async () => {}),
	seek: vi.fn(async () => {}),
	setVolume: vi.fn(async () => {}),
	stop: vi.fn(async () => {}),
	selectSubtitle: vi.fn(async () => {}),
	selectAudio: vi.fn(async () => {}),
});

/** Opens the player page on `shown`, then closes it. */
const pageClosesOn = (shown: Channel) => {
	const { destination } = fakeDestination();
	renderHook(() => usePublishRemoteState(destination, shown)).unmount();
};

describe("usePlayingOnTarget", () => {
	it("tells controllers what mpv plays on after the page closes", async () => {
		pageClosesOn(channel);
		mpv.player = mpvPlaying("http://x.test/1.ts");
		vi.mocked(remoteSessions).mockResolvedValueOnce([session(true)]);
		renderHook(() => usePlayingOnTarget());
		await waitFor(() =>
			expect(remoteSetState).toHaveBeenCalledWith(
				expect.objectContaining({
					status: "playing",
					item: expect.objectContaining({ id: "live-1" }),
				})
			)
		);
	});

	it("shows the channel the page had last", async () => {
		const { destination } = fakeDestination();
		const other = { ...channel, id: "live-2", name: "Sport" };
		const page = renderHook(({ shown }) => usePublishRemoteState(destination, shown), {
			initialProps: { shown: channel },
		});
		page.rerender({ shown: other });
		page.unmount();
		mpv.player = mpvPlaying("http://x.test/2.ts");
		vi.mocked(remoteSessions).mockResolvedValueOnce([session(true)]);
		renderHook(() => usePlayingOnTarget());
		await waitFor(() =>
			expect(remoteSetState).toHaveBeenCalledWith(
				expect.objectContaining({ item: expect.objectContaining({ id: "live-2" }) })
			)
		);
	});

	it("shows no item once mpv plays nothing", async () => {
		pageClosesOn(channel);
		mpv.player = mpvPlaying(null);
		vi.mocked(remoteSessions).mockResolvedValueOnce([session(true)]);
		renderHook(() => usePlayingOnTarget());
		await waitFor(() => expect(remoteSetState).toHaveBeenCalled());
		for (const [state] of vi.mocked(remoteSetState).mock.calls) expect(state.item).toBeNull();
	});

	it("takes commands while mounted, and leaves them to fail once it's gone", async () => {
		pageClosesOn(channel);
		const first = mpvPlaying("http://x.test/1.ts");
		mpv.player = first;
		renderTarget();
		const playingOn = renderHook(() => usePlayingOnTarget());
		await waitFor(() => expect(handlers.has("remote://command")).toBe(true));
		emit("remote://command", { token: 11, command: { action: "pause", itemId: "live-1" } });
		await waitFor(() => expect(remoteFinishCommand).toHaveBeenCalledWith(11, "ok"));
		expect(first.pause).toHaveBeenCalledTimes(1);

		// A new mpv function makes a new destination, which takes over.
		const second = mpvPlaying("http://x.test/1.ts");
		mpv.player = second;
		playingOn.rerender();
		emit("remote://command", { token: 12, command: { action: "play", itemId: "live-1" } });
		await waitFor(() => expect(remoteFinishCommand).toHaveBeenCalledWith(12, "ok"));
		expect(second.play).toHaveBeenCalledTimes(1);
		expect(first.play).not.toHaveBeenCalled();

		playingOn.unmount();
		emit("remote://command", { token: 13, command: { action: "play", itemId: "live-1" } });
		await waitFor(() => expect(remoteFinishCommand).toHaveBeenCalledWith(13, "failed"));
		expect(second.play).toHaveBeenCalledTimes(1);
	});

	it("leaves starting an item to the player page", async () => {
		mpv.player = mpvPlaying(null);
		renderHook(() => usePlayingOnTarget());
		const destination = vi.mocked(useLocalPlayback).mock.results[0]
			.value as PlaybackDestination;
		await expect(destination.load({ kind: "local", channel })).rejects.toThrow(
			"Starting an item with the player closed isn't supported here"
		);
	});
});
