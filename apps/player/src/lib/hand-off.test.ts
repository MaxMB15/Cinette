// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { makeChannel } from "@/test/channel-fixtures";
import { deferred } from "@/test/deferred";
import { fakeDestination, playbackCapabilities, playbackState } from "@/test/destination-fixtures";
import type { PlaybackStatus } from "./destination";
import {
	findOwn,
	findSameItem,
	itemsOf,
	LET_GO_WITHIN_MS,
	playHere,
	playThere,
	takePlaying,
	type Taker,
} from "./hand-off";
import { libraryOf } from "./library";
import { setMountedPlayer } from "./remote-target";
import { mpvGetState, mpvStop } from "./tauri";
import type { Channel, MpvPlayerState } from "./types";

vi.mock("./tauri", () => ({ mpvGetState: vi.fn(), mpvStop: vi.fn() }));
vi.mock("./library", async (importOriginal) => ({
	...(await importOriginal<typeof import("./library")>()),
	libraryOf: vi.fn(),
}));

const movie = makeChannel({ id: "m1", name: "The Matrix", contentType: "movie" });

/** mpv as it reports itself, with only what a hand-off reads. */
const mpvState = (currentUrl: string | null, position = 0, duration = 0) =>
	({ currentUrl, position, duration }) as MpvPlayerState;

beforeEach(() => {
	vi.mocked(mpvGetState).mockReset();
	vi.mocked(mpvStop).mockReset().mockResolvedValue();
});

describe("takePlaying with the player page open", () => {
	it("gives the page's channel from where it is now, and leaves mpv to the page", async () => {
		const player = fakeDestination("local", "This device", playbackState({ positionAt: 1000 }));

		expect(await takePlaying(movie, player, 3000)).toEqual({ channel: movie, at: 602 });
		expect(mpvGetState).not.toHaveBeenCalled();
		expect(mpvStop).not.toHaveBeenCalled();
	});

	it.each<PlaybackStatus>(["opening", "paused", "buffering"])(
		"gives an item that's %s",
		async (status) => {
			const player = fakeDestination("local", "This device", playbackState({ status }));
			expect(await takePlaying(movie, player, 0)).toEqual({ channel: movie, at: 600 });
		}
	);

	it.each<PlaybackStatus>(["idle", "ended", "error"])("gives nothing when %s", async (status) => {
		const player = fakeDestination("local", "This device", playbackState({ status }));
		expect(await takePlaying(movie, player, 0)).toBeNull();
	});

	it("gives nothing without a channel", async () => {
		const player = fakeDestination("local", "This device");
		expect(await takePlaying(null, player, 0)).toBeNull();
	});

	it("starts from where it is only where the player can", async () => {
		const player = fakeDestination(
			"local",
			"This device",
			playbackState({ status: "paused" }),
			playbackCapabilities({ resumeAt: false })
		);
		expect(await takePlaying(movie, player, 0)).toEqual({ channel: movie, at: 0 });
	});
});

describe("takePlaying with the player page closed", () => {
	it("stops mpv and gives the page's last channel from where mpv got to", async () => {
		vi.mocked(mpvGetState).mockResolvedValue(
			mpvState("http://stream.example.test/m1", 125, 3000)
		);
		const stopped = deferred();
		vi.mocked(mpvStop).mockReturnValue(stopped.promise);
		let taken: unknown = "waiting";
		const taking = takePlaying(movie, null, 0).then((playing) => (taken = playing));

		await vi.waitFor(() => expect(mpvStop).toHaveBeenCalledOnce());
		expect(taken).toBe("waiting");
		stopped.resolve();
		await taking;
		expect(taken).toEqual({ channel: movie, at: 125 });
	});

	it("gives a live channel from its start", async () => {
		vi.mocked(mpvGetState).mockResolvedValue(mpvState("http://stream.example.test/1", 40));
		const live = makeChannel();
		expect(await takePlaying(live, null, 0)).toEqual({ channel: live, at: 0 });
	});

	it("still stops mpv when the page left no channel", async () => {
		vi.mocked(mpvGetState).mockResolvedValue(mpvState("http://stream.example.test/1"));
		expect(await takePlaying(null, null, 0)).toBeNull();
		expect(mpvStop).toHaveBeenCalledOnce();
	});

	it("leaves mpv alone when it plays nothing", async () => {
		vi.mocked(mpvGetState).mockResolvedValue(mpvState(null));
		expect(await takePlaying(movie, null, 0)).toBeNull();
		expect(mpvStop).not.toHaveBeenCalled();
	});
});

