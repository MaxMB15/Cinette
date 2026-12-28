// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { PlaybackPick } from "./playback-options";
import type { GroupSort } from "./player-prefs";
import type { Category } from "./types";

const LABELS: Readonly<Record<GroupSort, string>> = {
	largest: "Largest first",
	smallest: "Smallest first",
	name: "A to Z",
	provider: "Provider order",
};

/** A way to sort groups as the viewer reads it. */
export const groupSortLabel = (sort: GroupSort): string => LABELS[sort];

/**
 * The ways to sort groups, by name. `known` is whether any provider's order
 * is saved. One added before Cinette kept the order has none until it
 * refreshes.
 */
export const groupSortPicks = (known: boolean): PlaybackPick[] =>
	(Object.keys(LABELS) as GroupSort[]).map((key) => ({
		key,
		label: LABELS[key],
		...(key === "provider" && !known && { detail: "A to Z until the playlist refreshes" }),
	}));

/** Makes one collator for every comparison, since making one is slow. */
const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The name without the signs some providers put first, as in "##### AFRICA #####". */
const plainName = (name: string): string => name.replace(/^[^\p{L}\p{N}]+/u, "") || name;

/** Where each group comes in the providers' order. The first place of a name counts. */
export const groupPlaces = (names: readonly string[]): ReadonlyMap<string, number> => {
	const places = new Map<string, number>();
	for (const name of names) if (!places.has(name)) places.set(name, places.size);
	return places;
};

/**
 * `groups` in the order the viewer chose. Groups that tie go by name, as do
 * the ones no provider's order has, which come last there.
 */
export const sortGroups = <T extends Category>(
	groups: readonly T[],
	sort: GroupSort,
	places: ReadonlyMap<string, number>
): T[] => {
	const rank = ({ id, channelCount }: T): number => {
		if (sort === "largest") return -channelCount;
		if (sort === "smallest") return channelCount;
		return sort === "provider" ? (places.get(id) ?? places.size) : 0;
	};
	return groups
		.map((group) => ({ group, rank: rank(group), name: plainName(group.name) }))
		.sort((a, b) => a.rank - b.rank || compare(a.name, b.name))
		.map(({ group }) => group);
};
