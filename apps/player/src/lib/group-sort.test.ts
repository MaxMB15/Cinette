// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it } from "vitest";
import { groupPlaces, groupSortLabel, groupSortPicks, sortGroups } from "./group-sort";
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
		expect(sorted("largest")).toEqual([
			"##### AFRICA #####",
			"Écran",
			"news",
			"Sports 10",
			"Sports 2",
		]);
	});

	it("puts the smallest first, and ties by name too", () => {
		expect(sorted("smallest")).toEqual([
			"Sports 2",
			"Écran",
			"news",
			"Sports 10",
			"##### AFRICA #####",
		]);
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
	it("lists the ways to sort by name", () => {
		expect(groupSortPicks(true)).toEqual([
			{ key: "largest", label: "Largest first" },
			{ key: "smallest", label: "Smallest first" },
			{ key: "name", label: "A to Z" },
			{ key: "provider", label: "Provider order" },
		]);
		expect(groupSortLabel("provider")).toBe("Provider order");
	});

	it("says what the provider's order shows until it's known", () => {
		expect(groupSortPicks(false).map((pick) => pick.detail)).toEqual([
			undefined,
			undefined,
			undefined,
			"A to Z until the playlist refreshes",
		]);
	});
});
