// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeChannel } from "@/test/channel-fixtures";
import { makeEpisode, makeMovie } from "@/test/detail-fixtures";
import { playbackKey } from "./playback";
import type { Channel, PlaybackPosition } from "./types";
import {
	cardMark,
	markLabel,
	markLine,
	timeLeft,
	watchMarks,
	watchedOf,
	type WatchMark,
} from "./watched";

/** `item` left at `position` of 3000 seconds, `at` this time. */
const left = (item: Channel, position: number, at = 100): PlaybackPosition => ({
	contentKey: playbackKey(item)!,
	positionSeconds: position,
	durationSeconds: 3000,
	updatedAt: at,
	finished: false,
});
const finished = (item: Channel, at = 100): PlaybackPosition => ({
	...left(item, 3000, at),
	finished: true,
});

const film = makeMovie();
const E1 = makeEpisode(1, 1, "One");
const E2 = makeEpisode(1, 2, "Two");
const E3 = makeEpisode(1, 3, "Three");
const F1 = makeEpisode(2, 1, "Back");
const ALL = [F1, E3, E1, E2];

describe("the mark of a movie or episode", () => {
	const markOf = (position: PlaybackPosition) => watchMarks([position]).ofItem(film);

	it("is none for something new, and for a live channel", () => {
		expect(watchMarks([]).ofItem(film)).toBeNull();
		expect(watchMarks([finished(film)]).ofItem(makeChannel({ name: "Sintel" }))).toBeNull();
	});

	it("says how far a started one is", () => {
		expect(markOf(left(film, 750, 42))).toEqual({
			done: false,
			at: 42,
			share: 0.25,
			left: 2250,
		});
	});

	it("is done once it's finished, and near the end as the player counts it", () => {
		const done = { done: true, at: 100, share: 1, left: 0 };
		expect(markOf(finished(film))).toEqual(done);
		expect(markOf(left(film, 2900))).toEqual(done);
	});

	it("is done for one that was marked without ever being opened", () => {
		const marked = { ...finished(film), positionSeconds: 0, durationSeconds: 0 };
		expect(markOf(marked)?.done).toBe(true);
	});

	it("is none for one that barely started, or that has no length", () => {
		expect(markOf(left(film, 29))).toBeNull();
		expect(markOf({ ...left(film, 600), durationSeconds: 0 })).toBeNull();
		expect(markOf(left(film, 30))).not.toBeNull();
	});
});

describe("the mark of a show whose episodes are known", () => {
	const markOf = (...positions: PlaybackPosition[]) => watchMarks(positions).ofShow("Show", ALL);

	it("is none when nothing of it was watched", () => {
		expect(markOf()).toBeNull();
		expect(markOf(finished(film))).toBeNull();
		// Watched from a list that no longer has it.
		expect(markOf(finished(makeEpisode(9, 9, "Gone")))).toBeNull();
	});

	it("counts the episodes and goes on with the started one", () => {
		expect(markOf(finished(E1, 5), left(E2, 1500, 9))).toEqual({
			done: false,
			at: 9,
			share: 1.5 / 4,
			left: 0,
			show: { watched: 1, total: 4, next: { season: 1, episode: 2, left: 1500 } },
		});
	});

	it("goes on with the one after the last that was finished, over seasons too", () => {
		expect(markOf(finished(E1), finished(E2))?.show?.next).toEqual({
			season: 1,
			episode: 3,
			left: null,
		});
		expect(markOf(finished(E3))?.show?.next).toEqual({ season: 2, episode: 1, left: null });
		// Marked in the same second, so the last in order counts.
		expect(markOf(finished(E3), finished(E1))?.show?.next?.season).toBe(2);
	});

	it("leaves behind a started one when a later episode was watched since", () => {
		const mark = markOf(left(E1, 600, 1), finished(E2, 2));
		expect(mark?.show?.next).toEqual({ season: 1, episode: 3, left: null });
	});

	it("passes over the ones already watched, and comes back to a skipped one", () => {
		expect(markOf(finished(E2, 1), finished(E1, 2))?.show?.next?.episode).toBe(3);
		expect(markOf(finished(F1))?.show?.next).toEqual({ season: 1, episode: 1, left: null });
	});

	it("is done when every episode is, with nothing next", () => {
		const mark = markOf(...ALL.map((ep) => finished(ep)));
		expect(mark?.done).toBe(true);
		expect(mark?.share).toBe(1);
		expect(mark?.show).toEqual({ watched: 4, total: 4, next: null });
	});

	it("counts an episode from two sources once", () => {
		const copies = [E1, { ...E1, id: "copy" }, E2];
		expect(watchMarks([finished(E1)]).ofShow("Show", copies)?.show?.total).toBe(2);
	});

	it("names no next episode that has no numbers", () => {
		const extra = makeEpisode(1, 1, "", { season: 1, episode: undefined, name: "Show Extra" });
		const special = makeEpisode(1, 1, "", { season: undefined, name: "Show Special" });
		for (const last of [extra, special]) {
			const episodes = [E1, last];
			const mark = watchMarks([finished(E1)]).ofShow("Show", episodes);
			expect(mark?.show).toEqual({ watched: 1, total: 2, next: null });
		}
	});
});

