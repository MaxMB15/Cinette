// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { Category } from "@/lib/types";

interface CategoryFilterProps {
	categories: Category[];
	selected: string | null;
	onSelect: (name: string | null) => void;
	/** Hides a group. Without it, the open group's chip has no button for that. */
	onHide?: (name: string) => void;
}

export const CategoryFilter = ({ categories, selected, onSelect, onHide }: CategoryFilterProps) => (
	<ScrollArea className="min-w-0 flex-1">
		<div className="flex gap-1.5 pb-1">
			<Chip active={selected === null} onClick={() => onSelect(null)}>
				All
			</Chip>
			{categories.map((cat) => (
				<div key={cat.id} className="flex shrink-0">
					<Chip
						active={selected === cat.name}
						onClick={() => onSelect(cat.name === selected ? null : cat.name)}
						className={cn(onHide && selected === cat.name && "rounded-r-none pr-1.5")}
					>
						{cat.name}
						<span className="ml-1.5 text-[10px] opacity-60">{cat.channelCount}</span>
					</Chip>
					{onHide && selected === cat.name && (
						<button
							type="button"
							aria-label={`Hide ${cat.name}`}
							title="Hide this group"
							onClick={() => onHide(cat.name)}
							className="rounded-r-md bg-primary pl-1 pr-2 text-primary-foreground transition-opacity hover:opacity-80 focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:pl-2 pointer-coarse:pr-3"
						>
							<EyeOff className="h-3.5 w-3.5" aria-hidden />
						</button>
					)}
				</div>
			))}
		</div>
	</ScrollArea>
);

const Chip = ({
	active,
	onClick,
	className,
	children,
}: {
	active: boolean;
	onClick: () => void;
	className?: string;
	children: React.ReactNode;
}) => {
	return (
		<button
			onClick={onClick}
			className={cn(
				"shrink-0 px-3 py-1 rounded-md text-xs font-medium transition-colors",
				active
					? "bg-primary text-primary-foreground"
					: "bg-secondary text-secondary-foreground hover:bg-accent hover:text-foreground",
				className
			)}
		>
			{children}
		</button>
	);
};
