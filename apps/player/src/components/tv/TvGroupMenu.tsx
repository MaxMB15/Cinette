// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { ArrowUpDown, Eye, EyeOff, ListChecks, Undo2, type LucideIcon } from "lucide-react";
import type { GroupSorting } from "@/hooks/useSortedGroups";
import { formatCount } from "@/lib/format";
import { byPrefix, groupPrefix } from "@/lib/group-prefix";
import { groupSortLabel } from "@/lib/group-sort";
import type { Category } from "@/lib/types";
import { ALL_GROUPS } from "./TvGroups";
import { TvList } from "./TvList";
import { PANEL_LIST_HEIGHT, TvPanel } from "./TvPanel";

const ROW_HEIGHT = 3.5;

interface Item {
	id: string;
	icon: LucideIcon;
	label: string;
	detail?: string;
	run: () => void;
}

/**
 * What the Menu key opens on a group: hiding it, the ones named like it or all
 * the others, and what else there is to do with the groups. OK twice, on Menu
 * and here, hides a group.
 */
export const TvGroupMenu = ({
	group,
	groups,
	noun,
	sorting,
	undoText,
	onHide,
	onUndo,
	onChoose,
	onSort,
	onClose,
}: {
	group: Category;
	/** Every group in the column. */
	groups: readonly Category[];
	/** What the groups hold, such as "channel". */
	noun: string;
	sorting: GroupSorting;
	/** What was hidden just now, while it can still be undone. */
	undoText?: string;
	/** `text` says what was hidden. */
	onHide: (ids: readonly string[], text: string) => void;
	onUndo: () => void;
	onChoose: () => void;
	onSort: () => void;
	onClose: () => void;
}) => {
	const [active, setActive] = useState(0);
	const others = groups.filter((g) => g.id !== ALL_GROUPS && g.id !== group.id);
	const prefix = groupPrefix(group.name);
	// Hiding every group with it is no use when they all have it.
	const alike = byPrefix(groups.filter((g) => g.id !== ALL_GROUPS)).find(
		(p) => p.prefix !== null && p.groups.some((g) => g.id === group.id)
	);
	const ids = (of: readonly Category[]) => of.map((g) => g.id);

	const items: Item[] = [];
	if (group.id !== ALL_GROUPS) {
		items.push({
			id: "hide",
			icon: EyeOff,
			label: "Hide this group",
			run: () => onHide([group.id], `${group.name} is hidden`),
		});
		if (alike && alike.groups.length <= others.length) {
			const count = formatCount(alike.groups.length, `${prefix} group`);
			items.push({
				id: "alike",
				icon: EyeOff,
				label: `Hide all ${count}`,
				run: () => onHide(ids(alike.groups), `${count} are hidden`),
			});
		}
		if (others.length > 0) {
			const count = formatCount(others.length, "other group");
			items.push({
				id: "only",
				icon: Eye,
				label: "Show only this group",
				detail: `Hides ${count}`,
				run: () =>
					onHide(ids(others), `${count} ${others.length === 1 ? "is" : "are"} hidden`),
			});
		}
	}
	if (undoText) {
		items.push({ id: "undo", icon: Undo2, label: "Undo", detail: undoText, run: onUndo });
	}
	items.push(
		{ id: "choose", icon: ListChecks, label: "Choose groups", run: onChoose },
		{
			id: "sort",
			icon: ArrowUpDown,
			label: "Sort groups",
			detail: groupSortLabel(sorting.sort),
			run: onSort,
		}
	);

	return (
		<TvPanel title={group.name} className="bg-card" onClose={onClose}>
			<p className="mb-[0.75rem] px-[0.5rem] text-[0.9rem] leading-[1.2rem] opacity-70">
				{formatCount(group.channelCount, noun)}
			</p>
			<TvList
				items={items}
				label="What to do"
				itemKey={(item) => item.id}
				active={active}
				onActiveChange={setActive}
				onSelect={(item) => item.run()}
				rowHeight={ROW_HEIGHT}
				height={PANEL_LIST_HEIGHT - 2}
				start
				itemClassName="rounded-[0.5rem]"
				renderItem={({ icon: Icon, label, detail }) => (
					<div className="flex h-full items-center gap-[0.875rem] rounded-[0.5rem] px-[0.75rem]">
						<Icon aria-hidden className="size-[1.25rem] shrink-0" />
						<div className="min-w-0 flex-1">
							<p className="truncate text-base font-medium">{label}</p>
							{detail && (
								<p className="truncate text-[0.8rem] leading-[1.1rem] opacity-70">
									{detail}
								</p>
							)}
						</div>
					</div>
				)}
			/>
		</TvPanel>
	);
};
