// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

// The buttons beside what a movie's or a show's drawer is about.

import type { ComponentProps } from "react";
import { Check, Play, Undo2, type LucideIcon } from "lucide-react";
import { WatchBar } from "@/components/ui/watch-mark";
import { useSetWatched } from "@/hooks/useWatchMarks";
import type { Channel } from "@/lib/types";
import { cn } from "@/lib/utils";
import { timeLeft, type WatchMark } from "@/lib/watched";

/** The main button. With something started, it goes on with it and shows how far that is. */
export const PlayButton = ({
	mark,
	episode,
	onPlay,
}: {
	mark: WatchMark | null;
	/** Which episode of a show it plays, such as "S2 E5". */
	episode?: string;
	onPlay: (resume: boolean) => void;
}) => {
	const started = mark !== null && !mark.done;
	return (
		<button
			type="button"
			onClick={() => onPlay(started)}
			className="relative flex h-[2.875rem] w-full items-center justify-center gap-2 overflow-hidden rounded-xl bg-primary text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card focus-visible:outline-hidden active:bg-primary/80 sm:h-[2.625rem]"
		>
			<Play aria-hidden className="size-4 fill-current" />
			{[started ? "Resume" : "Play", episode].filter(Boolean).join(" ")}
			{started && (
				<>
					<span className="font-normal opacity-80">{timeLeft(mark.left)}</span>
					<WatchBar
						share={mark.share!}
						className="absolute inset-x-0 bottom-0 rounded-none [&>:last-child]:bg-current"
					/>
				</>
			)}
		</button>
	);
};

/** The look of the smaller buttons under it, which share a row. */
export const SMALL_BUTTON = cn(
	"flex h-[2.625rem] min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl border border-border text-[0.8125rem] font-semibold whitespace-nowrap text-secondary-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden sm:h-[2.375rem]"
);

export const SmallButton = ({
	icon: Icon,
	children,
	...props
}: ComponentProps<"button"> & { icon: LucideIcon }) => (
	<button type="button" className={SMALL_BUTTON} {...props}>
		<Icon aria-hidden className="size-3.5 shrink-0" />
		{children}
	</button>
);

/** Marks a movie or a whole show as watched, or as not watched. Another device's marks only show. */
export const MarkButton = ({
	items,
	watched,
	short = false,
}: {
	items: readonly Channel[];
	watched: boolean;
	/** Two buttons beside it leave a computer's little room for its words. */
	short?: boolean;
}) => {
	const setWatched = useSetWatched();
	if (!setWatched) return null;
	const label = watched ? "Mark as not watched" : "Mark as watched";
	return (
		<SmallButton
			icon={watched ? Undo2 : Check}
			aria-label={label}
			onClick={() => {
				setWatched(items, !watched).catch(console.error);
			}}
		>
			{short ? (
				<>
					<span className="sm:hidden">{label}</span>
					<span className="max-sm:hidden">{watched ? "Not watched" : "Watched"}</span>
				</>
			) : (
				label
			)}
		</SmallButton>
	);
};
