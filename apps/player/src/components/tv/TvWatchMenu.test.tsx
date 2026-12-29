// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { WatchMark } from "@/lib/watched";
import { deferred } from "@/test/deferred";
import { makeEpisode, makeMovie } from "@/test/detail-fixtures";
import { TvWatchMenu } from "./TvWatchMenu";

const setWatched = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useWatchMarks", () => ({ useSetWatched: () => setWatched }));

const film = makeMovie();
const STARTED: WatchMark = { done: false, at: 1, share: 0.5, left: 2520 };
const DONE: WatchMark = { done: true, at: 1, share: 1, left: 0 };

const onClose = vi.fn();
const onPlay = vi.fn();
const menu = (props: Partial<ComponentProps<typeof TvWatchMenu>> = {}) =>
	render(
		<TvWatchMenu
			title="Sintel"
			mark={null}
			items={async () => [film]}
			onClose={onClose}
			{...props}
		/>
	);
const labels = () => screen.getAllByRole("button").map((row) => row.textContent);
const pick = (name: RegExp) =>
	act(async () => void fireEvent.click(screen.getByRole("button", { name })));

beforeEach(() => setWatched.mockResolvedValue(undefined));
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("TvWatchMenu", () => {
	it("offers to play something new, and starts on that", async () => {
		menu({ onPlay });
		expect(screen.getByRole("dialog", { name: "Sintel" })).toBeInTheDocument();
		expect(labels()).toEqual(["Play", "Mark as watched"]);
		expect(document.activeElement).toBe(screen.getByRole("button", { name: "Play" }));
		expect(document.activeElement!.querySelector("svg")).toHaveClass("fill-current");
		await pick(/^Play$/);
		expect(onPlay).toHaveBeenCalledExactlyOnceWith(false);
		expect(onClose).toHaveBeenCalledOnce();
	});

	it("offers to go on with something started", async () => {
		menu({ onPlay, mark: STARTED });
		expect(labels()).toEqual(["Resume42 min left", "Start over", "Mark as watched"]);
		await pick(/^Resume/);
		expect(onPlay).toHaveBeenCalledExactlyOnceWith(true);
		expect(setWatched).not.toHaveBeenCalled();
	});

	it("forgets the place before it starts over", async () => {
		const saved = deferred<void>();
		setWatched.mockReturnValue(saved.promise);
		menu({ onPlay, mark: STARTED });
		await pick(/^Start over/);
		expect(setWatched).toHaveBeenCalledExactlyOnceWith([film], false);
		expect(onPlay).not.toHaveBeenCalled();
		expect(screen.getByRole("status")).toHaveTextContent("One moment");
		await act(async () => saved.resolve());
		expect(onPlay).toHaveBeenCalledExactlyOnceWith(false);
	});

	it("takes the mark off a show that's partly watched too", async () => {
		menu({ mark: STARTED, onOpen: vi.fn() });
		await pick(/^Mark as watched/);
		await pick(/^Mark as not watched/);
		expect(setWatched.mock.calls).toEqual([
			[[film], true],
			[[film], false],
		]);
		expect(onClose).toHaveBeenCalledTimes(2);
	});

	it("takes the mark off what's watched", async () => {
		menu({ onPlay, mark: DONE });
		expect(labels()).toEqual(["Play", "Mark as not watched"]);
		await pick(/^Mark as not/);
		expect(setWatched).toHaveBeenCalledExactlyOnceWith([film], false);
	});

	it("opens a show's episodes, and has nothing to play", async () => {
		const onOpen = vi.fn();
		menu({ onOpen });
		expect(labels()).toEqual(["Show the episodes", "Mark as watched"]);
		await pick(/^Show/);
		expect(onOpen).toHaveBeenCalledOnce();
		expect(onClose).toHaveBeenCalledOnce();
	});

	it("marks an episode and the ones before it", async () => {
		const upToHere = [1, 2, 3].map((n) => makeEpisode(1, n, `Part ${n}`));
		menu({ upToHere });
		expect(labels()).toContain("Mark 1 to 3 as watched");
		await pick(/^Mark 1 to 3/);
		expect(setWatched).toHaveBeenCalledExactlyOnceWith(upToHere, true);
	});

	it("has nothing before the first episode to mark", () => {
		menu({ upToHere: [makeEpisode(1, 1, "Pilot")] });
		expect(labels()).toEqual(["Mark as watched"]);
	});

	it("stays open and says so when a show's episodes don't load", async () => {
		const failure = new Error("offline");
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		menu({ items: () => Promise.reject(failure) });
		expect(screen.getByRole("status")).toBeEmptyDOMElement();
		await pick(/^Mark as watched/);
		expect(screen.getByRole("status")).toHaveTextContent("That didn't work. Try again.");
		expect(onClose).not.toHaveBeenCalled();
		expect(logged).toHaveBeenCalledWith("[TvWatchMenu] failed:", failure);
		logged.mockRestore();
	});

	it("adds a movie or show to the favorites, or takes it out", async () => {
		const toggle = vi.fn();
		menu({ favorite: { on: false, toggle } });
		await pick(/^Add to favorites$/);
		expect(toggle).toHaveBeenCalledOnce();
		expect(onClose).toHaveBeenCalledOnce();
		cleanup();
		menu({ favorite: { on: true, toggle } });
		const remove = screen.getByRole("button", { name: "Remove from favorites" });
		expect(remove.querySelector("svg")).toHaveClass("fill-current");
		cleanup();
		menu({ favorite: { on: false, toggle } });
		const add = screen.getByRole("button", { name: "Add to favorites" });
		expect(add.querySelector("svg")).not.toHaveClass("fill-current");
	});
});
