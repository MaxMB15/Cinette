// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

// The library the channel screens show: this device's, or that of the device
// it controls, with the same calls for both, so the screens are the same.

import type { PlaybackItem } from "./destination";
import * as tauri from "./tauri";
import type { Channel } from "./types";

/** Where a query's data comes from: this device, or the device link `n` controls. */
export type Source = "local" | `remote:${number}`;

export const LOCAL: Source = "local";

/** The source of the library of the device link `link` controls. */
export const remoteSource = (link: number): Source => `remote:${link}`;

/** What the channel screens read and change of a library. */
export type Library = Pick<
	typeof tauri,
	| "getAllChannels"
	| "getProviders"
	| "getGroupHierarchy"
	| "getPinnedGroups"
	| "getGroupOrder"
	| "getEpgForLiveChannels"
	| "getEpgProgrammes"
	| "searchEpgProgrammes"
	| "getWatchHistory"
	| "getHistoryChannels"
	| "getPlaybackPosition"
	| "getPlaybackPositions"
	| "getXtreamSeriesEpisodes"
	| "getCachedSeriesEpisodes"
	| "fetchOmdbData"
	| "fetchWhatsonData"
	| "toggleFavorite"
	| "pinGroup"
	| "unpinGroup"
	| "deleteHistoryEntry"
	| "deleteHistorySeries"
	| "clearWatchHistory"
	| "clearWatchHistoryOfType"
>;

/** The library of the device link `link` controls, through `remote_library`. */
const remoteLibrary = (link: number): Library => {
	const ask = <T>(call: tauri.LibraryCall) => tauri.remoteLibrary<T>(link, call);
	const episodes = (seriesId: string) => ask<Channel[]>({ name: "seriesEpisodes", seriesId });
	return {
		getAllChannels: () => ask({ name: "channels" }),
		getProviders: () => ask({ name: "providers" }),
		getGroupHierarchy: (providerId, contentType) =>
			ask({ name: "groupHierarchy", providerId, contentType }),
		getPinnedGroups: (providerId, contentType) =>
			ask({ name: "pinnedGroups", providerId, contentType }),
		getGroupOrder: (contentType) => ask({ name: "groupOrder", contentType }),
		getEpgForLiveChannels: (from, to, ids) => ask({ name: "guide", from, to, ids }),
		getEpgProgrammes: (epgId, from, to) => ask({ name: "schedule", epgId, from, to }),
		searchEpgProgrammes: (query, from) => ask({ name: "guideSearch", query, from }),
		getWatchHistory: (limit, contentType) => ask({ name: "history", limit, contentType }),
		getHistoryChannels: (contentType, channelId, title) =>
			ask({ name: "historyChannels", contentType, channelId, title }),
		getPlaybackPosition: (key) => ask({ name: "playbackPosition", key }),
		getPlaybackPositions: () => ask({ name: "playbackPositions" }),
		getXtreamSeriesEpisodes: episodes,
		// That device has no downloads to show here, so its list is the one it loads.
		getCachedSeriesEpisodes: episodes,
		fetchOmdbData: (id, title, kind) => ask({ name: "omdb", id, title, kind }),
		fetchWhatsonData: (imdbId, kind) => ask({ name: "whatson", imdbId, kind }),
		toggleFavorite: (id) => ask({ name: "toggleFavorite", id }),
		pinGroup: (providerId, contentType, group, order) =>
			ask({ name: "pinGroup", providerId, contentType, group, order }),
		unpinGroup: (providerId, contentType, group) =>
			ask({ name: "unpinGroup", providerId, contentType, group }),
		deleteHistoryEntry: (channelId) => ask({ name: "deleteHistory", channelId }),
		deleteHistorySeries: (seriesTitle) => ask({ name: "deleteHistorySeries", seriesTitle }),
		clearWatchHistory: () => ask({ name: "clearHistory" }),
		clearWatchHistoryOfType: (contentType) => ask({ name: "clearHistory", contentType }),
	};
};

/**
 * The library `source` names. This device's is the backend's own commands,
 * looked up on each call, so a test's mock of one is the one called.
 */
export const libraryOf = (source: Source): Library =>
	source === LOCAL ? tauri : remoteLibrary(Number(source.slice("remote:".length)));

/** What a controller puts in place of the URL of an item on the other device. */
export const REMOTE_URL = "cinette-remote:";

/** The place of one of an item's other sources, after its id in a URL. */
const SOURCE_PLACE = /#(\d+)$/;

/**
 * What `channel` plays on the device it's from: the item's id there, and
 * which of its sources, counted from 0. A URL such as
 * `cinette-remote:<id>#2` names the item and the source. A source picked
 * from an episode's list names another item there, by its URL.
 */
export const remotePick = (channel: Channel): { itemId: string; source: number } => {
	if (!channel.url.startsWith(REMOTE_URL)) return { itemId: channel.id, source: 0 };
	const named = channel.url.slice(REMOTE_URL.length);
	const place = SOURCE_PLACE.exec(named);
	return place
		? { itemId: named.slice(0, place.index), source: Number(place[1]) }
		: { itemId: named, source: 0 };
};

/** The id, on the device it's from, of what `channel` plays. */
export const remoteItemId = (channel: Channel): string => remotePick(channel).itemId;

/** The URL a controller gives source `source` of the other device's item `itemId`. */
export const remoteSourceUrl = (itemId: string, source: number): string =>
	source > 0 ? `${REMOTE_URL}${itemId}#${source}` : `${REMOTE_URL}${itemId}`;

/** `channel` of the other device's library, to play there, called `title`. */
export const remotePlaybackItem = (channel: Channel, title: string): PlaybackItem => {
	const { itemId, source } = remotePick(channel);
	return source > 0
		? { kind: "remote", itemId, title, source }
		: { kind: "remote", itemId, title };
};
