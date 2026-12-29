// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { ComponentProps, ReactNode } from "react";
import { Heart, Menu } from "lucide-react";
import { ChannelLogo } from "@/components/channels/ChannelLogo";
import { WatchBar, WatchedIcon } from "@/components/ui/watch-mark";
import { useNow } from "@/hooks/useNow";
import { formatHHMM } from "@/lib/epg-window";
import type { Channel } from "@/lib/types";
import { cn } from "@/lib/utils";
import { markLine, type WatchMark } from "@/lib/watched";

/** The screen's height in rem, from `html.tv` in globals.css. */
export const SCREEN_HEIGHT = 36;
/** The header's share of the screen's height, above the columns. */
export const HEADER_HEIGHT = 3.5;
/** The height left for a screen's columns, with a margin below them. */
export const COLUMN_HEIGHT = SCREEN_HEIGHT - HEADER_HEIGHT - 0.5;

/** Fades what's been watched, except in the row under the cursor. */
export const TV_FADED = "[.tv-cursor:not(:focus)_&]:opacity-50";

/** The time, as a screen's corner shows it. */
export const TvClock = () => {
	const now = useNow();
	return (
		<span className="shrink-0 text-base font-medium whitespace-nowrap tabular-nums opacity-70">
			{formatHHMM(now)}
		</span>
	);
};

/**
 * Says that the Menu key does something with what's under the cursor, and only
 * shows then. It goes inside a `group/page`.
 */
export const TvOptionsHint = ({ className }: { className?: string }) => (
	<span
		className={cn(
			"hidden shrink-0 items-center gap-[0.45rem] text-[0.8rem] leading-[1rem] font-medium opacity-60 group-has-[[data-menu]:focus]/page:flex",
			className
		)}
	>
		<Menu aria-hidden strokeWidth={2.2} className="size-[0.9rem]" />
		Options
	</span>
);

/** A small heading over a column or a row of choices. */
export const TvLabel = ({ className, children }: { className?: string; children: ReactNode }) => (
	<p
		className={cn(
			"text-[0.7rem] leading-[0.9rem] font-semibold tracking-[0.09em] uppercase opacity-60",
			className
		)}
	>
		{children}
	</p>
);

/** A screen's title, and what's beside it or, on Search, in its place. The layout puts the time in the corner. */
export const TvHeader = ({ title, children }: { title?: string; children?: ReactNode }) => (
	<header
		className="flex items-center gap-[1.25rem] px-[1.5rem]"
		style={{ height: `${HEADER_HEIGHT}rem` }}
	>
		{title && <h1 className="text-[1.5rem] leading-[2rem] font-semibold">{title}</h1>}
		{children}
	</header>
);

/** A button with the D-pad's white cursor. */
export const TvButton = ({ className, children, ...props }: ComponentProps<"button">) => (
	<button
		type="button"
		className={cn(
			"tv-cursor flex h-[2.75rem] items-center gap-[0.75rem] rounded-[0.5rem] bg-white/10 px-[1rem] text-base font-medium whitespace-nowrap [&>svg]:shrink-0",
			className
		)}
		{...props}
	>
		{children}
	</button>
);

/** A small logo on a dark tile, which keeps white logos readable on the white cursor. */
export const TvLogo = ({
	url,
	name,
	className,
}: {
	url?: string;
	name: string;
	className?: string;
}) => (
	<ChannelLogo
		url={url}
		className={cn(
			"size-[2.5rem] rounded-[0.375rem] bg-[hsl(220_14%_14%)] text-white",
			className
		)}
		imgClassName="object-contain p-[0.125rem]"
		fallback={<span className="text-base font-semibold">{name.charAt(0).toUpperCase()}</span>}
	/>
);

/** One row of a text list, with the count or the like at its end. */
export const TvTextRow = ({
	lead,
	label,
	end,
	mark = null,
	faded = false,
}: {
	/** Before the label, such as an icon. */
	lead?: ReactNode;
	label: string;
	end?: ReactNode;
	/** How far an episode is watched. */
	mark?: WatchMark | null;
	/** Fades the label, except under the cursor, as a mark does once it's done. */
	faded?: boolean;
}) => (
	<div className="flex h-full items-center gap-[0.5rem] rounded-[0.5rem] px-[0.75rem] text-base font-medium">
		{lead}
		<span className={cn("tv-name min-w-0 flex-1 truncate", (faded || mark?.done) && TV_FADED)}>
			{label}
		</span>
		{mark && <TvRowMark mark={mark} />}
		{end !== undefined && (
			<span
				className={cn(
					"text-[0.8rem] leading-[1rem] tabular-nums",
					typeof end === "string" && "opacity-70"
				)}
			>
				{end}
			</span>
		)}
	</div>
);

/** What a screen says when it has nothing in it, and how to change that. */
export const TvEmpty = ({ title, children }: { title: string; children?: ReactNode }) => (
	<div className="flex h-full flex-col items-start justify-center gap-[1rem] px-[1.5rem]">
		<p className="max-w-[32rem] text-[1.5rem] leading-[2rem] font-semibold">{title}</p>
		{children}
	</div>
);

/** The end of a row: a check for what's watched, or how far the rest is. */
export const TvRowMark = ({ mark }: { mark: WatchMark }) =>
	mark.done ? (
		<WatchedIcon className="size-[1.25rem] opacity-70" />
	) : mark.share === null ? null : (
		<WatchBar share={mark.share} className="w-[5rem] shrink-0" />
	);

/** One row of a channel, movie or show, with a line under its name. */
export const TvChannelRow = ({
	channel,
	mark = null,
	line = mark ? markLine(mark) : undefined,
	end,
}: {
	channel: Pick<Channel, "name" | "logoUrl" | "isFavorite">;
	/** How far it's watched, which fills in the line. */
	mark?: WatchMark | null;
	line?: string;
	end?: ReactNode;
}) => (
	<div className="flex h-full items-center gap-[0.75rem] rounded-[0.5rem] px-[0.5rem]">
		<TvLogo
			url={channel.logoUrl}
			name={channel.name}
			className={mark?.done ? TV_FADED : undefined}
		/>
		<div className="min-w-0 flex-1">
			<p className={cn("tv-name truncate text-base font-medium", mark?.done && TV_FADED)}>
				{channel.name}
			</p>
			{line && <p className="truncate text-[0.8rem] leading-[1.1rem] opacity-70">{line}</p>}
		</div>
		{mark && <TvRowMark mark={mark} />}
		{end !== undefined && (
			<span className="shrink-0 text-[0.8rem] leading-[1rem] opacity-70">{end}</span>
		)}
		{channel.isFavorite && (
			<Heart aria-label="Favorite" className="size-[1rem] shrink-0 fill-current" />
		)}
	</div>
);
