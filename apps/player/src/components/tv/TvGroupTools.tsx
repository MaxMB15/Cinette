// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useState, type ReactNode } from "react";
import { GroupsHiddenNotice } from "@/components/channels/GroupsHiddenNotice";
import { useHiddenGroups, useHideGroups } from "@/hooks/useHideGroups";
import { useLatestRef } from "@/hooks/useLatestRef";
import type { GroupSortPick } from "@/lib/group-sort";
import type { Category, ContentKind } from "@/lib/types";
import { TvGroupMenu } from "./TvGroupMenu";
import { TvGroupPicker } from "./TvGroupPicker";
import { ALL_GROUPS, type TvHidden } from "./TvGroups";
import { TvButton, TvEmpty } from "./ui";

/** How long the row of what was hidden waits, from when it shows or the cursor reaches it. */
export const HIDDEN_LIFE = 8_000;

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
	// The row of what was hidden, and the group to go back to on Undo.
	const [row, setRow] = useState({ from: ALL_GROUPS, at: 0, active: false });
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
	const dismissRef = useLatestRef(dismiss);
	useEffect(() => {
		if (!undo) return;
		const gone = setTimeout(() => dismissRef.current(), HIDDEN_LIFE);
		return () => clearTimeout(gone);
	}, [undo, row, dismissRef]);

	const hideThese = (these: readonly Category[], text: string) => {
		close();
		const gone = new Set(these);
		const left = (g: Category) => !gone.has(g);
		const at = groups.indexOf(group);
		setRow({ from: group.id, at: groups.slice(0, at).filter(left).length, active: false });
		hide(
			these.map((g) => g.id),
			text
		);
		// The cursor goes on to the next group that's left.
		onGoTo((groups.slice(at).find(left) ?? [...groups].reverse().find(left)!).id);
	};
	const hidden: TvHidden | null = undo
		? {
				text: last.text,
				at: row.at,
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
					<TvGroupMenu
						group={group}
						groups={groups}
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
