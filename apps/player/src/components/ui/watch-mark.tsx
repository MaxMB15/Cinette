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

/** The round check of what's watched, dark enough to show on any picture. */
const WatchedBadge = ({ className, children }: { className?: string; children: ReactNode }) => (
	<span
		className={cn(
			"flex size-[1.35rem] items-center justify-center rounded-full bg-black/60 text-white",
			className
		)}
	>
		{children}
	</span>
);

/** A mark inside a poster: a check in the corner, or what's left over a short bar at its foot. */
export const PosterMark = ({ mark, badge = true }: { mark: WatchMark; badge?: boolean }) => {
	if (mark.done) {
		return badge ? (
			<WatchedBadge className="absolute top-[0.4rem] right-[0.4rem]">
				<WatchedIcon className="size-[0.85rem]" />
			</WatchedBadge>
		) : null;
	}
	return (
		<div className="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-black/90 via-black/75 to-transparent px-[0.45rem] pt-[2.2rem] pb-[0.45rem] text-left text-white">
			<p className="truncate text-[0.725rem] leading-[0.95rem] font-semibold">
				{markLabel(mark)}
			</p>
			{mark.share !== null && (
				<WatchBar share={mark.share} className="mt-[0.3rem] h-[0.2rem]" />
			)}
		</div>
	);
};

/**
 * Marks something as watched, or takes the mark off, with a pointer or the
 * keyboard. It's a check once it's watched. Before that it's an empty ring,
 * which only shows on hover and on focus. On a touch screen it only shows
 * what's watched, and the menu under a held finger changes that.
 */
export const WatchedButton = ({
	watched,
	onToggle,
	plain = false,
	className,
}: {
	watched: boolean;
	onToggle: () => void;
	/** Without the disc that sets it off from a picture. */
	plain?: boolean;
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
				"group/watched size-[1.35rem] shrink-0 rounded-full pointer-coarse:pointer-events-none focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
				!watched &&
					"opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100",
				className
			)}
		>
			<WatchedBadge
				className={cn(
					!watched && "border border-white/75 bg-black/35",
					plain && "bg-transparent text-muted-foreground"
				)}
			>
				<Check
					aria-hidden
					className={cn(
						"size-[0.85rem]",
						!watched && "opacity-0 group-hover/watched:opacity-100"
					)}
					strokeWidth={2.75}
				/>
			</WatchedBadge>
		</button>
	);
};
