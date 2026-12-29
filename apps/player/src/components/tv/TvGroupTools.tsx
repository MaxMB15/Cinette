// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState, type ReactNode } from "react";
import { GroupMenu } from "@/components/channels/GroupMenu";
import { GroupsHiddenNotice } from "@/components/channels/GroupsHiddenNotice";
import { KIND_NOUNS } from "@/hooks/useGroupPicker";
import { useHiddenGroups, useHiddenLife, useHideGroups } from "@/hooks/useHideGroups";
import type { GroupSortPick } from "@/lib/group-sort";
import type { Category, ContentKind } from "@/lib/types";
import { TvGroupPicker } from "./TvGroupPicker";
import { ALL_GROUPS, type TvHidden } from "./TvGroups";
import { TvButton, TvEmpty } from "./ui";

export interface TvGroupTools {
	/** What's open over the page, and why groups couldn't be hidden. */
	panels: ReactNode;
	/** In place of the page when every group is hidden. */
	empty: ReactNode;
	/** For the column of groups. */
	hidden: TvHidden | null;
	/** There are groups to go to, hide or show again, so the column has a use. */
	useful: boolean;
	/** Opens the menu of the group the cursor is on. */
	openMenu: () => void;
}

/** What Live TV, Movies and Series share for sorting, hiding and choosing their groups. */
export const useTvGroupTools = ({
	contentType,
	groups,
	group,
	sortPicks,
	onGoTo,
}: {
	contentType: ContentKind;
	/** The column of groups, the one with everything first. */
	groups: readonly Category[];
	/** The one the cursor is on. */
	group: Category;
	sortPicks: readonly GroupSortPick[];
	/** Puts the cursor on another group. */
	onGoTo: (id: string) => void;
}): TvGroupTools => {
	const [open, setOpen] = useState<"menu" | "choose" | null>(null);
	const { hide, last, dismiss } = useHideGroups(contentType);
	// The group to go back to on Undo, and whether the cursor is on its row.
	// Stryker disable next-line ObjectLiteral,BooleanLiteral: hiding sets both before either is read.
	const [row, setRow] = useState({ from: ALL_GROUPS, active: false });
	// "All" and one group show the same items.
	const several = groups.length > 2;
	const { anyHidden } = useHiddenGroups(!several, contentType);
	const close = () => setOpen(null);
	const choose = () => {
		// Undo would no longer match what's picked there.
		dismiss();
		setOpen("choose");
	};

	const undo = last?.undo;
	useHiddenLife(last, row, dismiss);

	const hideThese = (group: Category, these: readonly Category[], text: string) => {
		close();
		setRow({ from: group.id, active: false });
		// "All" is always left.
		onGoTo(hide(groups, group, these, text)!.id);
	};
	const hidden: TvHidden | null = undo
		? {
				text: last.text,
				at: last.at,
				active: row.active,
				onActiveChange: (active) => {
					if (active !== row.active) setRow({ ...row, active });
				},
				undo: () => {
					undo();
					onGoTo(row.from);
				},
			}
		: null;

	return {
		openMenu: () => setOpen("menu"),
		hidden,
		useful: several || anyHidden || hidden !== null,
		empty:
			anyHidden && groups[0].channelCount === 0 ? (
				<TvEmpty title="Every group here is hidden">
					<div className="flex gap-[0.75rem]">
						{hidden && <TvButton onClick={hidden.undo}>Undo</TvButton>}
						<TvButton onClick={choose}>Choose groups</TvButton>
					</div>
				</TvEmpty>
			) : null,
		panels: (
			<>
				{open === "menu" && (
					<GroupMenu
						group={group.id === ALL_GROUPS ? null : group}
						groups={groups.slice(1)}
						noun={KIND_NOUNS[contentType]}
						sortPicks={sortPicks}
						onHide={hideThese}
						onChoose={choose}
						onClose={close}
					/>
				)}
				{open === "choose" && <TvGroupPicker kind={contentType} onClose={close} />}
				{last && !undo && (
					<GroupsHiddenNotice last={last} onUndo={dismiss} onDismiss={dismiss} />
				)}
			</>
		),
	};
};
