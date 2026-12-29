// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
	createCinetteDestination,
	type CatalogItem,
	type RemoteSnapshot,
} from "@/lib/cinette-destination";
import { remoteLibrary, type LibraryCall } from "@/lib/tauri";
import { REMOTE_URL, remoteSource } from "@/lib/library";
import { channelsQuery } from "@/lib/queries";
import { makeChannel } from "@/test/channel-fixtures";
import { createTestQueryClient, wrapperFor } from "@/test/query";
import { useRemoteItem } from "./useRemoteItem";

vi.mock("@/lib/tauri", () => ({ remoteLibrary: vi.fn() }));

const item = (id: string, seriesId?: string): CatalogItem => ({
	id,
	name: id,
	contentType: seriesId ? "series" : "movie",
	group: "Films",
	...(seriesId ? { seriesId } : {}),
});

const snapshot = (playing: CatalogItem | null): RemoteSnapshot => ({
	status: "playing",
	item: playing,
	position: 0,
	duration: 0,
	volume: 50,
	subtitles: [],
	subtitleId: null,
	audio: [],
	audioId: null,
	capabilities: {
		pause: true,
		seek: true,
		volume: true,
		subtitles: false,
		audioTracks: false,
		resumeAt: true,
		externalSubtitles: false,
	},
	error: null,
});

/** A link to a device playing `playing`. */
const linkPlaying = (playing: CatalogItem | null, id = 4) => {
	const destination = createCinetteDestination("dev", "Den TV", async () => undefined);
	destination.receive({ epoch: "e", version: 1, state: snapshot(playing) }, 0);
	let version = 1;
	return {
		id,
		destination,
		plays: (next: CatalogItem | null) =>
			act(() =>
				destination.receive({ epoch: "e", version: ++version, state: snapshot(next) }, 0)
			),
	};
};

/** A channel as the other device's library gives it. */
const remote = (id: string, more: Parameters<typeof makeChannel>[0] = {}) =>
	makeChannel({ id, name: id, url: `${REMOTE_URL}${id}`, contentType: "movie", ...more });

const library = [remote("m1"), remote("m2"), remote("e1", { contentType: "series" })];
const xtreamEpisodes = [
	remote("x1", { contentType: "series" }),
	remote("x2", { contentType: "series" }),
];

/** Answers the library's calls: the channels, and series s1's episodes. */
const answer = () =>
	vi.mocked(remoteLibrary).mockImplementation(async (_link: number, call: LibraryCall) => {
		if (call.name === "channels") return library;
		if (call.name === "seriesEpisodes" && call.seriesId === "s1") return xtreamEpisodes;
		throw new Error(call.name);
	});

beforeEach(() => {
	vi.mocked(remoteLibrary).mockReset();
	answer();
});

