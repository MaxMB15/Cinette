// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	act,
	cleanup,
	fireEvent,
	render as renderPlain,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { writeGroupSort } from "@/lib/player-prefs";
import { getGroupChoices, getGroupOrder } from "@/lib/tauri";
import type { Channel } from "@/lib/types";
import { makeMovie } from "@/test/detail-fixtures";
import { makeGroup } from "@/test/group-fixtures";
import { wrapperFor } from "@/test/query";
import { TV_START_ATTRIBUTE } from "@/lib/tv-focus";
import type { WatchMark } from "@/lib/watched";
import { TvPosters } from "./TvPosters";
import { TV_FADED } from "./ui";
import { TvNavContext } from "./tv-nav";

vi.mock("@/hooks/useNow", () => ({ useNow: () => 1_800_000_000 }));
vi.mock("@/hooks/useWatchMarks", () => ({ useCardMarks: () => markOf }));
vi.mock("@/hooks/useChannels", () => ({
	useChannels: () => ({ providers: [{ id: "p1", name: "Main" }], initialized: true }),
	useProviderIds: () => ["p1"],
}));
vi.mock("@/lib/tauri", () => ({
	getGroupOrder: vi.fn(async () => []),
	getGroupChoices: vi.fn(async () => ({ groups: [], hidingNew: [] })),
	chooseGroups: vi.fn(),
}));

const markOf = vi.hoisted(() => vi.fn<(item: unknown) => unknown>(() => null));

const render = (ui: ReactElement) => renderPlain(ui, { wrapper: wrapperFor() });

const movie = (id: string, groupTitle: string, overrides: Partial<Channel> = {}): Channel =>
	makeMovie({ id, name: id, groupTitle, ...overrides });

const MIXED = [
	movie("a1", "Action"),
	movie("a2", "Action"),
	movie("a3", "Action"),
	movie("c1", "Comedy"),
];
const SINGLE = [movie("a1", "Action"), movie("a2", "Action")];

const posters = (
	memory: Map<string, unknown>,
	items: readonly Channel[],
	onOpen: (item: Channel) => void = () => {},
	onMenu?: (item: Channel) => void
) => (
	<TvNavContext.Provider value={{ section: "movie", openSection: () => {}, memory }}>
		<TvPosters
			title="Movies"
			contentType="movie"
			items={items}
			onOpen={onOpen}
			onMenu={onMenu}
		/>
	</TvNavContext.Provider>
);

const grid = () => screen.getByRole("listbox", { name: "Movies" });
const groups = () => screen.getByRole("listbox", { name: "Groups" });
const active = (list: HTMLElement) => within(list).getByRole("option", { selected: true });
const names = (list: HTMLElement) =>
	within(list)
		.getAllByRole("option")
		.map((row) => row.textContent);

