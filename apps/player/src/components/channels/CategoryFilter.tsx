// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { Fragment, useEffect, useRef } from "react";
import { ChevronDown, Undo2 } from "lucide-react";
import { PRESSABLE, usePressMenu } from "@/hooks/usePressMenu";
import type { HiddenLast } from "@/hooks/useHideGroups";
import { underOf, type PopoverAnchor } from "@/lib/popover";
import { Chip, ChipCount } from "@/components/ui/chip";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { Category } from "@/lib/types";

interface CategoryFilterProps {
	categories: readonly Category[];
	selected: string | null;
	onSelect: (name: string | null) => void;
	/** Opens a group's menu: from the chip of the open group, or on a right click or a held finger on any. */
	onMenu?: (category: Category, at: PopoverAnchor) => void;
	/** What was just hidden, which waits in its place to be taken back. */
	hidden?: HiddenLast | null;
}

/** How much shows beside a chip that's scrolled into view, so there's more to see there. */
const PEEK = 32;

/** The groups as chips in a row that scrolls sideways, with everything first. */
export const CategoryFilter = ({
	categories,
	selected,
	onSelect,
	onMenu,
	hidden = null,
}: CategoryFilterProps) => {
	const rowRef = useRef<HTMLDivElement>(null);
	// The open group stays in view as the groups are sorted, and so does the
	// chip that takes hiding back.
	useEffect(() => {
		const row = rowRef.current!;
		const chips = [...row.querySelectorAll<HTMLElement>("[data-keep]")];
		// With none, these are infinite, and the row stays where it is.
		const left = Math.min(...chips.map((chip) => chip.offsetLeft)) - PEEK;
		const right = Math.max(...chips.map((chip) => chip.offsetLeft + chip.offsetWidth)) + PEEK;
		row.scrollLeft = Math.min(left, Math.max(row.scrollLeft, right - row.clientWidth));
	}, [categories, selected, hidden]);
	const undo = hidden?.undo && <HiddenChip text={hidden.text} onUndo={hidden.undo} />;
	return (
		<ScrollArea ref={rowRef} className="min-w-0 flex-1">
			<div className="flex gap-1.5 pb-1">
				<Chip active={selected === null} onClick={() => onSelect(null)}>
					All
				</Chip>
				{categories.map((cat, i) => (
					<Fragment key={cat.id}>
						{hidden?.at === i && undo}
						<GroupChip
							category={cat}
							active={selected === cat.name}
							onSelect={onSelect}
							onMenu={onMenu && ((at) => onMenu(cat, at))}
						/>
					</Fragment>
				))}
				{hidden && hidden.at >= categories.length && undo}
			</div>
		</ScrollArea>
	);
};

const GroupChip = ({
	category: { name, channelCount },
	active,
	onSelect,
	onMenu,
}: {
	category: Category;
	active: boolean;
	onSelect: (name: string | null) => void;
	onMenu?: (at: PopoverAnchor) => void;
}) => {
	const press = usePressMenu(onMenu);
	const opens = active && onMenu;
	return (
		<Chip
			active={active}
			className={PRESSABLE}
			data-keep={active || undefined}
			aria-haspopup={opens ? "dialog" : undefined}
			onClick={(e) => {
				if (opens) opens(underOf(e.currentTarget));
				else onSelect(active ? null : name);
			}}
			{...press}
		>
			{name}
			<ChipCount>{channelCount}</ChipCount>
			{opens && <ChevronDown aria-hidden strokeWidth={2.6} className="-mr-1 ml-1 size-3.5" />}
		</Chip>
	);
};

/** A chip that takes hiding back, in the place of what was hidden. */
const HiddenChip = ({ text, onUndo }: { text: string; onUndo: () => void }) => (
	<Chip data-keep onClick={onUndo}>
		<span className="opacity-50">{text}</span>
		<span className="ml-2 flex items-center gap-1 font-semibold text-[hsl(214_92%_74%)]">
			<Undo2 aria-hidden strokeWidth={2.4} className="size-3" />
			Undo
		</span>
	</Chip>
);