describe("the mark of a show whose episodes aren't known", () => {
	const markOf = (...positions: PlaybackPosition[]) =>
		watchMarks(positions).ofShow(" SHOW ", null);

	it("counts what's watched, and never says it's all of it", () => {
		expect(markOf(finished(E2, 7), finished(E1, 8))).toEqual({
			done: false,
			at: 8,
			share: null,
			left: 0,
			show: { watched: 2, total: null, next: null },
		});
	});

	it("goes on with the started one that was watched last", () => {
		expect(markOf(finished(E1, 1), left(E2, 600, 5), left(F1, 1200, 4))?.show).toEqual({
			watched: 1,
			total: null,
			next: { season: 1, episode: 2, left: 2400 },
		});
	});

	it("is none when its only episode barely started", () => {
		expect(markOf(left(E1, 10))).toBeNull();
	});

	it("takes the last in order of those marked in the same second", () => {
		expect(markOf(left(F1, 600), finished(E1))?.show?.next?.season).toBe(2);
	});
});

describe("watchMarks", () => {
	it("gives the same marks until the positions change", () => {
		const positions = [finished(E1), left(film, 600)];
		const marks = watchMarks(positions);
		expect(watchMarks(positions)).toBe(marks);
		expect(marks.ofItem(film)).toBe(marks.ofItem({ ...film }));
		const show = marks.ofShow("Show", ALL);
		expect(marks.ofShow("Show", ALL)).toBe(show);
		// Another list of episodes counts again.
		expect(marks.ofShow("Show", [E1])?.done).toBe(true);
		expect(watchMarks([...positions])).not.toBe(marks);
	});

	it("gives a card the mark of its movie or its show", () => {
		const marks = watchMarks([finished(film), finished(E1)]);
		const known = vi.fn(() => [E1]);
		expect(cardMark(marks, film, known)).toBe(marks.ofItem(film));
		expect(known).not.toHaveBeenCalled();
		const show = { ...E1, name: "Show" };
		expect(cardMark(marks, show, known)?.show?.total).toBe(1);
		expect(known).toHaveBeenCalledExactlyOnceWith(show);
	});
});

describe("what a mark says", () => {
	beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 11, 28) }));
	afterEach(() => vi.useRealTimers());

	const started: WatchMark = { done: false, at: 0, share: 0.5, left: 2520 };
	const show = (next: NonNullable<WatchMark["show"]>["next"], done = false): WatchMark => ({
		...started,
		done,
		show: { watched: 12, total: 24, next },
	});

	it.each([
		[1, "1 min left"],
		[89, "1 min left"],
		[2520, "42 min left"],
		[3570, "1 h left"],
		[4860, "1 h 21 min left"],
	])("rounds %d seconds to %s", (seconds, text) => expect(timeLeft(seconds)).toBe(text));

	it("fits on a poster", () => {
		expect(markLabel(started)).toBe("42 min left");
		expect(markLabel(show({ season: 2, episode: 5, left: 60 }))).toBe("Next: S2 E5");
		expect(markLabel(show(null))).toBe("12 watched");
	});

	it("says more in a row", () => {
		expect(markLine(started)).toBe("42 min left");
		expect(markLine(show({ season: 2, episode: 5, left: 1440 }))).toBe(
			"Season 2, episode 5 is next, 24 min left"
		);
		expect(markLine(show({ season: 2, episode: 6, left: null }))).toBe(
			"Season 2, episode 6 is next"
		);
		expect(markLine(show(null))).toBe("12 episodes watched");
		expect(markLine(show(null, true))).toBe("Watched all 24 episodes");
		expect(watchedOf(4, 8)).toBe("4 of 8 watched");
	});

	it("says when something was watched, with the year once it's another one", () => {
		const watched = (date: Date) => markLine({ ...started, done: true, at: +date / 1000 });
		const day = (date: Date, year: boolean) =>
			date.toLocaleDateString([], {
				month: "long",
				day: "numeric",
				...(year && { year: "numeric" }),
			});
		const lately = new Date(2026, 11, 12);
		const before = new Date(2025, 11, 12);
		expect(watched(lately)).toBe(`Watched ${day(lately, false)}`);
		expect(watched(before)).toBe(`Watched ${day(before, true)}`);
		expect(watched(before)).toContain("2025");
	});
});
