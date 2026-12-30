// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { Channel, GroupHierarchyEntry } from "./types";

/** Each category once, in the order its first group appears, which is the order they are shown in. */
export const superCategoryNames = (entries: GroupHierarchyEntry[]): string[] => {
	const names = new Set<string>();
	for (const entry of entries) {
		if (entry.superCategory) names.add(entry.superCategory);
	}
	return [...names];
};

/** The provider's own groups for one content type that aren't hidden, in channel order. */
export const groupTitles = (channels: Channel[], contentType: string): string[] => [
	...new Set(
		channels
			.filter((c) => c.contentType === contentType && !c.groupHidden)
			.map((c) => c.groupTitle)
	),
];

/**
 * The saved groups, and after them the provider's groups that aren't saved,
 * without a category. A move saves only the group it moves, and a provider can
 * add groups at any refresh. An empty `saved` stays empty, since nothing is
 * sorted yet.
 */
export const withUnsavedGroups = (
	saved: GroupHierarchyEntry[],
	titles: string[]
): GroupHierarchyEntry[] => {
	const last = saved[saved.length - 1];
	if (!last) return saved;
	const names = new Set(saved.map((e) => e.groupName));
	return [...saved, ...unsortedGroups(last, titles, last.sortOrder + 1, names)];
};

/** Entries for the groups in `titles` that aren't in `skip`, in no category. */
export const unsortedGroups = (
	{ providerId, contentType }: Pick<GroupHierarchyEntry, "providerId" | "contentType">,
	titles: string[],
	firstOrder = 0,
	skip: ReadonlySet<string> = new Set()
): GroupHierarchyEntry[] =>
	titles
		.filter((name) => !skip.has(name))
		.map((groupName, i) => ({
			providerId,
			contentType,
			groupName,
			superCategory: null,
			sortOrder: firstOrder + i,
			isUserOverride: false,
		}));

/**
 * Pairs each group with the names of its first few channels, so Gemini can
 * judge a group by what it holds and not only by its title. Only channels of
 * the given content type count, since a provider can reuse a group title
 * across live, movies and series.
 */
export const groupSamples = (
	channels: Channel[],
	groupNames: string[],
	contentType: string,
	perGroup: number
): [string, string[]][] => {
	const samples = new Map<string, string[]>(groupNames.map((g) => [g, []]));
	for (const c of channels) {
		if (c.contentType !== contentType) continue;
		const names = samples.get(c.groupTitle);
		if (names && names.length < perGroup) names.push(c.name);
	}
	return groupNames.map((g) => [g, samples.get(g) ?? []]);
};
