// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/**
 * Where the arrow keys, Home and End move to from item `at` of a list of
 * `count`, or null for any other key. The arrows go around at the ends.
 */
export const listKeyTarget = (key: string, at: number, count: number): number | null => {
	switch (key) {
		case "ArrowDown":
			return (at + 1) % count;
		case "ArrowUp":
			return (at - 1 + count) % count;
		case "Home":
			return 0;
		case "End":
			return count - 1;
		default:
			return null;
	}
};
