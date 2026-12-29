// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { ArrowDown, Eye, EyeOff, ListChecks } from "lucide-react";
import { formatCount } from "@/lib/format";
import { byPrefix } from "@/lib/group-prefix";
import type { GroupSortPick } from "@/lib/group-sort";
import { writeGroupSort } from "@/lib/player-prefs";
import type { Category } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ALL_GROUPS } from "./TvGroups";
import { TvMenu, type TvMenuItem } from "./TvMenu";
import { TvLabel } from "./ui";

/** What the groups are sorted by. OK on the current one turns it around. */
const SortTiles = ({ picks }: { picks: readonly GroupSortPick[] }) => (
	<div className="flex gap-[0.4rem] px-[0.2rem] pb-[0.2rem]">
		{picks.map(({ key, label, order, current, reversed, next }) => (
			<button
				key={key}
				type="button"
				aria-pressed={current}
				onClick={() => writeGroupSort(next)}
				className={cn(
					"tv-cursor min-w-0 flex-1 rounded-[0.6rem] px-[0.55rem] py-[0.55rem] text-left",
					current ? "bg-primary/16 text-[hsl(214_92%_74%)]" : "bg-white/7"
				)}
			>
				<span className="flex items-center text-[0.9rem] leading-[1.2rem] font-semibold">
					<span className="flex-1">{label}</span>
					{current && (
						<ArrowDown
							aria-hidden
							strokeWidth={2.6}
							className={cn("size-[0.95rem]", reversed && "rotate-180")}
						/>
					)}
				</span>
				<span className="block truncate text-[0.75rem] leading-[1rem] opacity-75">
					{order}
				</span>
			</button>
		))}
	</div>
);

/**
 * What the Menu key opens on a group: hiding it, the ones named like it or all
 * the others, choosing the groups, and how they're sorted. It stays open while
 * the groups are sorted, as they show beside it.
 */
export const TvGroupMenu = ({
	group,
	groups,
	sortPicks,
	onHide,
	onChoose,
	onClose,
}: {
	group: Category;
	/** Every group in the column. */
	groups: readonly Category[];
	sortPicks: readonly GroupSortPick[];
	/** `text` says what was hidden. */
	onHide: (hidden: readonly Category[], text: string) => void;
	onChoose: () => void;
	onClose: () => void;
}) => {
	const all = groups.filter((g) => g.id !== ALL_GROUPS);
	const others = all.filter((g) => g.id !== group.id);
	const alike = byPrefix(all).find((p) => p.prefix !== null && p.groups.includes(group));

	const items: TvMenuItem[] = [];
	if (group.id !== ALL_GROUPS) {
		items.push({
			icon: EyeOff,
			label: "Hide this group",
			run: () => onHide([group], group.name),
		});
		// It's no use when they all have it.
		if (alike && alike.groups.length < all.length) {
			items.push({
				icon: EyeOff,
				label: `Hide every ${alike.prefix} group`,
				end: String(alike.groups.length),
				run: () =>
					onHide(alike.groups, formatCount(alike.groups.length, `${alike.prefix} group`)),
			});
		}
		if (others.length > 0) {
			items.push({
				icon: Eye,
				label: "Show only this group",
				run: () => onHide(others, formatCount(others.length, "other group")),
			});
		}
	}
	items.push({
		icon: ListChecks,
		label: "Choose groups",
		end: all.length.toLocaleString(),
		run: onChoose,
	});

	return (
		<TvMenu label={group.name} sections={[items]} litList onClose={onClose}>
			{/* One group has no order. */}
			{all.length > 1 && (
				<>
					<TvLabel className="px-[0.7rem] pt-[0.2rem] pb-[0.45rem]">Sort by</TvLabel>
					<SortTiles picks={sortPicks} />
				</>
			)}
		</TvMenu>
	);
};
