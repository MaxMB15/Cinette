// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useChannels } from "@/hooks/useChannels";
import { LibraryProvider } from "@/hooks/useLibrary";
import { remoteSource } from "@/lib/library";
import { channelsQuery } from "@/lib/queries";
import { getPlaybackPositions, remoteLibrary, setWatched } from "@/lib/tauri";
import type { Channel, PlaybackPosition } from "@/lib/types";
import { makeChannel } from "@/test/channel-fixtures";
import { makeEpisode, makeMovie } from "@/test/detail-fixtures";
import { createTestQueryClient, wrapperFor } from "@/test/query";
import { useCardMarks, useSetWatched, useWatchMarks } from "./useWatchMarks";

vi.mock("@/hooks/useChannels", () => ({ useChannels: vi.fn() }));
vi.mock("@/lib/tauri", () => ({
	getPlaybackPositions: vi.fn(),
	setWatched: vi.fn(),
	remoteLibrary: vi.fn(),
}));

const watched = (contentKey: string): PlaybackPosition => ({
	contentKey,
	positionSeconds: 0,
	durationSeconds: 0,
	updatedAt: 1,
	finished: true,
});

const film = makeMovie();
const E1 = makeEpisode(1, 1, "One");
const E2 = makeEpisode(1, 2, "Two");

const channelsAre = (channels: Channel[]) =>
	vi
		.mocked(useChannels)
		.mockReturnValue({ channels } as unknown as ReturnType<typeof useChannels>);

/** Shows the library of a controlled device. */
const onOtherDevice = () => {
	const Query = wrapperFor();
	const OtherDevice = ({ children }: { children: ReactNode }) => (
		<Query>
			<LibraryProvider value={{ source: remoteSource(4) }}>{children}</LibraryProvider>
		</Query>
	);
	return OtherDevice;
};

beforeEach(() => {
	vi.clearAllMocks();
	channelsAre([film, E1, E2]);
	vi.mocked(getPlaybackPositions).mockResolvedValue([watched("movie:sintel")]);
	vi.mocked(setWatched).mockResolvedValue(undefined);
});

describe("useWatchMarks", () => {
	it("has no marks until they load", async () => {
		const { result } = renderHook(() => useWatchMarks(), { wrapper: wrapperFor() });
		expect(result.current.ofItem(film)).toBeNull();
		await waitFor(() => expect(result.current.ofItem(film)?.done).toBe(true));
	});

	it("reads those of the device whose library shows", async () => {
		vi.mocked(remoteLibrary).mockResolvedValue([watched("movie:sintel")]);
		const { result } = renderHook(() => useWatchMarks(), { wrapper: onOtherDevice() });
		await waitFor(() => expect(result.current.ofItem(film)?.done).toBe(true));
		expect(remoteLibrary).toHaveBeenCalledExactlyOnceWith(4, { name: "playbackPositions" });
		expect(getPlaybackPositions).not.toHaveBeenCalled();
	});

	it("shows none for an older device that doesn't know the question", async () => {
		vi.mocked(remoteLibrary).mockRejectedValue("invalid");
		const { result } = renderHook(() => useWatchMarks(), { wrapper: onOtherDevice() });
		await act(async () => {});
		expect(result.current.ofItem(film)).toBeNull();
	});
});

describe("useCardMarks", () => {
	it("knows a show's episodes when the playlist lists them", async () => {
		vi.mocked(getPlaybackPositions).mockResolvedValue([watched("series:show:s1e1")]);
		const { result, rerender } = renderHook(() => useCardMarks(), { wrapper: wrapperFor() });
		const show = { ...E1, name: "Show" };
		await waitFor(() => expect(result.current(show)?.show?.total).toBe(2));
		expect(result.current(film)).toBeNull();

		// Xtream lists only the show.
		channelsAre([
			makeChannel({ name: "Show", contentType: "series", url: "xtream://series/1" }),
		]);
		rerender();
		expect(result.current(show)?.show).toEqual({ watched: 1, total: null, next: null });

		// Nor is all of it known when only one of two providers lists its episodes.
		channelsAre([
			E1,
			makeChannel({ name: "Show", contentType: "series", url: "xtream://series/1" }),
		]);
		rerender();
		expect(result.current(show)?.show?.total).toBeNull();

		channelsAre([]);
		rerender();
		expect(result.current(show)?.show?.total).toBeNull();
	});
});

describe("useSetWatched", () => {
	it("marks each item once and shows it", async () => {
		vi.mocked(getPlaybackPositions).mockResolvedValue([]);
		const { result } = renderHook(() => ({ marks: useWatchMarks(), set: useSetWatched()! }), {
			wrapper: wrapperFor(),
		});
		await waitFor(() => expect(getPlaybackPositions).toHaveBeenCalledOnce());
		vi.mocked(getPlaybackPositions).mockResolvedValue([watched("movie:sintel")]);

		await act(() => result.current.set([film, { ...film, id: "copy" }, makeChannel()], true));
		expect(setWatched).toHaveBeenCalledExactlyOnceWith(["movie:sintel"], true);
		expect(result.current.marks.ofItem(film)?.done).toBe(true);
	});

	it("loads only the marks again", async () => {
		const client = createTestQueryClient();
		client.setQueryData(channelsQuery().queryKey, [film]);
		const { result } = renderHook(() => useSetWatched()!, { wrapper: wrapperFor(client) });
		await act(() => result.current([film], true));
		expect(client.getQueryState(channelsQuery().queryKey)?.isInvalidated).toBe(false);
	});

	it("takes marks off", async () => {
		const { result } = renderHook(() => useSetWatched()!, { wrapper: wrapperFor() });
		await act(() => result.current([E1, E2], false));
		expect(setWatched).toHaveBeenCalledExactlyOnceWith(
			["series:show:s1e1", "series:show:s1e2"],
			false
		);
	});

	it("can't change another device's", () => {
		const { result } = renderHook(() => useSetWatched(), { wrapper: onOtherDevice() });
		expect(result.current).toBeUndefined();
	});
});
