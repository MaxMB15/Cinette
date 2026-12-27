// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { Category, Channel } from "@/lib/types";

/**
 * The channel list's categories. Each id is the group name, a channel with
 * no group counts under "", and the largest group comes first.
 */
export const categoriesByCount = (channels: Channel[]): Category[] => {
	const counts: Record<string, number> = {};
	for (const ch of channels) {
		const key = ch.groupTitle || "";
		counts[key] = (counts[key] ?? 0) + 1;
	}
	return Object.entries(counts)
		.map(([name, channelCount]) => ({ id: name, name, channelCount }))
		.sort((a, b) => b.channelCount - a.channelCount);
};

/** How many channels the named group holds, or 0 when it is not listed. */
export const channelCountFor = (categories: Category[], groupName: string): number =>
	categories.find((c) => c.name === groupName)?.channelCount ?? 0;

/** The channels under each key `keyOf` gives them, in the order they come. */
export const groupChannels = (
	channels: readonly Channel[],
	keyOf: (channel: Channel) => string
): Map<string, Channel[]> => {
	const groups = new Map<string, Channel[]>();
	for (const ch of channels) {
		const key = keyOf(ch);
		const group = groups.get(key);
		if (group) group.push(ch);
		else groups.set(key, [ch]);
	}
	return groups;
};

/**
 * Merges movies that share a title, so a film offered by several providers
 * shows once with the other streams as alternate sources.
 */
export const dedupeByTitle = (channels: Channel[]): Channel[] =>
	Array.from(groupChannels(channels, (ch) => ch.name).values(), ([first, ...others]) =>
		others.length === 0
			? first
			: {
					...first,
					logoUrl: [first, ...others].find((ch) => ch.logoUrl)?.logoUrl,
					sources: [...first.sources, ...others.flatMap((ch) => [ch.url, ...ch.sources])],
				}
	);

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
