// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { beforeEach, describe, expect, it } from "vitest";
import { addRecentSearch, clearRecentSearches, readRecentSearches } from "./recent-searches";

const KEY = "mvp_recent_searches";

describe("recent searches", () => {
	beforeEach(() => localStorage.clear());

	it("starts with none", () => {
		expect(readRecentSearches()).toEqual([]);
	});

	it("puts the newest first, without the spaces around it", () => {
		addRecentSearch("harbor");
		addRecentSearch("  news ");
		expect(readRecentSearches()).toEqual(["news", "harbor"]);
	});

	it("moves a search made again to the front, as it was typed last", () => {
		addRecentSearch("harbor");
		addRecentSearch("news");
		addRecentSearch("Harbor");
		expect(readRecentSearches()).toEqual(["Harbor", "news"]);
	});

	it("keeps the last six", () => {
		for (const n of [1, 2, 3, 4, 5, 6, 7]) addRecentSearch(`search ${n}`);
		expect(readRecentSearches()).toEqual([7, 6, 5, 4, 3, 2].map((n) => `search ${n}`));
	});

	it("leaves out an empty search", () => {
		addRecentSearch("   ");
		expect(localStorage.getItem(KEY)).toBeNull();
	});

	it.each(["not json", "{}", "null"])("reads %s as none", (saved) => {
		localStorage.setItem(KEY, saved);
		expect(readRecentSearches()).toEqual([]);
	});

	it("skips what isn't text", () => {
		localStorage.setItem(KEY, '["news", 4, null]');
		expect(readRecentSearches()).toEqual(["news"]);
	});

	it("forgets them all", () => {
		addRecentSearch("news");
		clearRecentSearches();
		expect(readRecentSearches()).toEqual([]);
	});
});
