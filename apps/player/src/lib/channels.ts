// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { Category, Channel } from "@/lib/types";

/** How many channels the named group holds, or 0 when it is not listed. */
export const channelCountFor = (categories: Category[], groupName: string): number =>
	categories.find((c) => c.name === groupName)?.channelCount ?? 0;

/** The channels under each key `keyOf` gives them, in the order they come. One with none is left out. */
export const groupChannels = (
	channels: readonly Channel[],
	keyOf: (channel: Channel) => string | null
): Map<string, Channel[]> => {
	const groups = new Map<string, Channel[]>();
	for (const ch of channels) {
		const key = keyOf(ch);
		if (key === null) continue;
		const group = groups.get(key);
		if (group) group.push(ch);
		else groups.set(key, [ch]);
	}
	return groups;
};

/**
 * The channels of each provider group that isn't hidden. One with no group is
 * under "".
 */
export const channelsByGroup = (channels: readonly Channel[]): Map<string, Channel[]> =>
	groupChannels(channels, (ch) => (ch.groupHidden ? null : ch.groupTitle || ""));

/** Copies of one movie or show, with one whose group shows first if there is one. */
export const shownFirst = (copies: Channel[]): Channel[] =>
	copies[0].groupHidden
		? [...copies].sort((a, b) => Number(!!a.groupHidden) - Number(!!b.groupHidden))
		: copies;

/** The groups of {@link channelsByGroup}, with the group's name as the id. */
export const categoriesOf = (groups: ReadonlyMap<string, readonly Channel[]>): Category[] =>
	Array.from(groups, ([name, channels]) => ({
		id: name,
		name,
		channelCount: channels.length,
	}));

/**
 * Merges movies that share a title, so a film offered by several providers
 * shows once with the other streams as alternate sources.
 */
export const dedupeByTitle = (channels: Channel[]): Channel[] =>
	Array.from(groupChannels(channels, (ch) => ch.name).values(), (copies) => {
		const [first, ...others] = shownFirst(copies);
		if (others.length === 0) return first;
		return {
			...first,
			logoUrl: copies.find((ch) => ch.logoUrl)?.logoUrl,
			sources: [...first.sources, ...others.flatMap((ch) => [ch.url, ...ch.sources])],
		};
	});

/**
 * The show a series episode belongs to. The channel's own seriesTitle wins,
 * otherwise the name up to its SxxExx code, so "Breaking Bad S01E02 Cat's in
 * the Bag" belongs to "Breaking Bad".
 */
export const seriesTitleOf = (ch: Pick<Channel, "name" | "seriesTitle">): string =>
	ch.seriesTitle ?? ch.name.replace(/\s+S\d{1,3}E\d{1,3}.*/i, "").trim();

/** A title to compare by, as two that differ only in case and spacing
 *  name the same show or channel. */
export const titleKey = (title: string): string => title.trim().toLowerCase().replace(/\s+/g, " ");

/** Whether `ch` is an Xtream series, whose provider lists its episodes apart. */
export const isXtreamSeries = (ch: Pick<Channel, "url">): boolean =>
	ch.url.startsWith("xtream://series/");