describe("useRemoteItem", () => {
	it("has nothing without a link", () => {
		const { result } = renderHook(() => useRemoteItem(null), { wrapper: wrapperFor() });
		expect(result.current).toEqual({
			source: "local",
			channel: null,
			channels: [],
			episodes: [],
		});
		expect(remoteLibrary).not.toHaveBeenCalled();
	});

	it("loads nothing while the device plays nothing", () => {
		const link = linkPlaying(null);
		const { result } = renderHook(() => useRemoteItem(link), { wrapper: wrapperFor() });
		expect(result.current.channel).toBeNull();
		expect(remoteLibrary).not.toHaveBeenCalled();
	});

	it("has nothing once the device plays nothing, with its library still loaded", async () => {
		const link = linkPlaying(item("m2"));
		const { result } = renderHook(() => useRemoteItem(link), { wrapper: wrapperFor() });
		await waitFor(() => expect(result.current.channel?.id).toBe("m2"));
		link.plays(null);
		expect(result.current).toEqual({
			source: "local",
			channel: null,
			channels: [],
			episodes: [],
		});
	});

	it("finds the movie the device plays in its library", async () => {
		const link = linkPlaying(item("m2"));
		const { result } = renderHook(() => useRemoteItem(link), { wrapper: wrapperFor() });
		await waitFor(() => expect(result.current.channel?.id).toBe("m2"));
		expect(result.current.source).toBe("remote:4");
		expect(result.current.channels).toBe(library);
		expect(result.current.episodes).toEqual([]);
		// Its series isn't asked for, since it has none.
		expect(remoteLibrary).toHaveBeenCalledOnce();
		link.plays(item("m1"));
		expect(result.current.channel?.id).toBe("m1");
	});

	it("gives the movie the URL of the source the device plays", () => {
		const client = createTestQueryClient();
		const versions = remote("m2", { sources: [`${REMOTE_URL}m2#1`] });
		client.setQueryData(channelsQuery(remoteSource(4)).queryKey, [versions]);
		const link = linkPlaying({ ...item("m2"), source: 1 });
		const { result } = renderHook(() => useRemoteItem(link), { wrapper: wrapperFor(client) });
		expect(result.current.channel).toEqual({
			...versions,
			url: `${REMOTE_URL}m2#1`,
			sourceList: [`${REMOTE_URL}m2`, `${REMOTE_URL}m2#1`],
		});
		link.plays(item("m2"));
		expect(result.current.channel).toBe(versions);
	});

	it("counts a movie's copies of the same name among its sources", () => {
		const client = createTestQueryClient();
		const own = remote("heat-a", { name: "Heat" });
		const copy = remote("heat-b", { name: "Heat" });
		client.setQueryData(channelsQuery(remoteSource(4)).queryKey, [own, remote("m1"), copy]);
		const link = linkPlaying({ ...item("heat-a"), source: 1 });
		const { result } = renderHook(() => useRemoteItem(link), { wrapper: wrapperFor(client) });
		expect(result.current.channel).toEqual({
			...own,
			url: copy.url,
			sourceList: [own.url, copy.url],
		});
	});

	it("uses the library the channel screens loaded", () => {
		const client = createTestQueryClient();
		const loaded = [remote("m2", { name: "Loaded" })];
		client.setQueryData(channelsQuery(remoteSource(4)).queryKey, loaded);
		const link = linkPlaying(item("m2"));
		const { result } = renderHook(() => useRemoteItem(link), { wrapper: wrapperFor(client) });
		expect(result.current.channel?.name).toBe("Loaded");
		expect(remoteLibrary).not.toHaveBeenCalled();
	});

	it("finds an episode its library lists", async () => {
		const link = linkPlaying(item("e1"));
		const { result } = renderHook(() => useRemoteItem(link), { wrapper: wrapperFor() });
		await waitFor(() => expect(result.current.channel?.id).toBe("e1"));
		expect(result.current.episodes).toEqual([]);
	});

	it("finds an episode of a series it names among the series' episodes", async () => {
		const link = linkPlaying(item("x2", "s1"));
		const { result } = renderHook(() => useRemoteItem(link), { wrapper: wrapperFor() });
		await waitFor(() => expect(result.current.channel?.id).toBe("x2"));
		expect(result.current.episodes).toBe(xtreamEpisodes);
		expect(remoteLibrary).toHaveBeenCalledWith(4, { name: "seriesEpisodes", seriesId: "s1" });
	});

	it("doesn't look among another series' episodes for an item with none", async () => {
		const client = createTestQueryClient();
		const link = linkPlaying(item("x2", "s1"));
		const { result } = renderHook(() => useRemoteItem(link), { wrapper: wrapperFor(client) });
		await waitFor(() => expect(result.current.channel?.id).toBe("x2"));
		// A movie with the same id as one of those episodes isn't one.
		link.plays(item("x1"));
		expect(result.current.channel).toBeNull();
		expect(result.current.episodes).toEqual([]);
	});

	it("has no channel for an item its library doesn't have", async () => {
		const link = linkPlaying(item("gone"));
		const { result } = renderHook(() => useRemoteItem(link), { wrapper: wrapperFor() });
		await waitFor(() => expect(remoteLibrary).toHaveBeenCalled());
		await act(async () => {});
		expect(result.current.channel).toBeNull();
		expect(result.current.channels).toBe(library);
	});
});
