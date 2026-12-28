// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { ArrowUpDown } from "lucide-react";
import type { GroupSorting } from "@/hooks/useSortedGroups";
import { groupSortLabel } from "@/lib/group-sort";
import { writeGroupSort, type GroupSort } from "@/lib/player-prefs";
import { TvPickPanel } from "./TvPickPanel";
import { TvButton } from "./ui";

/** The button above the groups that says how they're sorted, and picks another way. */
export const TvGroupSort = ({ sorting }: { sorting: GroupSorting }) => {
	const [open, setOpen] = useState(false);
	const label = groupSortLabel(sorting.sort);
	return (
		<>
			<TvButton
				aria-label={`Sort groups: ${label}`}
				onClick={() => setOpen(true)}
				className="h-[2.25rem] gap-[0.5rem] px-[0.75rem] text-[0.875rem]"
			>
				<ArrowUpDown aria-hidden className="size-[1rem]" />
				{label}
			</TvButton>
			{open && (
				<TvPickPanel
					title="Sort groups"
					label="Ways to sort"
					picks={sorting.picks}
					current={sorting.sort}
					className="bg-card"
					onPick={(key) => {
						writeGroupSort(key as GroupSort);
						setOpen(false);
					}}
					onClose={() => setOpen(false)}
				/>
			)}
		</>
	);
};
