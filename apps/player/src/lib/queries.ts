// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

// Every TanStack Query the app makes, with its key and the backend call that
// answers it. Each key starts with where the data comes from: this device,
// or the device the remote control controls, which answers the same queries.

import { queryOptions, type QueryClient } from "@tanstack/react-query";
import {
	clearAllCaches,
	clearWatchHistory,
	getContentCounts,
	getDownloadRetention,
	getGroupChoices,
	getLiveChannels,
	getTally,
	listDownloads,
} from "./tauri";
import { LOCAL, libraryOf, type Source } from "./library";
import { nowSeconds } from "./date";
import { clearRecentSearches } from "./recent-searches";
import type { TimeRange } from "./epg-window";
import type { Channel, EpgProgram } from "./types";

export { LOCAL, type Source };

/** The user's providers, with their settings and channel counts. */
export const providersQuery = (source: Source = LOCAL) =>
	queryOptions({
		queryKey: [source, "providers"] as const,
		queryFn: () => libraryOf(source).getProviders(),
	});

/**
 * How many live channels, movies and shows a provider has. `version` is when
 * it last refreshed, if it has, so a refresh counts again.
 */
export const contentCountsQuery = (
	providerId: string,
	version: string | undefined,
	source: Source = LOCAL
) =>
	queryOptions({
		queryKey: [source, "contentCounts", providerId, version] as const,
		queryFn: () => getContentCounts(providerId),
	});

/** New favorite marks by channel id. */
type Marks = ReadonlyMap<string, boolean>;

const marked = (channels: Channel[], marks: Marks): Channel[] =>
	channels.some((ch) => marks.has(ch.id))
		? channels.flatMap((ch) => {
				const isFavorite = marks.get(ch.id);
				if (isFavorite === undefined) return ch;
				// Nothing else kept it in the list.
				return ch.groupHidden && !isFavorite ? [] : { ...ch, isFavorite };
			})
		: channels;

/** The marks that changed since each source's channels last began to load. */
const marksSinceLoad = new Map<Source, Map<string, boolean>>();

/**
 * Loads `source`'s channels. The other side may have read them before a
 * favorite changed, so the marks that changed meanwhile go on again, which
 * saves loading a big library twice.
 */
const loadChannels = async (source: Source): Promise<Channel[]> => {
	const marks = new Map<string, boolean>();
	marksSinceLoad.set(source, marks);
	const channels = await libraryOf(source).getAllChannels();
	return marks.size > 0 ? marked(channels, marks) : channels;
};

/**
 * Every channel, movie and series of every provider, but those of hidden
 * groups. Sharing what stayed the same would compare every field of a big
 * library, which takes a TV longer than drawing it again.
 */
export const channelsQuery = (source: Source = LOCAL) =>
	queryOptions({
		queryKey: [source, "channels"] as const,
		queryFn: () => loadChannels(source),
		structuralSharing: false,
	});

/** This device's live channels, which a TV loads before the rest. */
export const liveChannelsQuery = () =>
	queryOptions({
		queryKey: [LOCAL, "liveChannels"] as const,
		queryFn: () => getLiveChannels(),
		structuralSharing: false,
	});

/**
 * How long the other device's lists stay loaded once no screen shows them,
 * so coming back from its player shows them straight away.
 */
export const REMOTE_KEEP_MS = 60 * 60 * 1000;

/** The episodes of series `seriesId`, as its device loads them. */
export const seriesEpisodesQuery = (seriesId: string, source: Source = LOCAL) =>
	queryOptions({
		queryKey: [source, "seriesEpisodes", seriesId] as const,
		queryFn: () => libraryOf(source).getXtreamSeriesEpisodes(seriesId),
	});

/**
 * Shows new favorite marks in the channel list, which isn't loaded again for
 * them. A list that's still loading gets them when it's there.
 */
export const showFavorites = (client: QueryClient, source: Source, marks: Marks) => {
	marks.forEach((mark, id) => marksSinceLoad.get(source)?.set(id, mark));
	const mark = (prev: Channel[] | undefined) => prev && marked(prev, marks);
	client.setQueryData(channelsQuery(source).queryKey, mark);
	if (source === LOCAL) client.setQueryData(liveChannelsQuery().queryKey, mark);
};

/** Shows one channel's new favorite mark, as {@link showFavorites} does. */
export const showFavorite = (
	client: QueryClient,
	source: Source,
	channelId: string,
	isFavorite: boolean
) => showFavorites(client, source, new Map([[channelId, isFavorite]]));

/**
 * Stars or unstars a channel in `source`'s library and shows the new mark in
 * its channel list. Every heart changes a favorite this way. A new favorite
 * the list doesn't have, such as one of a hidden group played from the
 * history, loads the list again.
 */
export const toggleFavoriteIn = async (client: QueryClient, source: Source, channelId: string) => {
	const isFavorite = await libraryOf(source).toggleFavorite(channelId);
	showFavorite(client, source, channelId, isFavorite);
	const { queryKey } = channelsQuery(source);
	const listed = client.getQueryData(queryKey);
	if (isFavorite && listed && !listed.some((ch) => ch.id === channelId)) {
		void client.invalidateQueries({ queryKey, exact: true });
	}
};

