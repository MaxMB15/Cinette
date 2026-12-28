// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useMemo } from "react";
import { useSortedGroups } from "@/hooks/useSortedGroups";
import { categoriesOf, channelsByGroup } from "@/lib/channels";
import { moveFocus } from "@/lib/tv-focus";
import type { Category, Channel } from "@/lib/types";
import { TvList } from "./TvList";
import { COLUMN_HEIGHT, TvTextRow } from "./ui";

// A channel with no group has the empty group title, so this can't be empty too.
/** The id of the group with every item. */
export const ALL_GROUPS = "\0all";
const ROW_HEIGHT = 2.75;

/**
 * The groups of `items` as the viewer sorts them, after one with all of them,
 * and what's in a group.
 */
export const useTvGroups = (items: readonly Channel[], allLabel: string, contentType: string) => {
	const { found, itemsOf } = useMemo(() => {
		const byGroup = channelsByGroup(items);
		return {
			found: categoriesOf(byGroup).map((g) => ({ ...g, name: g.name || "No group" })),
			itemsOf: ({ id }: Category): readonly Channel[] =>
				id === ALL_GROUPS ? items : (byGroup.get(id) ?? []),
		};
	}, [items]);
	const { sorted, sorting } = useSortedGroups(found, contentType);
	const groups = useMemo(
		() => [{ id: ALL_GROUPS, name: allLabel, channelCount: items.length }, ...sorted],
		[allLabel, items, sorted]
	);
	return { groups, itemsOf, sorting };
};

/**
 * Where the group with this id is, or the one with everything when it's gone.
 * A screen remembers the id, so its place stays when the groups are sorted
 * another way.
 */
export const groupIndex = (groups: readonly Category[], id: string): number =>
	Math.max(
		0,
		groups.findIndex((g) => g.id === id)
	);

/** The column of groups. What's in the group shows as the cursor reaches it, and OK goes there. */
export const TvGroupList = ({
	groups,
	active,
	onActiveChange,
	start,
	onMenu,
	label = "Groups",
}: {
	groups: readonly Category[];
	active: number;
	onActiveChange: (index: number) => void;
	start: boolean;
	/** The remote's Menu key, on the group the cursor is on. */
	onMenu?: () => void;
	label?: string;
}) => (
	<div
		className="w-[13rem] shrink-0"
		onKeyDown={(e) => {
			if (e.key !== "ContextMenu" || !onMenu) return;
			e.preventDefault();
			onMenu();
		}}
	>
		<TvList
			items={groups}
			label={label}
			itemKey={(g) => g.id}
			active={active}
			onActiveChange={onActiveChange}
			onSelect={() => moveFocus("right")}
			rowHeight={ROW_HEIGHT}
			height={COLUMN_HEIGHT}
			start={start}
			renderItem={(g) => <TvTextRow label={g.name} end={g.channelCount.toLocaleString()} />}
			itemClassName="rounded-[0.5rem]"
		/>
	</div>
);
