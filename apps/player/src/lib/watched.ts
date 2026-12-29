// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

// What the lists show about what's been watched, from the places the player
// saved. The saved places are few, so everything here starts from them and
// never from the library, which can have 190,000 items.

import { seriesTitleOf, titleKey } from "./channels";
import { dedupeEpisodes, sortEpisodes } from "./episodes";
import { formatCount } from "./format";
import {
	episodeOfKey,
	isFinished,
	playbackKey,
	shouldOfferResume,
	type Resumable,
} from "./playback";
import type { Channel, PlaybackPosition } from "./types";

/** The episode of a show to go on with. */
export interface NextEpisode {
	season: number;
	episode: number;
	/** Seconds left of it, or null when it isn't started. */
	left: number | null;
}

/** How far a movie, an episode or a show is. One that's new has no mark. */
export interface WatchMark {
	/** Watched to the end, or for a show, every episode was. */
	done: boolean;
	/** When it was last watched, in Unix seconds. */
	at: number;
	/** How much of it is watched, from 0 to 1. Null for a show whose episodes aren't known. */
	share: number | null;
	/** Seconds left of a movie or episode. */
	left: number;
	/** Set for a show. */
	show?: ShowProgress;
}

/** How far a show is. `total` is null until its provider has listed its episodes. */
export interface ShowProgress {
	watched: number;
	total: number | null;
	next: NextEpisode | null;
}

/** A show's mark. */
export type ShowMark = WatchMark & { show: ShowProgress };

const markOfPosition = (p: PlaybackPosition): WatchMark | null => {
	const { positionSeconds: position, durationSeconds: duration, updatedAt: at } = p;
	if (p.finished || isFinished(position, duration)) return { done: true, at, share: 1, left: 0 };
	if (duration <= 0 || !shouldOfferResume(position, duration)) return null;
	return { done: false, at, share: position / duration, left: duration - position };
};

/** An episode with a mark. `id` is its key. */
interface MarkedEpisode {
	id: string;
	season: number;
	episode: number;
	mark: WatchMark;
}

/** The one watched last. Of those marked in the same second, the last in the list. */
const watchedLast = <T extends { mark: WatchMark }>(episodes: readonly T[]): T =>
	episodes.reduce((last, ep) => (ep.mark.at >= last.mark.at ? ep : last));

/** The marks of everything the player saved a place for. */
export interface WatchMarks {
	/** A movie's or an episode's mark. */
	ofItem: (item: Resumable) => WatchMark | null;
	/** A show's mark. `episodes` are all of its episodes, or null when they aren't known. */
	ofShow: (title: string, episodes: readonly Channel[] | null) => ShowMark | null;
}

