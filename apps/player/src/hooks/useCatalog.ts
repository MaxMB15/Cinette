// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useCallback } from "react";
import {
	dedupeByTitle,
	groupChannels,
	isXtreamSeries,
	seriesTitleOf,
	shownFirst,
	titleKey,
} from "@/lib/channels";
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
	/** A channel, which plays right away. */
	playLive: (channel: Channel) => void;
	/** Any other entry, such as a recording. */
	playOther: (entry: WatchHistoryEntry) => void;
	/** True while the episodes of an Xtream show load, or what a hidden group has. */
	setLoading: (loading: boolean) => void;
	/** There's nothing to open: it left the playlist, or its episodes didn't load. */
	onMissing: () => void;
}

const buildCatalog = (channels: Channel[]) => {
	const byType: Record<"live" | "movie" | "series", Channel[]> = {
		live: [],
		movie: [],
		series: [],
	};
	for (const ch of channels) {
		const t = ch.contentType as "live" | "movie" | "series";
		if (t in byType) byType[t].push(ch);
		else byType.live.push(ch);
	}
	/** The entries of each show, whose spellings and, on Xtream, whose copies
	 *  in other categories, languages and servers share one card. */
	const shows = groupChannels(byType.series, (ch) => titleKey(seriesTitleOf(ch)));
	const seriesShows = Array.from(shows.values(), (copies): Channel => {
		const [first] = shownFirst(copies);
		return { ...first, name: seriesTitleOf(first), sources: [] };
	});
	return { byType, shows, seriesShows, movieTitles: dedupeByTitle(byType.movie) };
};

type Catalog = ReturnType<typeof buildCatalog>;

const entriesIn = ({ shows }: Pick<Catalog, "shows">, showName: string): Channel[] =>
	shows.get(titleKey(showName)) ?? [];

// Stryker disable next-line ArrayDeclaration: an item with no name or id is never what an entry names, so it's missing either way.
const NONE_FOUND: Channel[] = [];

/** What was made from each list of channels, for as long as that list is in
 *  use. A big library takes a TV stick over a second, which it took again each
 *  time the player closed and the page came back. */
const catalogs = new WeakMap<Channel[], Catalog>();

const catalogOf = (channels: Channel[]) => {
	const catalog = catalogs.get(channels) ?? buildCatalog(channels);
	catalogs.set(channels, catalog);
	return catalog;
};

/**
 * All the episodes of `show`, when `channels` lists them, as an M3U playlist
 * does. Null when its provider only hands them out on request.
 */
export const listedEpisodes = (
	channels: Channel[],
	show: Pick<Channel, "name" | "seriesTitle">
): readonly Channel[] | null => {
	const entries = catalogOf(channels).shows.get(titleKey(seriesTitleOf(show)));
	return entries && !entries.some(isXtreamSeries) ? entries : null;
};

/**
 * The provider's channels by what they are, and the lists made from them.
 * A show's episodes come from the library the screens show.
 */
export const useCatalog = (channels: Channel[]) => {
	const source = useLibrarySource();
	const catalog = catalogOf(channels);
	const { byType, seriesShows, movieTitles } = catalog;

	/** Episodes of `container`, an Xtream series, and of the others among `entries`. */
	const fetchXtreamEpisodes = useCallback(
		async (container: Channel, entries: Channel[]): Promise<Channel[]> => {
			// The clicked entry first so its episodes stay the default source.
			const others = entries.filter((c) => isXtreamSeries(c) && c.id !== container.id);
			const results = await Promise.allSettled(
				[container, ...others].map((c) => libraryOf(source).getXtreamSeriesEpisodes(c.id))
			);
			const first = results[0];
			if (first.status === "rejected") throw first.reason;
			return results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
		},
		// Stryker disable next-line ArrayDeclaration: a page shows one library for as long as it's open, so an empty list gives the same callback.
		[source]
	);

	/** Episodes of every Xtream series entry sharing this show's title. */
	const fetchXtreamShowEpisodes = useCallback(
		(showName: string, container: Channel): Promise<Channel[]> =>
			fetchXtreamEpisodes(container, entriesIn(catalog, showName)),
		[catalog, fetchXtreamEpisodes]
	);

	/** A show's episodes, which an Xtream provider only hands out on request. */
	const episodesOf = useCallback(
		(show: Channel): Promise<Channel[]> => {
			const showName = seriesTitleOf(show);
			return isXtreamSeries(show)
				? fetchXtreamShowEpisodes(showName, show)
				: Promise.resolve(entriesIn(catalog, showName));
		},
		[catalog, fetchXtreamShowEpisodes]
	);

	/** Opens a watch history entry. Recordings are the caller's to handle. */
	const openHistoryEntry = useCallback(
		(entry: WatchHistoryEntry, actions: HistoryActions) => {
			const { contentType, channelId, channelName } = entry;
			if (contentType !== "live" && contentType !== "movie" && contentType !== "series") {
				actions.playOther(entry);
				return;
			}
			// The history names the show the same way the Recently Played row does.
			const title =
				contentType === "series"
					? (entry.seriesTitle ?? seriesTitleOf({ name: channelName }))
					: channelName;

			const openShow = (entries: Channel[]) => {
				const container = entries[0];
				// Play the watched episode directly; if it's no longer listed, fall
				// back to the series picker.
				const playOrPick = (eps: Channel[]) => {
					const ep = findEpisode(eps, channelId, channelName);
					if (ep) actions.playEpisode(ep, eps);
					else if (eps.length > 0) actions.pickEpisode(title, eps, container.id);
					else actions.onMissing();
				};
				if (!isXtreamSeries(container)) {
					playOrPick(entries);
					return;
				}
				actions.setLoading(true);
				fetchXtreamEpisodes(container, entries)
					.then(playOrPick)
					.catch((e) => {
						console.error("[Xtream] failed to fetch series episodes:", e);
						actions.onMissing();
					})
					.finally(() => actions.setLoading(false));
			};

			/** Opens the entry from what `from` has, or says it has nothing for it. */
			const open = (from: Catalog): boolean => {
				if (contentType === "series") {
					const entries = entriesIn(from, title);
					if (entries.length > 0) openShow(entries);
					return entries.length > 0;
				}
				const found = from.byType[contentType].find((ch) =>
					contentType === "live" ? ch.id === channelId : ch.name === title
				);
				if (found && contentType === "live") actions.playLive(found);
				else if (found) actions.showMovie(found);
				return found !== undefined;
			};

			if (open(catalog)) return;
			// The lists leave out what's in a hidden group.
			actions.setLoading(true);
			libraryOf(source)
				.getHistoryChannels(contentType, channelId, title)
				// A device with an older Cinette can't say.
				.catch(() => NONE_FOUND)
				.then((channels) => {
					actions.setLoading(false);
					if (!open(buildCatalog(channels))) actions.onMissing();
				});
		},
		[catalog, source, fetchXtreamEpisodes]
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
