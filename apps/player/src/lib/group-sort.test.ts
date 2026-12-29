// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it } from "vitest";
import { groupPlaces, groupSortPicks, sortGroups } from "./group-sort";
import type { GroupSort } from "./player-prefs";

const group = (name: string, channelCount: number) => ({ id: name, name, channelCount });

const GROUPS = [
	group("Sports 10", 5),
	group("##### AFRICA #####", 9),
	group("news", 5),
	group("Sports 2", 1),
	group("Écran", 5),
];

const sorted = (sort: GroupSort, names: string[] = [], groups = GROUPS) =>
	sortGroups(groups, sort, groupPlaces(names)).map((g) => g.name);

describe("sortGroups", () => {
	it("puts the largest first, and ties by name", () => {
		expect(sorted("size")).toEqual([
			"##### AFRICA #####",
			"Écran",
			"news",
			"Sports 10",
			"Sports 2",
		]);
	});

	it("puts the smallest first, and ties by name too", () => {
		expect(sorted("size-reversed")).toEqual([
			"Sports 2",
			"Écran",
			"news",
			"Sports 10",
			"##### AFRICA #####",
		]);
	});

	it("leaves groups called the same as they came", () => {
		const names = ["##News", "#News", "News"];
		const same = names.map((name) => group(name, 1));
		expect(sorted("size", [], same)).toEqual(names);
		expect(sorted("name-reversed", [], same)).toEqual(names);
	});

	it("sorts by name without leading signs, capitals or accents, and numbers by value", () => {
		expect(sorted("name")).toEqual([
			"##### AFRICA #####",
			"Écran",
			"news",
			"Sports 2",
			"Sports 10",
		]);
	});

	it("turns the names around", () => {
		expect(sorted("name-reversed")).toEqual([...sorted("name")].reverse());
	});

	it("leaves out every sign at the start and none after it", () => {
		const names = ["##Z", "#A", "AB", "A Z"].map((name) => group(name, 1));
		expect(sorted("name", [], names)).toEqual(["#A", "A Z", "AB", "##Z"]);
	});

	it("doesn't look at the provider's order unless it's asked to", () => {
		expect(sorted("name", ["news"])[0]).toBe("##### AFRICA #####");
	});

	it("still sorts a name that's only signs", () => {
		expect(sorted("name", [], [group("***", 1), group("---", 1), group("A", 1)])).toEqual([
			"---",
			"***",
			"A",
		]);
	});

	it("follows the provider, and puts the groups it doesn't name last, by name", () => {
		expect(sorted("provider", ["news", "Gone", "Sports 10"])).toEqual([
			"news",
			"Sports 10",
			"##### AFRICA #####",
			"Écran",
			"Sports 2",
		]);
	});

	it("turns the provider's order around, with the groups it doesn't name first", () => {
		expect(sorted("provider-reversed", ["news", "Gone", "Sports 10"])).toEqual([
			"##### AFRICA #####",
			"Écran",
			"Sports 2",
			"Sports 10",
			"news",
		]);
	});

	it("goes by name when no order is known", () => {
		expect(sorted("provider")).toEqual(sorted("name"));
	});

	it("goes by the group's own name, whatever the screen calls it", () => {
		const unnamed = { ...group("No group", 3), id: "" };
		expect(sorted("provider", ["", "news"], [group("news", 1), unnamed])).toEqual([
			"No group",
			"news",
		]);
	});

	it("leaves the list it was given as it is", () => {
		const before = [...GROUPS];
		sorted("name");
		expect(GROUPS).toEqual(before);
	});
});

describe("groupPlaces", () => {
	it("keeps the first place of a name two providers share", () => {
		expect([...groupPlaces(["News", "Sports", "News", "Kids"])]).toEqual([
			["News", 0],
			["Sports", 1],
			["Kids", 2],
		]);
	});
});

describe("groupSortPicks", () => {
	const lines = (...args: Parameters<typeof groupSortPicks>) =>
		groupSortPicks(...args).map(
			({ label, order, current, next }) =>
				`${label}, ${order}${current ? ", now" : ""} > ${next}`
		);

	it("starts each one the usual way, and turns the current one around", () => {
		expect(lines("size", true)).toEqual([
			"Size, Largest first, now > size-reversed",
			"Name, A to Z > name",
			"Provider, As listed > provider",
		]);
		expect(lines("size-reversed", true)[0]).toBe("Size, Smallest first, now > size");
		expect(lines("name-reversed", true)).toEqual([
			"Size, Largest first > size",
			"Name, Z to A, now > name",
			"Provider, As listed > provider",
		]);
		expect(lines("provider-reversed", true)[2]).toBe("Provider, Reversed, now > provider");
	});

	it("tells them apart by key, and says which way the current one is", () => {
		expect(
			groupSortPicks("name-reversed", true).map((pick) => [pick.key, pick.reversed])
		).toEqual([
			["size", false],
			["name", true],
			["provider", false],
		]);
	});

	it("leaves the provider's order out until it's known, unless it's the current one", () => {
		expect(groupSortPicks("size", false).map((pick) => pick.key)).toEqual(["size", "name"]);
		expect(groupSortPicks("provider", false)).toHaveLength(3);
		expect(groupSortPicks("provider-reversed", false)).toHaveLength(3);
	});
});