const buildMarks = (positions: readonly PlaybackPosition[]): WatchMarks => {
	// A live channel has no key, and no mark.
	const marks = new Map<string | null, WatchMark>();
	const shows = new Map<string, MarkedEpisode[]>();
	for (const position of positions) {
		const mark = markOfPosition(position);
		if (!mark) continue;
		marks.set(position.contentKey, mark);
		const named = episodeOfKey(position.contentKey);
		if (!named) continue;
		const { title, season, episode } = named;
		const others = shows.get(title) ?? [];
		others.push({ id: position.contentKey, season, episode, mark });
		shows.set(title, others);
	}

	const ofItem = (item: Resumable): WatchMark | null => marks.get(playbackKey(item)) ?? null;

	const ofKnownShow = (episodes: readonly Channel[]): ShowMark | null => {
		const all = sortEpisodes(dedupeEpisodes([...episodes])).map((ep, place) => ({
			...ep,
			place,
			mark: ofItem(ep),
		}));
		const marked = all.flatMap((ep) => (ep.mark ? [{ ...ep, mark: ep.mark }] : []));
		if (marked.length === 0) return null;
		const last = watchedLast(marked);
		const unwatched = all.filter((ep) => !ep.mark?.done);
		// On with the one watched last, or the first new one after it. With
		// none after it, one that was skipped earlier.
		const next = unwatched.find((ep) => ep.place >= last.place) ?? unwatched[0];
		const watched = all.length - unwatched.length;
		return {
			done: unwatched.length === 0,
			at: last.mark.at,
			share: (watched + (next?.mark?.share ?? 0)) / all.length,
			left: 0,
			show: {
				watched,
				total: all.length,
				next:
					next?.season != null && next.episode != null
						? {
								season: next.season,
								episode: next.episode,
								left: next.mark?.left ?? null,
							}
						: null,
			},
		};
	};

	const ofUnknownShow = (marked: MarkedEpisode[]): ShowMark => {
		const { season, episode, mark } = watchedLast(sortEpisodes(marked));
		return {
			done: false,
			at: mark.at,
			share: null,
			left: 0,
			show: {
				watched: marked.filter((ep) => ep.mark.done).length,
				total: null,
				// What comes after a finished one isn't known.
				next: mark.done ? null : { season, episode, left: mark.left },
			},
		};
	};

	// A mark stays the same object until something is watched, so a card that
	// shows it isn't drawn again.
	const showMarks = new Map<
		string,
		{ episodes: readonly Channel[] | null; mark: ShowMark | null }
	>();
	const ofShow: WatchMarks["ofShow"] = (title, episodes) => {
		const key = titleKey(title);
		const marked = shows.get(key);
		if (!marked) return null;
		const made = showMarks.get(key);
		if (made && made.episodes === episodes) return made.mark;
		const mark = episodes ? ofKnownShow(episodes) : ofUnknownShow(marked);
		showMarks.set(key, { episodes, mark });
		return mark;
	};
	return { ofItem, ofShow };
};

const built = new WeakMap<readonly PlaybackPosition[], WatchMarks>();

/** The marks made from `positions`, once for as long as that list is in use. */
export const watchMarks = (positions: readonly PlaybackPosition[]): WatchMarks => {
	const marks = built.get(positions) ?? buildMarks(positions);
	built.set(positions, marks);
	return marks;
};

/** The mark of a card: a movie's own, or that of the show a series card stands for. */
export const cardMark = (
	marks: WatchMarks,
	item: Resumable,
	episodesOf: (show: Resumable) => readonly Channel[] | null
): WatchMark | null =>
	item.contentType === "series"
		? marks.ofShow(seriesTitleOf(item), episodesOf(item))
		: marks.ofItem(item);

/** What's left, such as "42 min left" or "1 h 21 min left". */
export const timeLeft = (seconds: number): string => {
	const minutes = Math.max(1, Math.round(seconds / 60));
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	const time = [hours > 0 && `${hours} h`, rest > 0 && `${rest} min`].filter(Boolean).join(" ");
	return `${time} left`;
};

/** A mark in the few words that fit on a poster. */
export const markLabel = ({ left, show }: WatchMark): string => {
	if (!show) return timeLeft(left);
	return show.next
		? `Next: S${show.next.season} E${show.next.episode}`
		: `${show.watched} watched`;
};

/** How many of a show's or a season's episodes are watched. */
export const watchedOf = (watched: number, total: number): string =>
	`${watched} of ${total} watched`;

const dayOf = (at: number): string => {
	const date = new Date(at * 1000);
	const thisYear = date.getFullYear() === new Date().getFullYear();
	return date.toLocaleDateString([], {
		month: "long",
		day: "numeric",
		...(thisYear ? {} : { year: "numeric" }),
	});
};

/** A mark in a line under a title. */
export const markLine = ({ done, at, left, show }: WatchMark): string => {
	if (!show) return done ? `Watched ${dayOf(at)}` : timeLeft(left);
	const { watched, total, next } = show;
	if (next) {
		const line = `Season ${next.season}, episode ${next.episode} is next`;
		return next.left === null ? line : `${line}, ${timeLeft(next.left)}`;
	}
	return done
		? `Watched all ${formatCount(total ?? watched, "episode")}`
		: `${formatCount(watched, "episode")} watched`;
};
