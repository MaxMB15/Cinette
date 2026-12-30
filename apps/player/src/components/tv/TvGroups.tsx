// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useMemo } from "react";
import { Undo2 } from "lucide-react";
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

/** What was just hidden, whose row waits in its place to take it back. */
export interface TvHidden {
	/** What the row is called, such as the group's name. */
	text: string;
	/** Where the row is, by how many of the column's groups come before it. */
	at: number;
	/** The cursor is on it. */
	active: boolean;
	onActiveChange: (active: boolean) => void;
	undo: () => void;
}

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
	const { sorted, sortPicks } = useSortedGroups(found, contentType);
	const groups = useMemo(
		() => [{ id: ALL_GROUPS, name: allLabel, channelCount: items.length }, ...sorted],
		[allLabel, items, sorted]
	);
	return { groups, itemsOf, sortPicks };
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

const UndoEnd = () => (
	<span className="flex items-center gap-[0.35rem] font-semibold text-[hsl(214_92%_74%)] [.tv-cursor:focus_&]:text-current">
		<Undo2 aria-hidden strokeWidth={2.3} className="size-[0.9rem]" />
		Undo
	</span>
);

/**
 * The column of groups. What's in the group shows as the cursor reaches it, and
 * OK goes there. On the row of what was just hidden, OK takes it back, and the
 * page beside it stays on the group the cursor came from.
 */
export const TvGroupList = ({
	groups,
	active,
	onActiveChange,
	start,
	onMenu,
	hidden = null,
	label = "Groups",
}: {
	groups: readonly Category[];
	active: number;
	onActiveChange: (index: number) => void;
	start: boolean;
	/** The remote's Menu key on the group the cursor is on, or OK held on it. */
	onMenu?: () => void;
	hidden?: TvHidden | null;
	label?: string;
}) => {
	const at = hidden ? hidden.at : groups.length;
	// The row of what was hidden is null.
	const rows = hidden ? [...groups.slice(0, at), null, ...groups.slice(at)] : groups;
	return (
		<TvList
			className="w-[13rem] shrink-0"
			items={rows}
			label={label}
			// Stryker disable next-line StringLiteral: anything no group is called tells the row apart.
			itemKey={(g) => g?.id ?? "\0hidden"}
			active={hidden?.active ? at : active + (active >= at ? 1 : 0)}
			onActiveChange={(i) => {
				hidden?.onActiveChange(i === at);
				if (i < at) onActiveChange(i);
				else if (i > at) onActiveChange(i - 1);
			}}
			onSelect={(g) => {
				if (g) moveFocus("right");
				else hidden!.undo();
			}}
			onMenu={onMenu}
			rowHeight={ROW_HEIGHT}
			height={COLUMN_HEIGHT}
			start={start}
			renderItem={(g) =>
				g ? (
					<TvTextRow label={g.name} end={g.channelCount.toLocaleString()} />
				) : (
					<TvTextRow label={hidden!.text} faded end={<UndoEnd />} />
				)
			}
			itemClassName="rounded-[0.5rem]"
		/>
	);
};