describe("findSameItem", () => {
	const none = vi.fn<(id: string) => Promise<Channel[]>>();

	it("finds a movie or channel by name and kind, whatever the case and spacing", async () => {
		const live = makeChannel({ id: "l1", name: "The Matrix" });
		const sequel = makeChannel({ id: "x8", name: "The Matrix Reloaded", contentType: "movie" });
		const there = makeChannel({ id: "x9", name: " the  MATRIX", contentType: "movie" });

		expect(await findSameItem(movie, [live, sequel, there], none)).toBe(there);
		expect(await findSameItem(movie, [live, sequel], none)).toBeNull();
		expect(none).not.toHaveBeenCalled();
	});

	const episode = (id: string, season: number, number: number, show = "The Wire"): Channel =>
		makeChannel({
			id,
			name: `${show} S0${season}E0${number}`,
			contentType: "series",
			seriesTitle: show,
			season,
			episode: number,
		});

	it("finds an episode by its show, season and number", async () => {
		const playing = episode("e12", 1, 2);
		const there = { ...episode("t12", 1, 2), seriesTitle: undefined };
		const channels = [episode("t13", 1, 3), episode("o12", 1, 2, "Other"), there];

		expect(await findSameItem(playing, channels, none)).toBe(there);
		expect(await findSameItem(episode("e22", 2, 2), channels, none)).toBeNull();
		expect(none).not.toHaveBeenCalled();
	});

	it("goes by name for an item with a season but no number, or a number but no season", async () => {
		const there = makeChannel({ id: "p1", name: "Pilot", contentType: "series" });
		for (const numbers of [{ season: 1 }, { episode: 1 }]) {
			const playing = makeChannel({ name: "Pilot", contentType: "series", ...numbers });
			expect(await findSameItem(playing, [there], none)).toBe(there);
		}
	});

	it("looks through the show's Xtream series in turn for an episode they don't list", async () => {
		const series = (id: string, name: string) =>
			makeChannel({ id, name, contentType: "series", url: `xtream://series/${id}` });
		const there = episode("t12", 1, 2);
		const episodesOf = vi.fn((id: string) =>
			id === "s1"
				? Promise.reject(new Error("offline"))
				: Promise.resolve([episode("t11", 1, 1), there])
		);
		const channels = [
			series("s0", "Other"),
			makeChannel({ id: "m3u", name: "The Wire", contentType: "series" }),
			series("s1", "The Wire"),
			series("s2", "the wire"),
			series("s3", "The Wire"),
		];

		expect(await findSameItem(episode("e12", 1, 2), channels, episodesOf)).toBe(there);
		expect(episodesOf.mock.calls).toEqual([["s1"], ["s2"]]);
	});

	it("gives nothing when no series of the show has the episode", async () => {
		const episodesOf = vi.fn(() => Promise.resolve([episode("t11", 1, 1)]));
		const channels = [
			makeChannel({
				id: "s1",
				name: "The Wire",
				contentType: "series",
				url: "xtream://series/s1",
			}),
		];
		expect(await findSameItem(episode("e12", 1, 2), channels, episodesOf)).toBeNull();
		expect(episodesOf).toHaveBeenCalledOnce();
	});
});

