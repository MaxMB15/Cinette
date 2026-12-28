// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { readStorage, removeStorage, writeStorage } from "./storage";

const KEY = "mvp_recent_searches";
/** As many as fit on one line of a TV. */
const MAX = 6;

/** What was searched for and opened, the newest first. */
export const readRecentSearches = (): string[] => {
	try {
		// Stryker disable next-line StringLiteral: text that isn't JSON reads as none too.
		const saved: unknown = JSON.parse(readStorage(KEY) ?? "[]");
		return Array.isArray(saved) ? saved.filter((s) => typeof s === "string") : [];
	} catch {
		return [];
	}
};

/** Puts a search first, once however its capitals and spaces were typed. */
export const addRecentSearch = (text: string): void => {
	const search = text.trim();
	if (!search) return;
	const same = search.toLowerCase();
	const others = readRecentSearches().filter((s) => s.toLowerCase() !== same);
	writeStorage(KEY, JSON.stringify([search, ...others].slice(0, MAX)));
};

export const clearRecentSearches = (): void => removeStorage(KEY);
