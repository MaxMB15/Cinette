// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useCallback, useMemo } from "react";
import { dedupeByTitle, isXtreamSeries, seriesTitleOf, titleKey } from "@/lib/channels";
import { findEpisode } from "@/lib/episodes";
import { libraryOf } from "@/lib/library";
import { useLibrarySource } from "@/hooks/useLibrary";
import type { Channel, WatchHistoryEntry } from "@/lib/types";

/** What opening a watch history entry leads to. */
export interface HistoryActions {
	playEpisode: (episode: Channel, episodes: Channel[]) => void;
	/** The watched episode is gone, so the viewer picks another. */
	pickEpisode: (showTitle: string, episodes: Channel[], seriesChannelId: string) => void;
	showMovie: (movie: Channel) => void;
	/** Any other entry: a channel, which plays right away. */
	playOther: (entry: WatchHistoryEntry) => void;
	/** True while the episodes of an Xtream show load. */
	setLoading: (loading: boolean) => void;
	/** There's nothing to open: it left the playlist, or its episodes didn't load. */
	onMissing: () => void;
}

/**
 * The provider's channels by what they are, and the lists made from them.
 * A show's episodes come from the library the screens show.
 */
export const useCatalog = (channels: Channel[]) => {
	const source = useLibrarySource();
	const byType = useMemo(() => {
		const map: Record<"live" | "movie" | "series", Channel[]> = {
			live: [],
			movie: [],
			series: [],
		};
		for (const ch of channels) {
			const t = ch.contentType as "live" | "movie" | "series";
			if (t in map) map[t].push(ch);
			else map.live.push(ch);
		}
		return map;
	}, [channels]);

	/** The entries of each show, whose spellings and, on Xtream, whose copies
	 *  in other categories, languages and servers share one card. */
	const shows = useMemo(() => {
		const map = new Map<string, Channel[]>();
		for (const ch of byType.series) {
			const key = titleKey(seriesTitleOf(ch));
			const entries = map.get(key);
			if (entries) entries.push(ch);
			else map.set(key, [ch]);
		}
		return map;
	}, [byType.series]);

	const entriesOf = useCallback(
		(showName: string): Channel[] => shows.get(titleKey(showName)) ?? [],
		[shows]
	);

	const seriesShows = useMemo(
		() =>
			Array.from(shows.values(), ([first]): Channel => ({
				...first,
				name: seriesTitleOf(first),
				sources: [],
			})),
		[shows]
	);

	/** Episodes of every Xtream series entry sharing this show's title. */
	const fetchXtreamShowEpisodes = useCallback(
		async (showName: string, container: Channel): Promise<Channel[]> => {
			// The clicked entry first so its episodes stay the default source.
			const others = entriesOf(showName).filter(
				(c) => isXtreamSeries(c) && c.id !== container.id
			);
			const results = await Promise.allSettled(
				[container, ...others].map((c) => libraryOf(source).getXtreamSeriesEpisodes(c.id))
			);
			const first = results[0];
			if (first.status === "rejected") throw first.reason;
			return results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
		},
		[entriesOf, source]
	);

	/** A show's episodes, which an Xtream provider only hands out on request. */
	const episodesOf = useCallback(
		(show: Channel): Promise<Channel[]> => {
			const showName = seriesTitleOf(show);
			return isXtreamSeries(show)
				? fetchXtreamShowEpisodes(showName, show)
				: Promise.resolve(entriesOf(showName));
		},
		[entriesOf, fetchXtreamShowEpisodes]
	);

	const movieTitles = useMemo(() => dedupeByTitle(byType.movie), [byType.movie]);

	/** Opens a watch history entry. Recordings are the caller's to handle. */
	const openHistoryEntry = useCallback(
		(entry: WatchHistoryEntry, actions: HistoryActions) => {
			if (entry.contentType === "series") {
				// The history names the show the same way the Recently Played row does.
				const seriesName = entry.seriesTitle ?? seriesTitleOf({ name: entry.channelName });
				// Find the series container to handle Xtream lazy-load
				const entries = entriesOf(seriesName);
				const seriesContainer: Channel | undefined = entries[0];
				const seriesChannelId = seriesContainer?.id ?? entry.channelId;
				// Play the watched episode directly; if it's no longer listed, fall
				// back to the series picker.
				const playOrPick = (eps: Channel[]) => {
					const ep = findEpisode(eps, entry.channelId, entry.channelName);
					if (ep) actions.playEpisode(ep, eps);
					else if (eps.length > 0) actions.pickEpisode(seriesName, eps, seriesChannelId);
					else actions.onMissing();
				};
				if (seriesContainer && isXtreamSeries(seriesContainer)) {
					actions.setLoading(true);
					fetchXtreamShowEpisodes(seriesName, seriesContainer)
						.then(playOrPick)
						.catch((e) => {
							console.error("[Xtream] failed to fetch series episodes:", e);
							actions.onMissing();
						})
						.finally(() => actions.setLoading(false));
				} else {
					playOrPick(entries);
				}
			} else if (entry.contentType === "movie") {
				const movie = byType.movie.find((ch) => ch.name === entry.channelName);
				if (movie) actions.showMovie(movie);
				else actions.onMissing();
			} else {
				actions.playOther(entry);
			}
		},
		[entriesOf, byType.movie, fetchXtreamShowEpisodes]
	);

	return {
		byType,
		seriesShows,
		movieTitles,
		fetchXtreamShowEpisodes,
		episodesOf,
		openHistoryEntry,
	};
};
