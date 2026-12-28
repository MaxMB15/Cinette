// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState, type ReactNode } from "react";
import { Check, CheckCheck, Eraser, List, Play, RotateCcw, type LucideIcon } from "lucide-react";
import { useSetWatched } from "@/hooks/useWatchMarks";
import type { Channel } from "@/lib/types";
import { timeLeft, type WatchMark } from "@/lib/watched";
import { TvList } from "./TvList";
import { PANEL_LIST_HEIGHT, TvPanel } from "./TvPanel";

const ROW_HEIGHT = 3.4;

export interface TvWatchMenuProps {
	title: string;
	subtitle?: ReactNode;
	mark: WatchMark | null;
	/** What marking it covers: itself, or a show's episodes, which may have to load. */
	items: () => Promise<readonly Channel[]>;
	/** An episode and those before it in its season. */
	upToHere?: readonly Channel[];
	/** Plays it, from where it was left when `resume` is set. */
	onPlay?: (resume: boolean) => void;
	/** Opens a show's episodes. */
	onOpen?: () => void;
	onClose: () => void;
}

interface Option {
	label: string;
	detail?: string;
	icon: LucideIcon;
	run: () => void | Promise<void>;
}

/**
 * What to do with a movie, an episode or a show besides opening it, as the
 * Menu key or a held OK shows: go on or start over, and mark it as watched
 * or as not watched. It closes once the pick is done.
 */
export const TvWatchMenu = ({
	title,
	subtitle,
	mark,
	items,
	upToHere,
	onPlay,
	onOpen,
	onClose,
}: TvWatchMenuProps) => {
	// A TV shows its own library, whose marks can always change.
	const setWatched = useSetWatched()!;
	const [active, setActive] = useState(0);
	const [status, setStatus] = useState("");

	const set = async (watched: boolean) => setWatched(await items(), watched);
	const started = mark !== null && !mark.done;

	const options: Option[] = [];
	if (onPlay) {
		options.push({
			label: started ? "Resume" : "Play",
			detail: started ? timeLeft(mark.left) : undefined,
			icon: Play,
			run: () => onPlay(started),
		});
		if (started) {
			options.push({
				label: "Start over",
				icon: RotateCcw,
				run: () => set(false).then(() => onPlay(false)),
			});
		}
	}
	if (onOpen) options.push({ label: "Show the episodes", icon: List, run: onOpen });
	if (!mark?.done) {
		options.push({ label: "Mark as watched", icon: Check, run: () => set(true) });
	}
	if (upToHere && upToHere.length > 1) {
		const [first, last] = [upToHere[0], upToHere[upToHere.length - 1]];
		options.push({
			label: "Mark up to here as watched",
			detail: `Episodes ${first.episode} to ${last.episode} of this season`,
			icon: CheckCheck,
			run: () => setWatched(upToHere, true),
		});
	}
	if (mark) {
		options.push(
			mark.done
				? { label: "Mark as not watched", icon: Eraser, run: () => set(false) }
				: {
						label: "Clear progress",
						detail: "Puts it back to not started",
						icon: Eraser,
						run: () => set(false),
					}
		);
	}

	const pick = async ({ run }: Option) => {
		setStatus("One moment");
		try {
			await run();
			onClose();
		} catch (e) {
			console.error("[TvWatchMenu] failed:", e);
			setStatus("That didn't work. Try again.");
		}
	};

	return (
		<TvPanel title={title} className="bg-card" onClose={onClose}>
			{subtitle && (
				<p className="-mt-[0.5rem] mb-[0.75rem] truncate px-[0.5rem] text-[0.9rem] leading-[1.2rem] opacity-70">
					{subtitle}
				</p>
			)}
			<TvList
				items={options}
				label="Options"
				itemKey={(option) => option.label}
				active={active}
				onActiveChange={setActive}
				onSelect={(option) => void pick(option)}
				rowHeight={ROW_HEIGHT}
				height={Math.min(PANEL_LIST_HEIGHT, options.length * ROW_HEIGHT)}
				start
				itemClassName="rounded-[0.5rem]"
				renderItem={({ label, detail, icon: Icon }) => (
					<div className="flex h-full items-center gap-[0.75rem] px-[0.75rem]">
						<Icon aria-hidden className="size-[1.25rem] shrink-0" />
						<div className="min-w-0">
							<p className="truncate text-base font-medium">{label}</p>
							{detail && (
								<p className="truncate text-[0.8rem] leading-[1.1rem] opacity-70">
									{detail}
								</p>
							)}
						</div>
					</div>
				)}
			/>
			<p
				role="status"
				className="mt-[0.75rem] px-[0.75rem] text-[0.8rem] leading-[1.1rem] opacity-70"
			>
				{status}
			</p>
		</TvPanel>
	);
};