/**
 * How a provider's groups of one content type sort into categories. Empty
 * until the user or Gemini sorts them.
 */
export const groupHierarchyQuery = (
	providerId: string,
	contentType: string,
	source: Source = LOCAL
) =>
	queryOptions({
		queryKey: [source, "groupHierarchy", providerId, contentType] as const,
		queryFn: () => libraryOf(source).getGroupHierarchy(providerId, contentType),
	});

/** The groups pinned above the others, in order. */
export const pinnedGroupsQuery = (
	providerId: string,
	contentType: string,
	source: Source = LOCAL
) =>
	queryOptions({
		queryKey: [source, "pinnedGroups", providerId, contentType] as const,
		queryFn: () => libraryOf(source).getPinnedGroups(providerId, contentType),
	});

/**
 * The names of the groups of one content type, in the providers' own order.
 * The key starts with the channels', so it loads again whenever they do.
 */
export const groupOrderQuery = (contentType: string, source: Source = LOCAL) =>
	queryOptions({
		queryKey: [...channelsQuery(source).queryKey, "groupOrder", contentType] as const,
		queryFn: () => libraryOf(source).getGroupOrder(contentType),
	});

/** Every loaded order of this device's groups, to load again. */
export const GROUP_ORDERS = {
	queryKey: channelsQuery().queryKey,
	predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => queryKey.includes("groupOrder"),
};

/**
 * Every provider's groups on this device, the hidden ones too. The key starts
 * with the channels', so it loads again whenever they do.
 */
export const groupChoicesQuery = () =>
	queryOptions({
		queryKey: [...channelsQuery().queryKey, "groupChoices"] as const,
		queryFn: () => getGroupChoices(),
	});

/**
 * Every live channel's programs over a range. `version` changes when the
 * guide or the channel list does, which makes it a new query.
 */
export const guideQuery = (range: TimeRange, version: string, source: Source = LOCAL) =>
	queryOptions({
		queryKey: [source, "guide", range.from, range.to, version, "all"] as const,
		queryFn: () => libraryOf(source).getEpgForLiveChannels(range.from, range.to),
	});

/** The guide ids asked for in the same moment, for one range, with the call that loads them. */
interface GuideBatch {
	ids: string[];
	answer: Promise<EpgProgram[]>;
}

const guideBatches = new Map<string, GuideBatch>();

/** The most guide ids one call names, which is all another device takes. */
export const GUIDE_IDS_PER_CALL = 1000;

/**
 * One channel's programs over a range. The ids that ask in the same moment
 * share one backend call for each {@link GUIDE_IDS_PER_CALL} of them, so a
 * list of channels costs one call, as it did before each id had its own query.
 */
export const loadChannelGuide = (
	range: TimeRange,
	id: string,
	source: Source = LOCAL
): Promise<EpgProgram[]> => {
	const batchKey = `${source}:${range.from}:${range.to}`;
	let batch = guideBatches.get(batchKey);
	if (!batch) {
		const ids: string[] = [];
		// The call waits for the other ids asked for in this moment.
		const answer = Promise.resolve().then(() => {
			guideBatches.delete(batchKey);
			// Stryker disable next-line ArrayDeclaration: Each caller keeps only the programs of its own id, so an extra item in the list reaches no one.
			const calls: Promise<EpgProgram[]>[] = [];
			for (let at = 0; at < ids.length; at += GUIDE_IDS_PER_CALL) {
				const some = ids.slice(at, at + GUIDE_IDS_PER_CALL);
				calls.push(libraryOf(source).getEpgForLiveChannels(range.from, range.to, some));
			}
			return Promise.all(calls).then((answers) => answers.flat());
		});
		batch = { ids, answer };
		guideBatches.set(batchKey, batch);
	}
	batch.ids.push(id);
	return batch.answer.then((programs) => programs.filter((p) => p.channelId === id));
};

/** The start of the key of every guide query. */
export const guideKey = (source: Source = LOCAL) => [source, "guide"] as const;

/** The start of the key of every single channel's guide over a range. */
export const channelGuideKey = (range: TimeRange, version: string, source: Source = LOCAL) =>
	[...guideKey(source), range.from, range.to, version, "channel"] as const;

/** One live channel's programs over a range, by its guide id. */
export const channelGuideQuery = (
	range: TimeRange,
	version: string,
	id: string,
	source: Source = LOCAL
) =>
	queryOptions({
		queryKey: [...channelGuideKey(range, version, source), id] as const,
		queryFn: () => loadChannelGuide(range, id, source),
	});

/** How far apart the schedule's start can be and still read the same cache. */
export const SCHEDULE_STEP = 600;

/**
 * One channel's schedule from 12 hours before `at` through 12 hours after.
 * `at` is the start of a step, so the schedule runs one step longer, which
 * covers the 12 hours ahead of any moment in it. `version` goes up when a
 * provider's guide refreshes, which makes it a new query.
 */
