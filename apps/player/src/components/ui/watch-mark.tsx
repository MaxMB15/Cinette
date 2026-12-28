// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

// How far a movie, episode or show is watched, on a TV and elsewhere alike.
// The sizes are in rem, and a TV's rem grows with its screen.

import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { markLabel, type WatchMark } from "@/lib/watched";

/** How much is watched, as a bar. Its track takes the text's color, so it shows on any row. */
export const WatchBar = ({ share, className }: { share: number; className?: string }) => (
	<div aria-hidden className={cn("relative h-[0.25rem] overflow-hidden rounded-full", className)}>
		<div className="absolute inset-0 bg-current opacity-25" />
		<div
			className="absolute inset-y-0 left-0 rounded-full bg-primary"
			style={{ width: `${share * 100}%` }}
		/>
	</div>
);

/** The check of something watched to the end. */
export const WatchedIcon = ({ className }: { className?: string }) => (
	<Check aria-label="Watched" className={cn("shrink-0", className)} strokeWidth={2.75} />
);

/** The round check of what's watched. */
const WatchedBadge = ({ className, children }: { className?: string; children: ReactNode }) => (
	<span
		className={cn(
			"flex size-[1.5rem] items-center justify-center rounded-full bg-[hsl(210_20%_96%)] text-[hsl(220_14%_7%)] ring-2 ring-black/70",
			className
		)}
	>
		{children}
	</span>
);

/** A mark over a poster: a check in the corner, or what's left and a bar along its foot. */
export const PosterMark = ({ mark, badge = true }: { mark: WatchMark; badge?: boolean }) => {
	if (mark.done) {
		return badge ? (
			<WatchedBadge className="absolute top-[0.375rem] right-[0.375rem]">
				<WatchedIcon className="size-[1rem]" />
			</WatchedBadge>
		) : null;
	}
	return (
		<div className="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-black/90 via-black/80 to-transparent pt-[1.5rem] text-white">
			<p className="truncate px-[0.4rem] pb-[0.25rem] text-left text-[0.75rem] leading-[1rem] font-semibold">
				{markLabel(mark)}
			</p>
			{mark.share !== null && <WatchBar share={mark.share} className="rounded-none" />}
		</div>
	);
};

/**
 * Marks something as watched, or takes the mark off. It's a check once it's
 * watched. Before that it's an empty ring, which only shows on hover, on focus
 * and on touch screens.
 */
export const WatchedButton = ({
	watched,
	onToggle,
	className,
}: {
	watched: boolean;
	onToggle: () => void;
	/** Its place, for instance. */
	className?: string;
}) => {
	const label = watched ? "Mark as not watched" : "Mark as watched";
	return (
		<button
			type="button"
			onClick={onToggle}
			aria-label={label}
			title={label}
			className={cn(
				"group/watched size-[1.5rem] shrink-0 rounded-full focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
				!watched &&
					"opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
				className
			)}
		>
			<WatchedBadge
				className={cn(!watched && "border-2 border-white/70 bg-black/40 text-white ring-0")}
			>
				<Check
					aria-hidden
					className={cn(
						"size-[1rem]",
						!watched && "opacity-0 group-hover/watched:opacity-100"
					)}
					strokeWidth={2.75}
				/>
			</WatchedBadge>
		</button>
	);
};
