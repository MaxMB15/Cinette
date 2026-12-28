// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listedEpisodes } from "@/hooks/useCatalog";
import { useChannels } from "@/hooks/useChannels";
import { useLibrarySource, useRemoteLibrary } from "@/hooks/useLibrary";
import { playbackKey, type Resumable } from "@/lib/playback";
import { playbackPositionsQuery } from "@/lib/queries";
import { setWatched } from "@/lib/tauri";
import type { Channel, PlaybackPosition } from "@/lib/types";
import { cardMark, watchMarks, type WatchMark, type WatchMarks } from "@/lib/watched";

// Stryker disable next-line ArrayDeclaration: a text in it is no place, so it marks nothing either.
const NO_POSITIONS: PlaybackPosition[] = [];

/** The marks of what's been watched in the library the screens show. */
export const useWatchMarks = (): WatchMarks => {
	const { data } = useQuery(playbackPositionsQuery(useLibrarySource()));
	return watchMarks(data ?? NO_POSITIONS);
};

/** The mark of a movie's card or a show's. A screen calls it only for the cards it draws. */
export const useCardMarks = (): ((item: Channel) => WatchMark | null) => {
	const marks = useWatchMarks();
	const { channels } = useChannels();
	return useMemo(
		() => (item) => cardMark(marks, item, (show) => listedEpisodes(channels, show)),
		[marks, channels]
	);
};

/**
 * Marks movies and episodes as watched or as not watched, which also forgets
 * where they were stopped. Undefined for the library of a device this one
 * controls, whose marks only show.
 */
export const useSetWatched = ():
	((items: readonly Resumable[], watched: boolean) => Promise<void>) | undefined => {
	const queryClient = useQueryClient();
	const remote = useRemoteLibrary();
	const set = useCallback(
		async (items: readonly Resumable[], watched: boolean) => {
			const keys = items.flatMap((item) => playbackKey(item) ?? []);
			await setWatched([...new Set(keys)], watched);
			await queryClient.invalidateQueries({ queryKey: playbackPositionsQuery().queryKey });
		},
		// Stryker disable next-line ArrayDeclaration: the app has one query client for its whole life.
		[queryClient]
	);
	return remote ? undefined : set;
};
