// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	act,
	cleanup,
	fireEvent,
	render,
	renderHook,
	screen,
	waitFor,
} from "@testing-library/react";
import { moveFocus } from "@/lib/tv-focus";
import { writeGroupSort } from "@/lib/player-prefs";
import { getGroupOrder } from "@/lib/tauri";
import type { Category, Channel } from "@/lib/types";
import { makeChannel } from "@/test/channel-fixtures";
import { wrapperFor } from "@/test/query";
import { TV_START_ATTRIBUTE } from "@/lib/tv-focus";
import { ALL_GROUPS, TvGroupList, groupIndex, useTvGroups } from "./TvGroups";
import { TV_FADED } from "./ui";

vi.mock("@/lib/tv-focus", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/tv-focus")>()),
	moveFocus: vi.fn(() => true),
}));

vi.mock("@/lib/tauri", () => ({ getGroupOrder: vi.fn() }));

const news1 = makeChannel({ id: "n1", groupTitle: "News" });
const news2 = makeChannel({ id: "n2", groupTitle: "News" });
const sport = makeChannel({ id: "s1", groupTitle: "Sport" });
const plain = makeChannel({ id: "p1", groupTitle: "" });

const groupsOf = (items: readonly Channel[], allLabel: string) =>
	renderHook(() => useTvGroups(items, allLabel, "live"), { wrapper: wrapperFor() });

describe("useTvGroups", () => {
	beforeEach(() => {
		localStorage.clear();
		vi.mocked(getGroupOrder).mockResolvedValue(["Sport", "News"]);
	});

	it("sorts the groups as the viewer picks, with everything still first", async () => {
		const { result } = groupsOf([sport, news1, news2], "All");
		const names = () => result.current.groups.map((g) => g.name);
		expect(names()).toEqual(["All", "News", "Sport"]);
		act(() => writeGroupSort("size-reversed"));
		expect(names()).toEqual(["All", "Sport", "News"]);
		act(() => writeGroupSort("name"));
		expect(names()).toEqual(["All", "News", "Sport"]);
		act(() => writeGroupSort("provider"));
		await waitFor(() => expect(names()).toEqual(["All", "Sport", "News"]));
		expect(getGroupOrder).toHaveBeenCalledWith("live");
		expect(result.current.sortPicks.find((pick) => pick.current)?.key).toBe("provider");
	});

	it("puts one group with everything first, then the groups, largest first", () => {
		const items = [sport, news1, news2];
		const { result } = groupsOf(items, "Everything");
		expect(result.current.groups.map((g) => [g.name, g.channelCount])).toEqual([
			["Everything", 3],
			["News", 2],
			["Sport", 1],
		]);
	});

	it("calls a group with no name No group, and lists only its own channels", () => {
		const items = [news1, plain, news2];
		const { result } = groupsOf(items, "All");
		const { groups, itemsOf } = result.current;
		expect(groups.map((g) => g.name)).toEqual(["All", "News", "No group"]);
		expect(itemsOf(groups[0])).toBe(items);
		expect(itemsOf(groups[2])).toEqual([plain]);
		expect(new Set(groups.map((g) => g.id)).size).toBe(3);
	});

	it("lists what's in each group, in the order they came", () => {
		const items = [news1, sport, news2];
		const { result } = groupsOf(items, "All");
		const { groups, itemsOf } = result.current;
		expect(itemsOf(groups[0])).toBe(items);
		expect(itemsOf(groups[1])).toEqual([news1, news2]);
		expect(itemsOf(groups[2])).toEqual([sport]);
	});

	it("gives a group that isn't there no items", () => {
		const items = [news1];
		const { result } = groupsOf(items, "All");
		expect(result.current.itemsOf({ id: "Gone", name: "Gone", channelCount: 1 })).toEqual([]);
	});

	it("gives the same answer until the items or the label change", async () => {
		const items = [news1];
		const { result, rerender } = renderHook(
			({ list, label }) => useTvGroups(list, label, "live"),
			{ initialProps: { list: items, label: "All" }, wrapper: wrapperFor() }
		);
		await waitFor(() => expect(getGroupOrder).toHaveBeenCalled());
		await act(async () => {});
		const first = result.current;
		rerender({ list: items, label: "All" });
		expect(result.current.groups).toBe(first.groups);
		expect(result.current.itemsOf).toBe(first.itemsOf);
		rerender({ list: items, label: "Every one" });
		expect(result.current.groups[0].name).toBe("Every one");
		rerender({ list: [news1, sport], label: "Every one" });
		expect(result.current.groups).toHaveLength(3);
	});
});

const GROUPS: readonly Category[] = [
	{ id: "", name: "All", channelCount: 12345 },
	{ id: "News", name: "News", channelCount: 2 },
];

describe("groupIndex", () => {
	it("finds a group by its id, and the one with everything when it's gone", () => {
		expect(groupIndex(GROUPS, "News")).toBe(1);
		expect(groupIndex(GROUPS, ALL_GROUPS)).toBe(0);
		expect(groupIndex(GROUPS, "Gone")).toBe(0);
	});
});

