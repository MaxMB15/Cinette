// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it } from "vitest";
import { listKeyTarget } from "./list-keys";

describe("listKeyTarget", () => {
	it.each([
		["ArrowDown", 0, 1],
		["ArrowDown", 2, 0],
		["ArrowUp", 2, 1],
		["ArrowUp", 0, 2],
		["Home", 2, 0],
		["End", 0, 2],
	])("moves with %s from %d to %d in a list of three", (key, at, to) => {
		expect(listKeyTarget(key, at, 3)).toBe(to);
	});

	it("leaves the other keys alone", () => {
		expect(listKeyTarget("Enter", 1, 3)).toBeNull();
	});
});
