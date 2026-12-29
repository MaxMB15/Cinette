// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { ArrowDown, ArrowUpDown } from "lucide-react";
import { Menu, MenuItem } from "@/components/ui/menu";
import type { GroupSortPick } from "@/lib/group-sort";
import { writeGroupSort } from "@/lib/player-prefs";
import { cn } from "@/lib/utils";

/** The button beside the groups that picks how they're sorted. The current way turns around. */
export const GroupSortMenu = ({ picks }: { picks: readonly GroupSortPick[] }) => {
	const [open, setOpen] = useState(false);
	const label = `Sort groups: ${picks.find((pick) => pick.current)!.order}`;
	return (
		<Menu
			open={open}
			onOpenChange={setOpen}
			trigger={(props) => (
				<button
					{...props}
					type="button"
					aria-label={label}
					title={label}
					className="flex h-7 w-7 pointer-coarse:h-9 pointer-coarse:w-9 items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
				>
					<ArrowUpDown className="h-4 w-4" aria-hidden />
				</button>
			)}
			className="right-0 top-full mt-1 w-56 border border-border bg-card text-sm"
		>
			{picks.map(({ key, label, order, current, reversed, next }) => (
				<MenuItem
					key={key}
					checked={current}
					onSelect={() => writeGroupSort(next)}
					className="pointer-coarse:min-h-11 hover:bg-accent focus-visible:bg-accent"
				>
					<ArrowDown
						aria-hidden
						className={cn(
							"h-3.5 w-3.5 shrink-0 text-primary",
							!current && "opacity-0",
							reversed && "rotate-180"
						)}
					/>
					<span className="flex-1">{label}</span>
					<span className="text-xs text-muted-foreground">{order}</span>
				</MenuItem>
			))}
		</Menu>
	);
};