describe("TvGroupList", () => {
	afterEach(() => {
		cleanup();
		vi.mocked(moveFocus).mockClear();
	});

	it("shows each group's name and how many it holds, under its name", () => {
		render(<TvGroupList groups={GROUPS} active={0} onActiveChange={() => {}} start={false} />);
		expect(screen.getByRole("listbox", { name: "Groups" })).toBeInTheDocument();
		const [all, news] = screen.getAllByRole("option");
		expect(all).toHaveTextContent("All");
		expect(all).toHaveTextContent((12345).toLocaleString());
		expect(news).toHaveTextContent("News2");
	});

	it("marks the row at the given place active and reports moves", () => {
		const onActiveChange = vi.fn();
		render(
			<TvGroupList groups={GROUPS} active={1} onActiveChange={onActiveChange} start={false} />
		);
		const active = screen.getByRole("option", { selected: true });
		expect(active).toHaveTextContent("News");
		fireEvent.keyDown(active, { key: "ArrowUp" });
		expect(onActiveChange).toHaveBeenCalledExactlyOnceWith(0);
	});

	it("sends OK on to what's in the group, to its right", () => {
		render(<TvGroupList groups={GROUPS} active={0} onActiveChange={() => {}} start={false} />);
		fireEvent.keyDown(screen.getByRole("option", { selected: true }), { key: "Enter" });
		expect(moveFocus).toHaveBeenCalledExactlyOnceWith("right");
	});

	it("tells of the Menu key, and leaves it alone with nothing to open", () => {
		const onMenu = vi.fn();
		const list = { groups: GROUPS, active: 0, onActiveChange: () => {}, start: false };
		const { rerender } = render(<TvGroupList {...list} onMenu={onMenu} />);
		const press = (key: string) =>
			fireEvent.keyDown(screen.getByRole("option", { selected: true }), { key });
		expect(press("Info")).toBe(true);
		expect(onMenu).not.toHaveBeenCalled();
		expect(press("ContextMenu")).toBe(false);
		expect(onMenu).toHaveBeenCalledOnce();
		rerender(<TvGroupList {...list} />);
		expect(press("ContextMenu")).toBe(true);
	});

	it("keeps a group's row when the groups change order", () => {
		const { rerender } = render(
			<TvGroupList groups={GROUPS} active={0} onActiveChange={() => {}} start={false} />
		);
		const news = screen.getByRole("option", { name: "News2" });
		rerender(
			<TvGroupList
				groups={[...GROUPS].reverse()}
				active={0}
				onActiveChange={() => {}}
				start={false}
			/>
		);
		expect(screen.getByRole("option", { name: "News2" })).toBe(news);
	});

	describe("with a row for what was just hidden", () => {
		const hidden = {
			text: "2 US groups",
			at: 1,
			active: false,
			onActiveChange: vi.fn(),
			undo: vi.fn(),
		};
		const onActiveChange = vi.fn();
		const list = (active: number, on = false) => (
			<TvGroupList
				groups={GROUPS}
				active={active}
				onActiveChange={onActiveChange}
				start={false}
				hidden={{ ...hidden, active: on }}
			/>
		);
		const cursor = () => screen.getByRole("option", { selected: true });
		afterEach(() => vi.clearAllMocks());

		it("shows it in its place, faded, with the cursor on the group it was on", () => {
			const { rerender } = render(list(1));
			expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual([
				"All" + (12345).toLocaleString(),
				"2 US groupsUndo",
				"News2",
			]);
			expect(screen.getByText("2 US groups")).toHaveClass(TV_FADED);
			expect(cursor()).toHaveTextContent("News");
			rerender(list(0));
			expect(cursor()).toHaveTextContent("All");
		});

		it("takes it back with OK, and never opens what isn't there", () => {
			render(list(1, true));
			expect(cursor()).toHaveTextContent("2 US groups");
			fireEvent.keyDown(cursor(), { key: "Enter" });
			expect(hidden.undo).toHaveBeenCalledOnce();
			expect(moveFocus).not.toHaveBeenCalled();
		});

		it("tells when the cursor reaches it, and the group's place without it", () => {
			const { rerender } = render(list(1));
			fireEvent.keyDown(cursor(), { key: "ArrowUp" });
			expect(hidden.onActiveChange).toHaveBeenLastCalledWith(true);
			expect(onActiveChange).not.toHaveBeenCalled();
			rerender(list(1, true));
			fireEvent.keyDown(cursor(), { key: "ArrowUp" });
			expect(hidden.onActiveChange).toHaveBeenLastCalledWith(false);
			expect(onActiveChange).toHaveBeenLastCalledWith(0);
			fireEvent.keyDown(cursor(), { key: "ArrowDown" });
			expect(onActiveChange).toHaveBeenLastCalledWith(1);
			rerender(list(1));
			fireEvent.keyDown(cursor(), { key: "Enter" });
			expect(moveFocus).toHaveBeenCalledExactlyOnceWith("right");
		});
	});

	it("sizes its rows and its height for the screen", () => {
		render(<TvGroupList groups={GROUPS} active={0} onActiveChange={() => {}} start={false} />);
		expect(screen.getByRole("listbox").style.height).toBe("32rem");
		expect(screen.getByRole("option", { selected: true }).style.height).toBe("2.75rem");
	});

	it("takes the focus only when it's the start", () => {
		const { rerender } = render(
			<TvGroupList groups={GROUPS} active={0} onActiveChange={() => {}} start={false} />
		);
		expect(screen.getByRole("option", { selected: true })).not.toHaveAttribute(
			TV_START_ATTRIBUTE
		);
		rerender(<TvGroupList groups={GROUPS} active={0} onActiveChange={() => {}} start />);
		expect(screen.getByRole("option", { selected: true })).toHaveAttribute(TV_START_ATTRIBUTE);
	});
});