describe("TvPosters", () => {
	beforeEach(() => localStorage.clear());
	afterEach(cleanup);

	it("shows the title as the screen's heading and uses it to name the grid", () => {
		render(posters(new Map(), SINGLE));
		expect(screen.getByRole("heading", { name: "Movies" })).toBeInTheDocument();
		expect(grid()).toBeInTheDocument();
	});

	it("skips the groups for a provider with only one, and gives the grid more columns", () => {
		render(posters(new Map(), SINGLE));
		expect(screen.queryByRole("listbox", { name: "Groups" })).not.toBeInTheDocument();
		// Eight columns, each 7.0625rem wide.
		const items = Array.from({ length: 9 }, (_, i) => movie(`m${i}`, "Action"));
		cleanup();
		render(posters(new Map(), items));
		expect(within(grid()).getByRole("option", { name: "M m7" }).style.left).toBe("49.4375rem");
		expect(within(grid()).getByRole("option", { name: "M m8" }).style.left).toBe("0rem");
		expect(within(grid()).getByRole("option", { name: "M m8" }).style.top).toBe("12.75rem");
		expect(within(grid()).getByRole("option", { name: "M m8" }).style.width).toBe("7.0625rem");
	});

	it("skips the groups with no items at all", () => {
		render(posters(new Map(), []));
		expect(screen.queryByRole("listbox", { name: "Groups" })).not.toBeInTheDocument();
		expect(screen.queryAllByRole("option")).toEqual([]);
	});

	it("shows six columns of posters beside the groups", () => {
		const items = Array.from({ length: 7 }, (_, i) => movie(`m${i}`, "Action"));
		items.push(movie("c1", "Comedy"));
		render(posters(new Map(), items));
		expect(names(groups())).toEqual(["All8", "Action7", "Comedy1"]);
		expect(within(grid()).getByRole("option", { name: "M m5" }).style.left).toBe("35.3125rem");
		expect(within(grid()).getByRole("option", { name: "M m6" }).style.left).toBe("0rem");
		expect(within(grid()).getByRole("option", { name: "M m6" }).style.height).toBe("12.75rem");
		expect(grid().style.height).toBe("32rem");
	});

	it("starts in the posters, and OK opens the one under the cursor", () => {
		const onOpen = vi.fn();
		render(posters(new Map(), MIXED, onOpen));
		expect(document.activeElement).toBe(active(grid()));
		expect(active(grid())).toHaveAttribute(TV_START_ATTRIBUTE);
		expect(active(groups())).not.toHaveAttribute(TV_START_ATTRIBUTE);

		fireEvent.keyDown(active(grid()), { key: "ArrowRight" });
		fireEvent.keyDown(active(grid()), { key: "Enter" });
		expect(onOpen).toHaveBeenCalledExactlyOnceWith(MIXED[1], 1);
	});

	it("shows what's in the group the cursor reaches, from its first poster", () => {
		render(posters(new Map(), MIXED));
		fireEvent.keyDown(active(grid()), { key: "ArrowRight" });
		expect(active(grid())).toHaveTextContent("a2");

		fireEvent.keyDown(active(groups()), { key: "ArrowDown" });
		expect(names(grid())).toEqual(["Aa1", "Aa2", "Aa3"]);
		expect(active(grid())).toHaveTextContent("a1");

		fireEvent.keyDown(active(groups()), { key: "ArrowDown" });
		expect(names(grid())).toEqual(["Cc1"]);
	});

	it("remembers its place for when the screen opens again", () => {
		const memory = new Map<string, unknown>();
		render(posters(memory, MIXED));
		fireEvent.keyDown(active(groups()), { key: "ArrowDown" });
		fireEvent.keyDown(active(grid()), { key: "ArrowRight" });
		expect(memory.get("movie")).toEqual({ group: "Action", item: 1, inGroups: false });

		cleanup();
		render(posters(memory, MIXED));
		expect(active(groups())).toHaveTextContent("Action");
		expect(active(grid())).toHaveTextContent("a2");
		expect(document.activeElement).toBe(active(grid()));
	});

	it("comes back to the groups if that's where the focus was", () => {
		const memory = new Map<string, unknown>();
		render(posters(memory, MIXED));
		fireEvent.keyDown(active(groups()), { key: "ArrowDown" });
		expect(memory.get("movie")).toEqual({ group: "Action", item: 0, inGroups: true });

		cleanup();
		render(posters(memory, MIXED));
		expect(document.activeElement).toBe(active(groups()));
		expect(active(groups())).toHaveAttribute(TV_START_ATTRIBUTE);
		expect(active(grid())).not.toHaveAttribute(TV_START_ATTRIBUTE);
	});

	it("sorts the groups from their menu, and stays on the same group", () => {
		render(posters(new Map(), MIXED));
		fireEvent.keyDown(active(groups()), { key: "ArrowDown" });
		expect(names(groups())).toEqual(["All4", "Action3", "Comedy1"]);

		fireEvent.keyDown(active(groups()), { key: "ContextMenu" });
		fireEvent.click(screen.getByRole("button", { name: "ProviderAs listed" }));
		expect(names(groups())).toEqual(["All4", "Comedy1", "Action3"]);
		expect(active(groups())).toHaveTextContent("Action");
		expect(names(grid())).toEqual(["Aa1", "Aa2", "Aa3"]);
		expect(getGroupOrder).toHaveBeenLastCalledWith("movie");
	});

	it("hides the group the cursor is on, and puts it back from its place", async () => {
		render(posters(new Map(), MIXED));
		fireEvent.keyDown(active(groups()), { key: "ArrowDown" });
		fireEvent.keyDown(active(groups()), { key: "ContextMenu" });
		expect(screen.getByRole("dialog", { name: "Action" })).toBeInTheDocument();
		// It goes on to the next group, with the cursor still on the groups.
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Hide this group" }))
		);
		expect(active(groups())).toHaveTextContent("Comedy1");
		expect(active(groups())).toHaveAttribute(TV_START_ATTRIBUTE);
		expect(names(groups())).toContain("ActionUndo");
	});

	it("keeps the groups for one with others hidden, which come back from there", async () => {
		vi.mocked(getGroupChoices).mockResolvedValue({
			groups: [makeGroup("Comedy", { contentType: "movie", hidden: true })],
			hidingNew: [],
		});
		const memory = new Map([["movie", { group: "Action", item: 0, inGroups: true }]]);
		render(posters(memory, SINGLE));
		await waitFor(() => expect(names(groups())).toEqual(["All2", "Action2"]));
		expect(active(groups())).toHaveTextContent("Action2");
		expect(within(grid()).getAllByRole("option")).toHaveLength(2);
	});

	it("starts in the posters when the groups it was in are gone", () => {
		const memory = new Map([["movie", { group: "Action", item: 0, inGroups: true }]]);
		render(posters(memory, SINGLE));
		expect(document.activeElement).toBe(active(grid()));
	});

	it("keeps its place as the sorting changes while everything shows", () => {
		render(posters(new Map(), MIXED));
		fireEvent.keyDown(active(grid()), { key: "ArrowRight" });
		act(() => writeGroupSort("size-reversed"));
		expect(active(groups())).toHaveTextContent("All");
		expect(active(grid())).toHaveTextContent("a2");
	});

	it("falls back to everything when the group it remembers has gone", () => {
		const memory = new Map<string, unknown>([
			["movie", { group: "Gone", item: 0, inGroups: false }],
		]);
		render(posters(memory, MIXED));
		expect(active(groups())).toHaveTextContent("All");
		expect(names(grid())).toEqual(["Aa1", "Aa2", "Aa3", "Cc1"]);
	});

	it("uses everything when a remembered group is gone and only one is left", () => {
		const memory = new Map<string, unknown>([
			["movie", { group: "Comedy", item: 0, inGroups: false }],
		]);
		render(posters(memory, SINGLE));
		expect(names(grid())).toEqual(["Aa1", "Aa2"]);
	});

	it("keeps a poster's cell when the movies change order", () => {
		const memory = new Map<string, unknown>();
		const { rerender } = render(posters(memory, SINGLE));
		const cell = screen.getByRole("option", { name: "A a2" });
		rerender(posters(memory, [...SINGLE].reverse()));
		expect(screen.getByRole("option", { name: "A a2" })).toBe(cell);
	});

	it("shows a poster where there is one, and otherwise the name's capital first letter", () => {
		const { container } = render(
			posters(new Map(), [
				movie("with", "A", { name: "with", logoUrl: "http://logo.example.test/p.png" }),
				movie("without", "A", { name: "without" }),
			])
		);
		expect(container.querySelector("img")).toHaveAttribute(
			"src",
			"http://logo.example.test/p.png"
		);
		expect(screen.getByRole("option", { name: "W without" })).toBeInTheDocument();
	});

	it("shows how far each is watched, and fades what's done except under the cursor", () => {
		const marks: Record<string, WatchMark> = {
			a1: { done: true, at: 1, share: 1, left: 0 },
			a2: { done: false, at: 1, share: 0.5, left: 2520 },
		};
		markOf.mockImplementation((item) => marks[(item as Channel).id] ?? null);
		render(posters(new Map(), MIXED));
		const cell = (name: string) => screen.getByText(name).closest("[role=option]")!;
		expect(within(cell("a1") as HTMLElement).getByLabelText("Watched")).toBeInTheDocument();
		expect(screen.getByText("a1")).toHaveClass(TV_FADED);
		expect(cell("a2")).toHaveTextContent("42 min left");
		expect(screen.getByText("a2")).not.toHaveClass(TV_FADED);
		expect(cell("a3")).toHaveTextContent(/^Aa3$/);
		markOf.mockImplementation(() => null);
	});

	it("opens a poster's menu on the Menu key", () => {
		const onMenu = vi.fn();
		render(posters(new Map(), MIXED, () => {}, onMenu));
		fireEvent.keyDown(active(grid()), { key: "ContextMenu" });
		expect(onMenu).toHaveBeenCalledExactlyOnceWith(MIXED[0], 0);
	});
});