describe("playThere", () => {
	const taker = (
		channels: Channel[],
		hidden: Channel[] = []
	): Taker & { destination: ReturnType<typeof fakeDestination> } => ({
		name: "Living room Mac",
		channels: () => Promise.resolve(channels),
		episodesOf: () => Promise.resolve([]),
		titled: vi.fn(async () => hidden),
		destination: fakeDestination("cinette", "Living room Mac"),
	});
	const there = makeChannel({
		id: "abc",
		name: "the matrix",
		contentType: "movie",
		url: "cinette-remote:abc#2",
	});

	it("plays the same item there from where it got to", async () => {
		const mac = taker([there]);

		expect(await playThere({ channel: movie, at: 125 }, mac)).toBeNull();
		expect(mac.destination.load).toHaveBeenCalledWith(
			{ kind: "remote", itemId: "abc", title: "the matrix", source: 2 },
			{ startAt: 125 }
		);
	});

	it("plays it from the start there when it was at the start here", async () => {
		const mac = taker([there]);
		await playThere({ channel: movie, at: 0 }, mac);
		expect(mac.destination.load).toHaveBeenCalledWith(expect.anything(), {
			startAt: undefined,
		});
	});

	it("says when the other device has no such item, or its library didn't load", async () => {
		const empty = taker([]);
		expect(await playThere({ channel: movie, at: 0 }, empty)).toBe(
			"Couldn't find The Matrix on Living room Mac."
		);
		expect(empty.destination.load).not.toHaveBeenCalled();

		const failing = { ...taker([there]), channels: () => Promise.reject(new Error("gone")) };
		expect(await playThere({ channel: movie, at: 0 }, failing)).toBe(
			"Couldn't find The Matrix on Living room Mac."
		);
	});

	it("plays an item from a group hidden there, asking only when the lists lack it", async () => {
		const listed = taker([there]);
		await playThere({ channel: movie, at: 0 }, listed);
		expect(listed.titled).not.toHaveBeenCalled();

		const hiding = taker([makeChannel()], [makeChannel(), there]);
		expect(await playThere({ channel: movie, at: 0 }, hiding)).toBeNull();
		expect(hiding.titled).toHaveBeenCalledExactlyOnceWith(movie);
		expect(hiding.destination.load).toHaveBeenCalledOnce();
	});

	it("doesn't find it when an older Cinette can't say what it hides", async () => {
		const older = { ...taker([]), titled: () => Promise.reject(new Error("unknown call")) };
		expect(await playThere({ channel: movie, at: 0 }, older)).toBe(
			"Couldn't find The Matrix on Living room Mac."
		);
	});

	it("says when the other device couldn't play it", async () => {
		const mac = taker([there]);
		mac.destination.load.mockRejectedValue(new Error("refused"));
		expect(await playThere({ channel: movie, at: 0 }, mac)).toBe(
			"Couldn't play The Matrix. Living room Mac couldn't do that."
		);
	});
});

describe("findOwn", () => {
	const there = makeChannel({ id: "abc", name: "the matrix", contentType: "movie" });

	it("gives this device's copy of the other one's item, or nothing", async () => {
		const episodesOf = vi.fn(() => Promise.resolve([]));
		const own = (channels: Channel[]) => ({
			channels: () => Promise.resolve(channels),
			episodesOf,
			titled: async () => [],
		});
		expect(await findOwn(there, own([makeChannel(), movie]))).toEqual({ channel: movie });
		expect(await findOwn(there, own([makeChannel()]))).toBeNull();
		expect(episodesOf).not.toHaveBeenCalled();
	});

	it("gives an Xtream episode with its series, for the player's list", async () => {
		const episode = (id: string, number: number) =>
			makeChannel({
				id,
				name: `Part ${number}`,
				contentType: "series",
				seriesTitle: "The Wire",
				season: 1,
				episode: number,
			});
		const series = makeChannel({
			id: "s1",
			name: "The Wire",
			contentType: "series",
			url: "xtream://series/s1",
		});
		const episodes = [episode("e1", 1), episode("e2", 2)];
		const own = {
			channels: () => Promise.resolve([series]),
			episodesOf: () => Promise.resolve(episodes),
			titled: async () => [series],
		};
		expect(await findOwn(episode("t2", 2), own)).toEqual({ channel: episodes[1], episodes });
		const older = {
			...own,
			channels: async () => [],
			titled: () => Promise.reject(new Error("no")),
		};
		expect(await findOwn(episode("t2", 2), older)).toBeNull();
		// The same for a series in a hidden group.
		const hiding = { ...own, channels: async () => [] };
		expect(await findOwn(episode("t2", 2), hiding)).toEqual({ channel: episodes[1], episodes });
	});
});

