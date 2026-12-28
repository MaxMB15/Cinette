// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { ArrowUpDown } from "lucide-react";
import type { GroupSorting } from "@/hooks/useSortedGroups";
import { groupSortLabel } from "@/lib/group-sort";
import { writeGroupSort, type GroupSort } from "@/lib/player-prefs";
import { TvPickPanel } from "./TvPickPanel";
import { TvHeaderButton } from "./ui";

/** The button above the groups that says how they're sorted, and picks another way. */
export const TvGroupSortButton = ({
	sorting,
	onOpen,
}: {
	sorting: GroupSorting;
	onOpen: () => void;
}) => {
	const label = groupSortLabel(sorting.sort);
	return (
		<TvHeaderButton aria-label={`Sort groups: ${label}`} onClick={onOpen}>
			<ArrowUpDown aria-hidden />
			{label}
		</TvHeaderButton>
	);
};

/** The ways to sort the groups. */
export const TvGroupSortPanel = ({
	sorting,
	onClose,
}: {
	sorting: GroupSorting;
	onClose: () => void;
}) => (
	<TvPickPanel
		title="Sort groups"
		label="Ways to sort"
		picks={sorting.picks}
		current={sorting.sort}
		className="bg-card"
		onPick={(key) => {
			writeGroupSort(key as GroupSort);
			onClose();
		}}
		onClose={onClose}
	/>
);
