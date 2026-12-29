// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { Check, CheckCheck, Heart, List, Play, RotateCcw, Undo2 } from "lucide-react";
import { useSetWatched } from "@/hooks/useWatchMarks";
import type { Channel } from "@/lib/types";
import { timeLeft, type WatchMark } from "@/lib/watched";
import { TvMenu, type TvMenuItem } from "./TvMenu";

export interface TvWatchMenuProps {
	/** What it's about, for a screen reader. */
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
	onClose: () => void;
}

/**
 * What to do with a movie, an episode or a show besides opening it, as the
 * Menu key or a held OK shows: go on or start over, and mark it as watched
 * or as not watched. It closes once the pick is done.
 */
export const TvWatchMenu = ({
	title,
	mark,
	items,
	upToHere,
	onPlay,
	onOpen,
	favorite,
	onClose,
}: TvWatchMenuProps) => {
	// A TV shows its own library, whose marks can always change.
	const setWatched = useSetWatched()!;
	const [status, setStatus] = useState("");

	const item = (
		icon: TvMenuItem["icon"],
		label: string,
		run: () => void | Promise<void>,
		more?: Pick<TvMenuItem, "end" | "filled">
	): TvMenuItem => ({
		icon,
		label,
		...more,
		run: async () => {
			setStatus("One moment");
			try {
				await run();
				onClose();
			} catch (e) {
				console.error("[TvWatchMenu] failed:", e);
				setStatus("That didn't work. Try again.");
			}
		},
	});
	const set = async (watched: boolean) => setWatched(await items(), watched);
	const started = mark !== null && !mark.done;

	const open: TvMenuItem[] = [];
	if (onPlay) {
		open.push(
			item(Play, started ? "Resume" : "Play", () => onPlay(started), {
				end: started ? timeLeft(mark.left) : undefined,
				filled: true,
			})
		);
		if (started) {
			open.push(item(RotateCcw, "Start over", () => set(false).then(() => onPlay(false))));
		}
	}
	if (onOpen) open.push(item(List, "Show the episodes", onOpen));

	const more: TvMenuItem[] = [];
	if (!mark?.done) more.push(item(Check, "Mark as watched", () => set(true)));
	if (upToHere && upToHere.length > 1) {
		const [first, last] = [upToHere[0], upToHere[upToHere.length - 1]];
		more.push(
			item(CheckCheck, `Mark ${first.episode} to ${last.episode} as watched`, () =>
				setWatched(upToHere, true)
			)
		);
	}
	// A show can be partly watched, which starting one episode over doesn't undo.
	if (mark?.done || (mark && onOpen)) {
		more.push(item(Undo2, "Mark as not watched", () => set(false)));
	}
	if (favorite) {
		const { on, toggle } = favorite;
		more.push(
			item(Heart, on ? "Remove from favorites" : "Add to favorites", toggle, { filled: on })
		);
	}

	const sections = [open, more].filter((items) => items.length > 0);
	return <TvMenu label={title} sections={sections} status={status} onClose={onClose} />;
};
