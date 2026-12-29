// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { ArrowDown, Eye, EyeOff, ListChecks } from "lucide-react";
import { ActionMenu, type ActionMenuItem } from "@/components/ui/action-menu";
import { formatCount } from "@/lib/format";
import { byPrefix } from "@/lib/group-prefix";
import type { GroupSortPick } from "@/lib/group-sort";
import { writeGroupSort } from "@/lib/player-prefs";
import type { PopoverAnchor } from "@/lib/popover";
import type { Category } from "@/lib/types";
import { cn } from "@/lib/utils";

/** What the groups are sorted by. A press on the current one turns it around. */
const SortTiles = ({ picks }: { picks: readonly GroupSortPick[] }) => (
	<>
		<p className="px-3 pt-1 pb-2 text-[0.8125rem] font-semibold text-muted-foreground sm:px-2.5 sm:text-[0.6875rem] tv:px-[0.7rem] tv:pt-[0.2rem] tv:pb-[0.45rem] tv:text-[0.7rem] tv:leading-[0.9rem] tv:tracking-[0.09em] tv:uppercase">
			Sort <span className="tv:hidden">groups </span>by
		</p>
		<div className="flex gap-1.5 px-1 pb-1 tv:gap-[0.4rem] tv:px-[0.2rem] tv:pb-[0.2rem]">
			{picks.map(({ key, label, order, current, reversed, next }) => (
				<button
					key={key}
					type="button"
					aria-pressed={current}
					onClick={() => writeGroupSort(next)}
					className={cn(
						"min-w-0 flex-1 rounded-xl px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden sm:rounded-lg sm:py-1.5",
						"tv-cursor tv:rounded-[0.6rem] tv:px-[0.55rem] tv:py-[0.55rem] tv:transition-none tv:focus-visible:ring-0",
						current
							? "bg-primary/16 text-[hsl(214_92%_74%)]"
							: "bg-white/7 hover:bg-white/12"
					)}
				>
					<span className="flex items-center text-[0.9375rem] leading-5 font-semibold sm:text-[0.8125rem] sm:leading-4.5 tv:text-[0.9rem] tv:leading-[1.2rem]">
						<span className="flex-1">{label}</span>
						{current && (
							<ArrowDown
								aria-hidden
								strokeWidth={2.6}
								className={cn(
									"size-4 transition-transform sm:size-3.5 tv:size-[0.95rem] tv:transition-none",
									reversed && "rotate-180"
								)}
							/>
						)}
					</span>
					<span className="block truncate text-[0.8125rem] leading-4.5 opacity-75 sm:text-[0.6875rem] sm:leading-4 tv:text-[0.75rem] tv:leading-[1rem]">
						{order}
					</span>
				</button>
			))}
		</div>
	</>
);

/**
 * What there is to do with a group: hiding it, the ones named like it or all
 * the others. Then choosing the groups, and how they're sorted. It stays open
 * while they're sorted, as they show beside it.
 */
export const GroupMenu = ({
	group,
	groups,
	noun,
	sortPicks,
	more = [],
	at,
	onHide,
	onChoose,
	onClose,
}: {
	/** The group it's about, or null for all of them. */
	group: Category | null;
	/** Every group beside it, without one that has everything. */
	groups: readonly Category[];
	/** What a group holds, such as "channel". */
	noun: string;
	/** Left out when the groups don't show as a list to sort. */
	sortPicks?: readonly GroupSortPick[];
	/** What else its screen offers. */
	more?: readonly ActionMenuItem[];
	/** Where it opens, when that's not what has the focus. */
	at?: PopoverAnchor;
	/** Hides `these`, picked on `group`. `text` says what they are. Neither this nor `onChoose` is there for another device's library. */
	onHide?: (group: Category, these: readonly Category[], text: string) => void;
	onChoose?: () => void;
	onClose: () => void;
}) => {
	const others = groups.filter((g) => g !== group);
	const alike = byPrefix(groups).find(
		(p) => p.prefix !== null && p.groups.some((g) => g === group)
	);

	const items: ActionMenuItem[] = [];
	if (group && onHide) {
		items.push({
			icon: EyeOff,
			label: "Hide this group",
			run: () => onHide(group, [group], group.name),
		});
		// It's no use when they all have it.
		if (alike && alike.groups.length < groups.length) {
			const { prefix, groups: these } = alike;
			items.push({
				icon: EyeOff,
				label: `Hide every ${prefix} group`,
				end: String(these.length),
				run: () => onHide(group, these, formatCount(these.length, `${prefix} group`)),
			});
		}
		if (others.length > 0) {
			items.push({
				icon: Eye,
				label: "Show only this group",
				run: () => onHide(group, others, formatCount(others.length, "other group")),
			});
		}
	}
	items.push(...more);
	if (onChoose) {
		items.push({
			icon: ListChecks,
			label: "Choose groups",
			end: groups.length.toLocaleString(),
			run: onChoose,
		});
	}

	return (
		<ActionMenu
			label={group?.name ?? "Groups"}
			detail={group ? formatCount(group.channelCount, noun) : undefined}
			sections={items.length > 0 ? [items] : []}
			at={at}
			litList
			onClose={onClose}
		>
			{/* One group has no order. */}
			{sortPicks && groups.length > 1 && <SortTiles picks={sortPicks} />}
		</ActionMenu>
	);
};
