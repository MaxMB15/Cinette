// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { Channel } from "@/lib/types";
import { useTvGroupTools } from "./TvGroupTools";
import { ALL_GROUPS, groupIndex, useTvGroups } from "./TvGroups";
import { useRemembered } from "./tv-nav";

/**
 * Live channels by group, for a screen of groups beside their channels: where
 * its cursor is, kept under `key` while the player has the screen, and what
 * sorts and hides the groups.
 */
export const useGroupedChannels = (key: string, live: readonly Channel[]) => {
	const [place, setPlace] = useRemembered(key, {
		group: ALL_GROUPS,
		channel: 0,
		inGroups: false,
	});
	const { groups, itemsOf, sortPicks } = useTvGroups(live, "All channels", "live");
	const groupAt = groupIndex(groups, place.group);
	const group = groups[groupAt];
	/** A group opens at its first channel. */
	const goTo = (id: string) => setPlace({ group: id, channel: 0, inGroups: true });
	const tools = useTvGroupTools({
		contentType: "live",
		groups,
		group,
		sortPicks,
		onGoTo: goTo,
	});
	return {
		place,
		groups,
		groupAt,
		group,
		channels: itemsOf(group),
		tools,
		toGroup: (index: number) => goTo(groups[index].id),
		toChannel: (index: number) => setPlace({ ...place, channel: index, inGroups: false }),
	};
};