describe("itemsOf", () => {
	it("asks the library it's for, by the title of what plays", async () => {
		const library = { getXtreamSeriesEpisodes: vi.fn(), getHistoryChannels: vi.fn() };
		vi.mocked(libraryOf).mockReturnValue(library as unknown as ReturnType<typeof libraryOf>);
		const channels = async () => [movie];
		const items = itemsOf("remote:7", channels);
		expect(libraryOf).toHaveBeenCalledWith("remote:7");
		expect(items.channels).toBe(channels);

		await items.episodesOf("s9");
		expect(library.getXtreamSeriesEpisodes).toHaveBeenCalledExactlyOnceWith("s9");

		await items.titled(movie);
		expect(library.getHistoryChannels).toHaveBeenLastCalledWith(
			"movie",
			movie.id,
			"The Matrix"
		);
		const loop = makeChannel({ id: "l1", name: "The Wire S01E01 24/7" });
		await items.titled(loop);
		expect(library.getHistoryChannels).toHaveBeenLastCalledWith("live", "l1", loop.name);
		const episode = makeChannel({ id: "e1", name: "The Wire S01E01", contentType: "series" });
		await items.titled(episode);
		expect(library.getHistoryChannels).toHaveBeenLastCalledWith("series", "e1", "The Wire");
	});
});

describe("playHere", () => {
	const player = fakeDestination("local", "This device");
	const tv = fakeDestination("cinette", "Den TV");
	const leave = vi.fn();
	const openPlayer = vi.fn();

	beforeEach(() => {
		for (const fn of [player.load, tv.stop, leave, openPlayer]) fn.mockReset();
		player.load.mockResolvedValue();
		tv.stop.mockResolvedValue();
	});

	afterEach(() => {
		setMountedPlayer(null);
		vi.useRealTimers();
	});

	it("plays it on the open player once the other device let it go and the session ended", async () => {
		setMountedPlayer(player);
		const stopped = deferred();
		tv.stop.mockReturnValue(stopped.promise);
		const episodes = [movie];
		const playing = playHere({ channel: movie, episodes }, 67, tv, leave, openPlayer);
		await Promise.resolve();
		expect(leave).not.toHaveBeenCalled();
		stopped.resolve();
		await playing;
		expect(leave).toHaveBeenCalledOnce();
		expect(leave.mock.invocationCallOrder[0]).toBeLessThan(
			player.load.mock.invocationCallOrder[0]
		);
		expect(player.load).toHaveBeenCalledExactlyOnceWith(
			{ kind: "local", channel: movie, episodes },
			{ startAt: 67 }
		);
		expect(openPlayer).not.toHaveBeenCalled();
	});

	it("opens the player page where none is open, and starts a live channel live", async () => {
		openPlayer.mockImplementation(() => setMountedPlayer(player));
		await playHere({ channel: movie }, 0, tv, leave, openPlayer);
		expect(openPlayer).toHaveBeenCalledOnce();
		expect(player.load).toHaveBeenCalledExactlyOnceWith(
			{ kind: "local", channel: movie, episodes: undefined },
			{ startAt: undefined }
		);
	});

	it("goes on when the other device can't stop it, and when the load fails", async () => {
		setMountedPlayer(player);
		tv.stop.mockRejectedValue("link_not_connected");
		player.load.mockRejectedValue(new Error("the player says why"));
		await playHere({ channel: movie }, 67, tv, leave, openPlayer);
		expect(leave).toHaveBeenCalledOnce();
		expect(player.load).toHaveBeenCalledOnce();
	});

	it("doesn't wait for a device that its system stopped from running", async () => {
		vi.useFakeTimers();
		setMountedPlayer(player);
		tv.stop.mockReturnValue(new Promise(() => {}));
		const playing = playHere({ channel: movie }, 67, tv, leave, openPlayer);
		await vi.advanceTimersByTimeAsync(LET_GO_WITHIN_MS - 1);
		expect(leave).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await playing;
		expect(leave).toHaveBeenCalledOnce();
		expect(player.load).toHaveBeenCalledOnce();
	});
});
