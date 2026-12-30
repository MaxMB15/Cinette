// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useWatchHistory } from "@/hooks/useWatchHistory";
import { isFireTv } from "@/lib/platform";
import { addRecentSearch, readRecentSearches } from "@/lib/recent-searches";
import { TV_START_ATTRIBUTE, moveFocus } from "@/lib/tv-focus";
import type { Channel, WatchHistoryEntry } from "@/lib/types";
import { makeChannel, makeHistoryEntry } from "@/test/channel-fixtures";
import { MISSING_TEXT } from "./TvHistory";
import type { TvKind } from "./TvKinds";
import { TvSearch } from "./TvSearch";
import { TvNavContext } from "./tv-nav";

vi.mock("@/hooks/useNow", () => ({ useNow: () => 1_800_000_000 }));
vi.mock("@/hooks/useWatchHistory", () => ({ useWatchHistory: vi.fn() }));
vi.mock("@/lib/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/platform")>()),
	isFireTv: vi.fn(() => false),
}));
vi.mock("@/lib/tv-focus", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/tv-focus")>()),
	moveFocus: vi.fn(() => true),
}));
const markOf = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useWatchMarks", () => ({ useCardMarks: () => markOf }));

const named = (name: string, overrides: Partial<Channel> = {}): Channel =>
	makeChannel({ id: name, name, ...overrides });

const NEWS = named("News");
const NEWSREEL = named("Newsreel", { contentType: "movie" });
const NEWSDESK = named("Newsdesk", { contentType: "movie" });
const NEWSROOM = named("Newsroom", { contentType: "series" });
const KINDS: readonly TvKind[] = [
	{ name: "Live TV", items: [NEWS] },
	{ name: "Movies", items: [NEWSREEL, NEWSDESK] },
	{ name: "Series", items: [NEWSROOM] },
];

const historyIs = (entries: WatchHistoryEntry[]) =>
	vi
		.mocked(useWatchHistory)
		.mockReturnValue({ entries } as unknown as ReturnType<typeof useWatchHistory>);

interface Place {
	text: string;
	kind: string | null;
	item: number;
	inResults: boolean;
}

const startingAt = (place: Partial<Place>) =>
	new Map<string, unknown>([
		["search", { text: "", kind: null, item: 0, inResults: false, ...place }],
	]);

const search = ({
	memory = new Map<string, unknown>(),
	onOpen = () => {},
	onMenu = () => {},
	onOpenEntry = () => {},
	kinds = KINDS,
	loadingRest = false,
	missingId,
}: {
	memory?: Map<string, unknown>;
	onOpen?: (item: Channel) => void;
	onMenu?: (item: Channel) => void;
	onOpenEntry?: (entry: WatchHistoryEntry) => void;
	kinds?: readonly TvKind[];
	loadingRest?: boolean;
	missingId?: string;
} = {}) => (
	<TvNavContext.Provider value={{ section: "search", openSection: () => {}, memory }}>
		<TvSearch
			kinds={kinds}
			loadingRest={loadingRest}
			onOpen={onOpen}
			onMenu={onMenu}
			onOpenEntry={onOpenEntry}
			missingId={missingId}
		/>
	</TvNavContext.Provider>
);

const field = () =>
	screen.getByRole<HTMLInputElement>("searchbox", {
		name: "Search for a channel, movie or show",
	});
const list = (name: string) => screen.getByRole("listbox", { name });
const kinds = () => list("Kinds");
const active = (box: HTMLElement) => within(box).getByRole("option", { selected: true });
const names = (box: HTMLElement) =>
	within(box)
		.getAllByRole("option")
		.map((row) => row.textContent);
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });

beforeEach(() => {
	localStorage.clear();
	historyIs([]);
	markOf.mockReset().mockReturnValue(null);
	vi.mocked(isFireTv).mockReturnValue(false);
});
afterEach(cleanup);

