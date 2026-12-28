// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it } from "vitest";
import { byPrefix, groupPrefix } from "./group-prefix";

describe("groupPrefix", () => {
	it.each([
		["US| News", "US"],
		["US | News", "US"],
		["US: News", "US"],
		["|US| News", "US"],
		["┃US┃ News", "US"],
		["US│News", "US"],
		["US - News", "US"],
		["24/7| Shows", "24/7"],
		["4K| UHD Movies", "4K"],
		["##### UK| Sports", "UK"],
		["Latin America: News", null],
		["Christmas", null],
		["Sci-Fi", null],
		["US|", null],
		["US| |", null],
		["##### AFRICA #####", null],
		["", null],
	])("reads %j as %j", (name, prefix) => {
		expect(groupPrefix(name)).toBe(prefix);
	});

	it("takes at most twelve characters", () => {
		expect(groupPrefix(`${"a".repeat(12)}| x`)).toBe("a".repeat(12));
		expect(groupPrefix(`${"a".repeat(13)}| x`)).toBeNull();
	});
});

describe("byPrefix", () => {
	const named = (...names: string[]) => names.map((name) => ({ name }));
	const summary = (...names: string[]) =>
		byPrefix(named(...names)).map(({ prefix, groups }) => [prefix, groups.map((g) => g.name)]);

	it("puts the prefix with the most groups first and the rest last", () => {
		expect(summary("Kids", "NL| A", "NL| B", "US| A", "us: B", "US| C", "DE| A")).toEqual([
			["US", ["US| A", "us: B", "US| C"]],
			["NL", ["NL| A", "NL| B"]],
			[null, ["Kids", "DE| A"]],
		]);
	});

	it("has no rest when every group shares a prefix", () => {
		expect(summary("US| A", "US| B")).toEqual([["US", ["US| A", "US| B"]]]);
	});

	it("is empty when no two groups share a prefix", () => {
		expect(summary("US| A", "UK| A", "Kids")).toEqual([]);
	});
});
