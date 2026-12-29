// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { Check, CheckCheck, Download, Heart, List, Play, RotateCcw, Undo2 } from "lucide-react";
import { ActionMenu, type ActionMenuItem } from "@/components/ui/action-menu";
import { useSetWatched } from "@/hooks/useWatchMarks";
import type { PopoverAnchor } from "@/lib/popover";
import type { Channel } from "@/lib/types";
import { timeLeft, type WatchMark } from "@/lib/watched";

export interface WatchMenuProps {
	/** What it's about. */
	title: string;
	mark: WatchMark | null;
	/** What marking it covers: itself, or a show's episodes, which may have to load. */
	items: () => Promise<readonly Channel[]>;
	/** An episode and those before it in its season. */
	upToHere?: readonly Channel[];
	/** Plays it, from where it was left when `resume` is set. */
	onPlay?: (resume: boolean) => void;
	/** Opens a show's episodes. */
	onOpen?: () => void;
	/** A movie or show can be a favorite. */
	favorite?: { on: boolean; toggle: () => void };
	/** Downloads it. */
	onDownload?: () => void;
	/** Where it opens, when that's not what has the focus. */
	at?: PopoverAnchor;
	onClose: () => void;
}

/**
 * What to do with a movie, an episode or a show besides opening it: go on or
 * start over, mark it as watched or as not watched, and what else its screen
 * offers. It closes once the pick is done.
 */
export const WatchMenu = ({
	title,
	mark,
	items,
	upToHere,
	onPlay,
	onOpen,
	favorite,
	onDownload,
	at,
	onClose,
}: WatchMenuProps) => {
	// Undefined for the library of a device this one controls, whose marks only show.
	const setWatched = useSetWatched();
	const [status, setStatus] = useState("");

	const item = (
		icon: ActionMenuItem["icon"],
		label: string,
		run: () => void | Promise<void>,
		more?: Pick<ActionMenuItem, "end" | "filled">
	): ActionMenuItem => ({
		icon,
		label,
		...more,
		run: async () => {
			setStatus("One moment");
			try {
				await run();
				onClose();
			} catch (e) {
				console.error("[WatchMenu] failed:", e);
				setStatus("That didn't work. Try again.");
			}
		},
	});
	const set = async (watched: boolean) => setWatched?.(await items(), watched);
	const started = mark !== null && !mark.done;

	const open: ActionMenuItem[] = [];
	if (onPlay) {
		open.push(
			item(Play, started ? "Resume" : "Play", () => onPlay(started), {
				end: started ? timeLeft(mark.left) : undefined,
				filled: true,
			})
		);
		if (started && setWatched) {
			open.push(item(RotateCcw, "Start over", () => set(false).then(() => onPlay(false))));
		}
	}
	if (onOpen) open.push(item(List, "Show the episodes", onOpen));

	const more: ActionMenuItem[] = [];
	if (setWatched && !mark?.done) more.push(item(Check, "Mark as watched", () => set(true)));
	if (setWatched && upToHere && upToHere.length > 1) {
		const [first, last] = [upToHere[0], upToHere[upToHere.length - 1]];
		more.push(
			item(CheckCheck, `Mark ${first.episode} to ${last.episode} as watched`, () =>
				setWatched(upToHere, true)
			)
		);
	}
	// A show can be partly watched, which starting one episode over doesn't undo.
	if (setWatched && (mark?.done || (mark && onOpen))) {
		more.push(item(Undo2, "Mark as not watched", () => set(false)));
	}
	if (favorite) {
		const { on, toggle } = favorite;
		more.push(
			item(Heart, on ? "Remove from favorites" : "Add to favorites", toggle, { filled: on })
		);
	}

	if (onDownload) more.push(item(Download, "Download", onDownload));

	const sections = [open, more].filter((items) => items.length > 0);
	return (
		<ActionMenu label={title} sections={sections} status={status} at={at} onClose={onClose} />
	);
};