describe("TvSearch", () => {
	it("starts on an empty field in the title's place, with nothing under it to choose", () => {
		render(search());
		expect(screen.queryByRole("heading")).not.toBeInTheDocument();
		expect(field().closest("header")).not.toBeNull();
		expect(field()).toHaveValue("");
		expect(field().placeholder).toBe("Channel, movie or show");
		expect(field()).toHaveAttribute(TV_START_ATTRIBUTE, "");
		expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
		expect(screen.queryByText("Searched before")).not.toBeInTheDocument();
		expect(screen.queryByText("Watched lately")).not.toBeInTheDocument();
	});

	it("keeps the system's keyboard from changing the text", () => {
		render(search());
		expect(field()).toHaveAttribute("autocorrect", "off");
		expect(field()).toHaveAttribute("spellcheck", "false");
	});

	describe("before anything is typed", () => {
		it("shows a microphone in the field on a Fire TV, whose keyboard has one", () => {
			const icon = () => field().closest(".tv-field")!.lastElementChild;
			const { unmount } = render(search());
			expect(icon()?.tagName).toBe("DIV");
			unmount();
			vi.mocked(isFireTv).mockReturnValue(true);
			render(search());
			expect(icon()).toHaveClass("lucide-mic");
		});

		it("lists what was searched for before, and searches for it again", () => {
			addRecentSearch("newsr");
			addRecentSearch("dune");
			render(search());
			expect(screen.getByText("Searched before")).toBeInTheDocument();
			const recent = list("Searched before");
			expect(names(recent)).toEqual(["dune", "newsr"]);
			expect(recent.style.height).toBe("30.2rem");
			expect(active(recent).style.height).toBe("2.75rem");
			fireEvent.keyDown(active(recent), { key: "ArrowDown" });
			fireEvent.keyDown(active(recent), { key: "Enter" });
			expect(field()).toHaveValue("newsr");
			expect(names(kinds())).toEqual(["Movies1", "Series1"]);
		});

		it("fits what was watched beside what was searched for", () => {
			historyIs(
				Array.from({ length: 8 }, (_, i) =>
					makeHistoryEntry({
						channelId: `m${i}`,
						channelName: `Movie ${i}`,
						contentType: "movie",
					})
				)
			);
			const left = (name: RegExp) => screen.getByRole("option", { name }).style.left;
			const { unmount } = render(search());
			expect(left(/Movie 7$/)).toBe("49.4375rem");
			unmount();
			addRecentSearch("dune");
			render(search());
			expect(left(/Movie 5$/)).toBe("35.3125rem");
			expect(left(/Movie 6$/)).toBe("0rem");
		});

		it("shows the movies and shows watched lately, each show once, and opens them", () => {
			const entries = [
				makeHistoryEntry({ channelId: "live", channelName: "News" }),
				makeHistoryEntry({
					channelId: "e2",
					channelName: "Show S01E02",
					contentType: "series",
					seriesTitle: "Show",
				}),
				makeHistoryEntry({ channelId: "m", channelName: "Show", contentType: "movie" }),
				makeHistoryEntry({
					channelId: "e1",
					channelName: "show S01E01",
					contentType: "series",
					seriesTitle: "show",
				}),
			];
			historyIs(entries);
			const onOpenEntry = vi.fn();
			render(search({ onOpenEntry }));
			expect(screen.getByText("Watched lately")).toBeInTheDocument();
			expect(useWatchHistory).toHaveBeenCalledWith(
				40,
				undefined,
				"[TvSearch] failed to fetch history:"
			);
			expect(markOf).toHaveBeenCalledWith({ name: "Show", contentType: "series" });
			expect(markOf).toHaveBeenCalledWith({ name: "Show", contentType: "movie" });
			const lately = list("Watched lately");
			expect(names(lately)).toEqual(["SShow", "SShow"]);
			fireEvent.keyDown(active(lately), { key: "ArrowRight" });
			fireEvent.keyDown(active(lately), { key: "Enter" });
			expect(onOpenEntry).toHaveBeenCalledExactlyOnceWith(entries[2]);
		});

		it("shows two rows of what was watched", () => {
			historyIs(
				Array.from({ length: 17 }, (_, i) =>
					makeHistoryEntry({
						channelId: `m${i}`,
						channelName: `Movie ${i}`,
						contentType: "movie",
					})
				)
			);
			render(search());
			expect(names(list("Watched lately"))).toHaveLength(16);
			expect(list("Watched lately").style.height).toBe("25.5rem");
		});

		it("follows the history as it loads and changes, and keeps what's still there", () => {
			const movie = (id: string) =>
				makeHistoryEntry({ channelId: id, channelName: id, contentType: "movie" });
			const { rerender } = render(search());
			historyIs([movie("a"), movie("b")]);
			rerender(search({ missingId: "x" }));
			const row = screen.getByRole("option", { name: /b$/ });
			fireEvent.keyDown(active(list("Watched lately")), { key: "ArrowRight" });
			historyIs([movie("b")]);
			rerender(search({ missingId: "y" }));
			expect(screen.getByRole("option", { name: /b$/ })).toBe(row);
			expect(screen.getByRole("status")).toBeEmptyDOMElement();
		});

		it("shows a poster where there is one", () => {
			const logo = "http://logo.example.test/a.png";
			historyIs([
				makeHistoryEntry({ channelId: "m", contentType: "movie", channelLogo: logo }),
			]);
			const { container } = render(search());
			expect(container.querySelector("img")).toHaveAttribute("src", logo);
		});

		it("says when what was picked has gone, while the cursor is on it", () => {
			historyIs([
				makeHistoryEntry({ channelId: "a", channelName: "A", contentType: "movie" }),
				makeHistoryEntry({ channelId: "b", channelName: "B", contentType: "movie" }),
			]);
			render(search({ missingId: "a" }));
			expect(screen.getByRole("status")).toHaveTextContent(MISSING_TEXT);
			fireEvent.keyDown(active(list("Watched lately")), { key: "ArrowRight" });
			expect(screen.getByRole("status")).toBeEmptyDOMElement();
		});
	});

	describe("results", () => {
		it("shows what has the text, by kind", () => {
			render(search());
			type("news");
			expect(names(kinds())).toEqual(["Live TV1", "Movies2", "Series1"]);
			expect(names(list("Live TV"))).toEqual(["NNews"]);
			expect(screen.queryByText("Searched before")).not.toBeInTheDocument();
		});

		it("leaves out the kinds with nothing", () => {
			render(search());
			type("newsr");
			expect(names(kinds())).toEqual(["Movies1", "Series1"]);
			expect(names(list("Movies"))).toEqual(["NNewsreel"]);
		});

		it("stops at two hundred of a kind", () => {
			const items = Array.from({ length: 201 }, (_, i) =>
				makeChannel({ id: `n${i}`, name: `News ${i}` })
			);
			const memory = startingAt({ text: "news" });
			render(search({ memory, kinds: [{ name: "Live TV", items }] }));
			expect(names(kinds())).toEqual(["Live TV200"]);
		});

		it("lists channels in rows, and lays posters out six to a row", () => {
			render(search({ memory: startingAt({ text: "news" }) }));
			expect(list("Live TV").style.height).toBe("32rem");
			expect(active(list("Live TV")).style.width).toBe("100%");
			expect(active(list("Live TV")).style.height).toBe("3.4rem");
			fireEvent.keyDown(active(kinds()), { key: "ArrowDown" });
			expect(active(list("Movies")).style.width).toBe("7.0625rem");
			expect(active(list("Movies")).style.height).toBe("12.75rem");
			expect(list("Movies").style.height).toBe("32rem");
		});

		it("shows the kind the cursor reaches", () => {
			render(search({ memory: startingAt({ text: "news" }) }));
			fireEvent.keyDown(active(kinds()), { key: "ArrowDown" });
			expect(names(list("Movies"))).toEqual(["NNewsreel", "NNewsdesk"]);
			fireEvent.keyDown(active(kinds()), { key: "ArrowDown" });
			expect(names(list("Series"))).toEqual(["NNewsroom"]);
		});

		it("goes from a kind to its results with OK", () => {
			render(search({ memory: startingAt({ text: "news", kind: "Movies" }) }));
			expect(active(kinds())).not.toHaveAttribute(TV_START_ATTRIBUTE);
			fireEvent.keyDown(active(kinds()), { key: "Enter" });
			expect(moveFocus).toHaveBeenCalledExactlyOnceWith("right");
		});

		it("goes to the first result when the keyboard is done", () => {
			render(search({ memory: startingAt({ text: "news", kind: "Movies" }) }));
			act(() => field().focus());
			fireEvent.keyDown(field(), { key: "Enter" });
			expect(field()).toHaveFocus();
			fireEvent.keyDown(field(), { key: "Enter" });
			expect(active(list("Movies"))).toHaveFocus();
		});

		it("stays on the field when the keyboard is done and nothing was found", () => {
			render(search({ memory: startingAt({ text: "sport" }) }));
			act(() => field().focus());
			fireEvent.keyDown(field(), { key: "Enter" });
			fireEvent.keyDown(field(), { key: "Enter" });
			expect(field()).toHaveFocus();
		});

		it("opens the result under the cursor, and remembers the search", () => {
			const onOpen = vi.fn();
			render(search({ memory: startingAt({ text: "news", kind: "Movies" }), onOpen }));
			expect(readRecentSearches()).toEqual([]);
			fireEvent.keyDown(active(list("Movies")), { key: "ArrowRight" });
			fireEvent.keyDown(active(list("Movies")), { key: "Enter" });
			fireEvent.keyUp(active(list("Movies")), { key: "Enter" });
			expect(onOpen).toHaveBeenCalledExactlyOnceWith(NEWSDESK);
			expect(readRecentSearches()).toEqual(["news"]);
		});

		it("opens a movie's menu with the Menu key, and a channel has none", () => {
			const onMenu = vi.fn();
			render(search({ memory: startingAt({ text: "news" }), onMenu }));
			fireEvent.keyDown(active(list("Live TV")), { key: "ContextMenu" });
			expect(onMenu).not.toHaveBeenCalled();
			fireEvent.keyDown(active(kinds()), { key: "ArrowDown" });
			fireEvent.keyDown(active(list("Movies")), { key: "ContextMenu" });
			expect(onMenu.mock.lastCall?.[0]).toBe(NEWSREEL);
		});

		it("shows how far a result is watched", () => {
			markOf.mockImplementation((item: Channel) =>
				item === NEWSREEL ? { done: false, at: 0, share: 0.5, left: 2520 } : null
			);
			render(search({ memory: startingAt({ text: "news", kind: "Movies" }) }));
			expect(screen.getByText("42 min left")).toBeInTheDocument();
		});

		it("puts a typo right only when no kind has the text", () => {
			render(search());
			type("newsrel");
			expect(names(kinds())).toEqual(["Movies1"]);
			// "Newsroom" is close to "newsreel", but a movie has that name.
			type("newsreel");
			expect(names(kinds())).toEqual(["Movies1"]);
		});

		it("says nothing matched, with the text trimmed", () => {
			render(search({ memory: startingAt({ text: " sport " }) }));
			expect(screen.getByText('Nothing called "sport"')).toBeInTheDocument();
			expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
		});

		it("shows neither results nor a message for spaces alone", () => {
			render(search({ memory: startingAt({ text: "   " }) }));
			expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
			expect(screen.queryByText(/Nothing called/)).not.toBeInTheDocument();
		});

		it("finds channels while the movies and shows load, and says so when it found none yet", () => {
			const live: TvKind[] = [{ name: "Live TV", items: [NEWS] }];
			const found = { memory: startingAt({ text: "news" }), kinds: live, loadingRest: true };
			const view = render(search(found));
			expect(names(list("Live TV"))).toEqual(["NNews"]);
			view.unmount();

			const memory = startingAt({ text: "newsreel" });
			const waiting = render(search({ memory, kinds: live, loadingRest: true }));
			expect(screen.getByText("Loading movies and series")).toBeInTheDocument();
			expect(screen.queryByText(/^Nothing called/)).not.toBeInTheDocument();
			waiting.rerender(search({ memory }));
			expect(screen.queryByText("Loading movies and series")).not.toBeInTheDocument();
			expect(names(list("Movies"))).toEqual(["NNewsreel"]);
		});

		it("keeps a result's row when the ones above it drop out", () => {
			render(search({ memory: startingAt({ text: "news" }), kinds: [KINDS[1]] }));
			const row = screen.getByRole("option", { name: /Newsdesk/ });
			type("newsd");
			expect(screen.getByRole("option", { name: /Newsdesk/ })).toBe(row);
		});
	});

	it("keeps a kind's tab when the one before it drops out", () => {
		render(search({ memory: startingAt({ text: "news" }) }));
		const tab = within(kinds()).getByRole("option", { name: /Movies/ });
		type("newsr");
		expect(within(kinds()).getByRole("option", { name: /Movies/ })).toBe(tab);
	});

	describe("its place", () => {
		it("is remembered as the cursor moves", () => {
			const memory = startingAt({ text: "news" });
			render(search({ memory }));
			fireEvent.keyDown(active(kinds()), { key: "ArrowDown" });
			const place = { text: "news", kind: "Movies", item: 0, inResults: false };
			expect(memory.get("search")).toEqual(place);
			fireEvent.keyDown(active(list("Movies")), { key: "ArrowRight" });
			expect(memory.get("search")).toEqual({ ...place, item: 1, inResults: true });
		});

		it("comes back on the result it left from", () => {
			const memory = startingAt({ text: "news", kind: "Movies", item: 1, inResults: true });
			render(search({ memory }));
			expect(field()).toHaveValue("news");
			expect(field()).not.toHaveAttribute(TV_START_ATTRIBUTE);
			expect(active(kinds())).toHaveTextContent("Movies");
			expect(active(list("Movies"))).toHaveTextContent("Newsdesk");
			expect(active(list("Movies"))).toHaveAttribute(TV_START_ATTRIBUTE);
		});

		it("is the field again when what it left from is gone", () => {
			const memory = startingAt({ text: "sport", item: 1, inResults: true });
			render(search({ memory }));
			expect(field()).toHaveAttribute(TV_START_ATTRIBUTE);
		});

		it("goes back to the first result when the text changes, on the same kind", () => {
			const memory = startingAt({ text: "news", kind: "Movies", item: 1, inResults: true });
			render(search({ memory }));
			type("new");
			expect(memory.get("search")).toEqual({
				text: "new",
				kind: "Movies",
				item: 0,
				inResults: false,
			});
			expect(active(list("Movies"))).toHaveTextContent("Newsreel");
		});

		it("comes back to the kind the viewer picked once it has results again", () => {
			render(search({ memory: startingAt({ text: "news", kind: "Series" }) }));
			expect(active(kinds())).toHaveTextContent("Series");
			type("newsre");
			expect(active(kinds())).toHaveTextContent("Movies");
			type("newsro");
			expect(active(kinds())).toHaveTextContent("Series");
		});

		it("follows a new list of items", () => {
			const memory = startingAt({ text: "news" });
			const { rerender } = render(search({ memory }));
			rerender(search({ memory, kinds: [KINDS[0]] }));
			expect(names(kinds())).toEqual(["Live TV1"]);
		});
	});
});
