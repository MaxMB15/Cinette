// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { GROUP_SORT_KEYS, type GroupSort, type GroupSortKey } from "./player-prefs";
import type { Category } from "./types";

/** What each one is called, and what its two ways around are. */
const NAMES: Readonly<Record<GroupSortKey, { label: string; usual: string; reversed: string }>> = {
	size: { label: "Size", usual: "Largest first", reversed: "Smallest first" },
	name: { label: "Name", usual: "A to Z", reversed: "Z to A" },
	provider: { label: "Provider", usual: "As listed", reversed: "Reversed" },
};

/** Something to sort the groups by, as the viewer sees it. */
export interface GroupSortPick {
	key: GroupSortKey;
	/** Such as "Size". */
	label: string;
	/** Which way around, such as "Largest first": how it is now, or how it would start. */
	order: string;
	/** The groups are sorted by it. */
	current: boolean;
	/** It's the other way around than usual. */
	reversed: boolean;
	/** What picking it sorts by. The current one turns around. */
	next: GroupSort;
}

/**
 * What the groups can be sorted by. `known` is whether any provider's order is
 * saved. One added before Cinette kept the order has none until it refreshes,
 * so that one is left out until then.
 */
export const groupSortPicks = (sort: GroupSort, known: boolean): GroupSortPick[] =>
	GROUP_SORT_KEYS.flatMap((key) => {
		const reversed = sort === `${key}-reversed`;
		const current = reversed || sort === key;
		if (key === "provider" && !known && !current) return [];
		const { label, ...orders } = NAMES[key];
		return {
			key,
			label,
			order: reversed ? orders.reversed : orders.usual,
			current,
			reversed,
			next: sort === key ? (`${key}-reversed` as const) : key,
		};
	});

/** Makes one collator for every comparison, since making one is slow. */
const { compare } = new Intl.Collator(undefined, { numeric: true });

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
 * the ones no provider's order has, which count as the last ones there.
 */
export const sortGroups = <T extends Category>(
	groups: readonly T[],
	sort: GroupSort,
	places: ReadonlyMap<string, number>
): T[] => {
	const turn = sort.endsWith("-reversed") ? -1 : 1;
	const byName = sort.startsWith("name");
	const rank = ({ id, channelCount }: T): number =>
		sort.startsWith("size") ? -channelCount : (places.get(id) ?? places.size);
	return groups
		.map((group) => ({ group, rank: byName ? 0 : rank(group), name: plainName(group.name) }))
		.sort((a, b) => turn * (a.rank - b.rank) || (byName ? turn : 1) * compare(a.name, b.name))
		.map(({ group }) => group);
};