export const scheduleQuery = (epgId: string, at: number, version: number, source: Source = LOCAL) =>
	queryOptions({
		queryKey: [source, "schedule", epgId, at, version] as const,
		queryFn: () =>
			libraryOf(source).getEpgProgrammes(
				epgId,
				at - 12 * 3600,
				at + 12 * 3600 + SCHEDULE_STEP
			),
	});

/**
 * The programs whose title matches `term`, from now on. The answer depends on
 * the time, so it's kept for a minute and loads again after that.
 */
export const guideSearchQuery = (term: string, source: Source = LOCAL) =>
	queryOptions({
		queryKey: [source, "guideSearch", term] as const,
		queryFn: () => libraryOf(source).searchEpgProgrammes(term, nowSeconds()),
		staleTime: 60_000,
	});

/**
 * Keeps details that were found until the app loads them again. No details,
 * as when no API key is saved yet, are asked for again the next time, since a
 * key saved in Settings since then may find them.
 */
const keepFound = (query: { state: { data: unknown } }) =>
	query.state.data == null ? 0 : Infinity;

/** The key all of OMDb's details share. */
export const omdbKey = (source: Source = LOCAL) => [source, "omdb"] as const;

/**
 * OMDb's details for a movie or show, by the channel the backend saves them
 * for and the title it searches.
 */
export const omdbQuery = (
	id: string,
	title: string,
	kind: "movie" | "series",
	source: Source = LOCAL
) =>
	queryOptions({
		queryKey: [...omdbKey(source), id, title, kind] as const,
		queryFn: () => libraryOf(source).fetchOmdbData(id, title, kind),
		staleTime: keepFound,
	});

/** Whatson's ratings for an IMDb id. A series is a "show" there. */
export const whatsonQuery = (imdbId: string, kind: "movie" | "series", source: Source = LOCAL) =>
	queryOptions({
		queryKey: [source, "whatson", imdbId, kind] as const,
		queryFn: () =>
			libraryOf(source).fetchWhatsonData(imdbId, kind === "series" ? "show" : "movie"),
		staleTime: keepFound,
	});

/**
 * Loads again, the next time they're shown, the details, ratings and guide
 * data that Settings' "Clear All Caches" deletes from the backend's cache.
 */
export const reloadClearedCaches = (client: QueryClient, source: Source = LOCAL) =>
	Promise.all(
		(["omdb", "whatson", "guide", "schedule", "guideSearch"] as const).map((name) =>
			client.invalidateQueries({ queryKey: [source, name] })
		)
	);

/** The start of every watch history query's key, to mark them all stale at once. */
export const historyKey = (source: Source = LOCAL) => [source, "history"] as const;

/**
 * Every saved place in a movie or episode, which the watched marks come from.
 * Its key is under the history's, so whatever makes the history load again
 * does the same for the marks.
 */
export const playbackPositionsQuery = (source: Source = LOCAL) =>
	queryOptions({
		queryKey: [...historyKey(source), "positions"] as const,
		queryFn: () => libraryOf(source).getPlaybackPositions(),
	});

/** Clears the watch history and what was searched for. The lists start over, rather than show the cleared entries until they load again. */
export const clearHistoryData = async (client: QueryClient): Promise<void> => {
	await clearWatchHistory();
	clearRecentSearches();
	client.removeQueries({ queryKey: historyKey() });
};

/** Clears the backend's caches and loads again what's on screen. */
export const clearCacheData = async (client: QueryClient): Promise<void> => {
	await clearAllCaches();
	reloadClearedCaches(client).catch(() => {});
};

/** Finds every list of watch history entries, and not the saved places. */
export const historyListsFilter = (source: Source) => ({
	queryKey: historyKey(source),
	predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => queryKey[2] !== "positions",
});

/** The newest watch history entries, of one content type or of all. */
export const watchHistoryQuery = (limit: number, contentType?: string, source: Source = LOCAL) =>
	queryOptions({
		queryKey: [...historyKey(source), contentType ?? "all", limit] as const,
		queryFn: () => libraryOf(source).getWatchHistory(limit, contentType),
	});

/**
 * Every download and recording. The backend's progress and removal events
 * keep the cached list up to date between loads.
 */
export const downloadsQuery = (source: Source = LOCAL) =>
	queryOptions({
		queryKey: [source, "downloads"] as const,
		queryFn: () => listDownloads(),
	});

/** Days finished downloads are kept, or null to keep them until removed. */
/** Whether this device may be counted. App uses it for as long as it runs. */
export const tallyQuery = () =>
	queryOptions({
		queryKey: [LOCAL, "tally"] as const,
		queryFn: () => getTally(),
		gcTime: Infinity,
	});

export const downloadRetentionQuery = (source: Source = LOCAL) =>
	queryOptions({
		queryKey: [source, "downloadRetention"] as const,
		queryFn: () => getDownloadRetention(),
	});
