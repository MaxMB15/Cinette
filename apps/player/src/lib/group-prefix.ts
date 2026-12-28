// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { Category } from "./types";

/**
 * What a provider puts before a group's name to sort them, such as "US" in
 * "US| News", "US: News" and "|US| News", or "24/7" in "24/7| Shows". A dash
 * counts only with spaces around it, as "Sci-Fi" has one too. Null for a name
 * without one.
 */
export const groupPrefix = (name: string): string | null =>
	/^[^\p{L}\p{N}]*([^|:┃│]{1,12}?)\s*(?:[|:┃│]|\s-\s)\s*[^\s|:┃│]/u.exec(name)?.[1] ?? null;

/** The groups whose names start alike. */
export interface PrefixGroups<T> {
	/** As the first of them spells it, or null for the groups that are alone or have none. */
	prefix: string | null;
	groups: T[];
}

/**
 * `groups` by prefix, the one with the most groups first and the rest last.
 * Capitals don't matter. Empty when no two groups share one.
 */
export const byPrefix = <T extends Pick<Category, "name">>(
	groups: readonly T[]
): PrefixGroups<T>[] => {
	const found = new Map<string, PrefixGroups<T> & { prefix: string }>();
	const others: T[] = [];
	for (const group of groups) {
		const prefix = groupPrefix(group.name);
		if (prefix === null) {
			others.push(group);
			continue;
		}
		// Stryker disable next-line MethodExpression: small letters compare the same as capitals.
		const key = prefix.toUpperCase();
		const same = found.get(key);
		if (same) same.groups.push(group);
		else found.set(key, { prefix, groups: [group] });
	}
	const shared: PrefixGroups<T>[] = [];
	for (const entry of found.values()) {
		if (entry.groups.length > 1) shared.push(entry);
		else others.push(...entry.groups);
	}
	if (shared.length === 0) return [];
	shared.sort((a, b) => b.groups.length - a.groups.length);
	return others.length > 0 ? [...shared, { prefix: null, groups: others }] : shared;
};
