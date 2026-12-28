// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLibrarySource } from "@/hooks/useLibrary";
import { usePlayerPref } from "@/hooks/usePlayerPref";
import { groupPlaces, groupSortPicks, sortGroups } from "@/lib/group-sort";
import type { PlaybackPick } from "@/lib/playback-options";
import { GROUP_SORT_EVENT, readGroupSort, type GroupSort } from "@/lib/player-prefs";
import { groupOrderQuery } from "@/lib/queries";
import type { Category } from "@/lib/types";

/** How the groups are sorted, and the ways there are. */
export interface GroupSorting {
	sort: GroupSort;
	picks: readonly PlaybackPick[];
}

// The order before it loads, or when it fails to, kept the same between renders.
const NO_NAMES: string[] = [];

/**
 * The groups of one content type in the order the viewer chose. Keep `groups`
 * the same between renders.
 */
export const useSortedGroups = <T extends Category>(groups: readonly T[], contentType: string) => {
	const sort = usePlayerPref(readGroupSort, GROUP_SORT_EVENT);
	// A device with an older Cinette can't say, which reads as no order.
	const order = useQuery(groupOrderQuery(contentType, useLibrarySource()));
	const names = order.data ?? NO_NAMES;
	const places = useMemo(() => groupPlaces(names), [names]);
	const sorted = useMemo(() => sortGroups(groups, sort, places), [groups, sort, places]);
	const known = order.isPending || places.size > 0;
	const sorting: GroupSorting = useMemo(
		() => ({ sort, picks: groupSortPicks(known) }),
		[sort, known]
	);
	return { sorted, sorting };
};
