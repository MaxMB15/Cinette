// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState, type ReactNode } from "react";
import { Eye, Menu } from "lucide-react";
import { GroupsHiddenNotice } from "@/components/channels/GroupsHiddenNotice";
import { KIND_NOUNS } from "@/hooks/useGroupPicker";
import { useAllHidden, useHideGroups } from "@/hooks/useHideGroups";
import type { GroupSorting } from "@/hooks/useSortedGroups";
import { formatCount } from "@/lib/format";
import type { Category, ContentKind } from "@/lib/types";
import { TvGroupMenu } from "./TvGroupMenu";
import { TvGroupPicker } from "./TvGroupPicker";
import { ALL_GROUPS } from "./TvGroups";
import { TvGroupSortButton, TvGroupSortPanel } from "./TvGroupSort";
import { TvButton, TvEmpty, TvHeaderButton } from "./ui";

export interface TvGroupTools {
	/** For the header: how the groups are sorted, and choosing them. */
	buttons: ReactNode;
	/** What's open over the page, and the notice that groups were hidden. */
	panels: ReactNode;
	/** In place of the page when every group is hidden. */
	empty: ReactNode;
	/** Opens the menu of the group the cursor is on. */
	openMenu: () => void;
}

/** What Live TV, Movies and Series share for sorting, hiding and choosing their groups. */
export const useTvGroupTools = ({
	contentType,
	groups,
	group,
	sorting,
	onGoTo,
}: {
	contentType: ContentKind;
	/** The column of groups, the one with everything first. */
	groups: readonly Category[];
	/** The one the cursor is on. */
	group: Category;
	sorting: GroupSorting;
	/** Puts the cursor on another group. */
	onGoTo: (id: string) => void;
}): TvGroupTools => {
	const [open, setOpen] = useState<"menu" | "sort" | "choose" | null>(null);
	const { hide, last, dismiss } = useHideGroups(contentType);
	// The group the cursor was on, to go back to on Undo.
	const [from, setFrom] = useState(ALL_GROUPS);
	const { allHidden } = useAllHidden(groups[0].channelCount === 0, contentType);
	const close = () => setOpen(null);
	const choose = () => {
		// Undo would no longer match what's picked there.
		dismiss();
		setOpen("choose");
	};

	const hideThese = (ids: readonly string[], text: string) => {
		close();
		setFrom(group.id);
		hide(ids, text);
		// The cursor goes on to the next group that's left.
		const gone = new Set(ids);
		const at = groups.indexOf(group);
		const left = (g: Category) => !gone.has(g.id);
		onGoTo((groups.slice(at).find(left) ?? [...groups].reverse().find(left)!).id);
	};
	const undo = () => {
		close();
		// Stryker disable next-line OptionalChaining: Undo only shows while there's something to undo.
		last?.undo?.();
		onGoTo(from);
	};

	return {
		openMenu: () => setOpen("menu"),
		buttons: (
			<div className="flex gap-[0.6rem]">
				{/* One group and the one with everything have no order. */}
				{groups.length > 2 && (
					<TvGroupSortButton sorting={sorting} onOpen={() => setOpen("sort")} />
				)}
				<TvHeaderButton onClick={choose}>
					<Eye aria-hidden />
					Choose groups
				</TvHeaderButton>
			</div>
		),
		empty: allHidden ? (
			<TvEmpty title="Every group here is hidden">
				<TvButton onClick={choose}>Choose groups</TvButton>
			</TvEmpty>
		) : null,
		panels: (
			<>
				{open === "menu" && (
					<TvGroupMenu
						group={group}
						groups={groups}
						noun={KIND_NOUNS[contentType]}
						sorting={sorting}
						undoText={last?.undo && last.text}
						onHide={hideThese}
						onUndo={undo}
						onChoose={choose}
						onSort={() => setOpen("sort")}
						onClose={close}
					/>
				)}
				{open === "sort" && <TvGroupSortPanel sorting={sorting} onClose={close} />}
				{open === "choose" && <TvGroupPicker kind={contentType} onClose={close} />}
				{/* It would lie over the menu, which has Undo too. */}
				<GroupsHiddenNotice last={open ? null : last} onUndo={undo} onDismiss={dismiss} />
			</>
		),
	};
};

/** Beside a group, what the Menu key is for. */
export const TvGroupTip = ({ group }: { group: Category }) => (
	<aside className="min-w-0 flex-1 pt-[0.5rem]">
		<p className="line-clamp-2 text-[1.2rem] leading-[1.6rem] font-semibold">{group.name}</p>
		<p className="mt-[0.2rem] text-[0.9rem] leading-[1.2rem] opacity-70">
			{formatCount(group.channelCount, "channel")}
		</p>
		<p className="mt-[1.25rem] flex items-center gap-[0.75rem] text-[0.9rem] leading-[1.2rem] opacity-80">
			<span className="flex size-[2rem] shrink-0 items-center justify-center rounded-full border-2 border-white/50">
				<Menu aria-label="Menu" className="size-[1.1rem]" />
			</span>
			Hide or sort groups
		</p>
	</aside>
);
