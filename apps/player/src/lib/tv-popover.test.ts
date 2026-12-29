// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it } from "vitest";
import { popoverPlace } from "./tv-popover";

const SCREEN = { width: 1000, height: 600 };
const CARD = { width: 300, height: 200 };
const box = (left: number, top: number, width: number, height: number) => ({
	left,
	top,
	right: left + width,
	bottom: top + height,
});
const place = (anchor: ReturnType<typeof box>, card = CARD) =>
	popoverPlace(anchor, card, SCREEN, 10);

describe("popoverPlace", () => {
	it("goes on the right, level with the top", () => {
		expect(place(box(100, 150, 200, 40))).toEqual({ left: 310, top: 150 });
	});

	it("fits on the right to the last pixel", () => {
		expect(place(box(480, 150, 200, 40)).left).toBe(690);
		expect(place(box(481, 150, 200, 40)).left).toBe(171);
	});

	it("goes on the left when the right has no room", () => {
		expect(place(box(700, 150, 200, 40))).toEqual({ left: 390, top: 150 });
	});

	it("stays on the screen at the top and the foot", () => {
		expect(place(box(100, 500, 200, 40)).top).toBe(390);
		expect(place(box(100, 2, 200, 40)).top).toBe(10);
	});

	it("goes under the end of a row that's too wide, and over it near the foot", () => {
		expect(place(box(310, 150, 680, 40)).top).toBe(200);
		expect(place(box(310, 150, 680, 40)).left).toBe(690);
		expect(place(box(319, 150, 681, 40)).top).toBe(200);
		expect(place(box(310, 340, 680, 40)).top).toBe(390);
		expect(place(box(310, 341, 680, 40)).top).toBe(131);
	});

	it("shows the top of a card that fits neither under nor over", () => {
		expect(place(box(310, 300, 680, 40), { width: 300, height: 400 }).top).toBe(10);
	});

	it("takes the left as soon as it has room for the gap", () => {
		expect(place(box(320, 150, 680, 40))).toEqual({ left: 10, top: 150 });
		expect(place(box(319, 150, 680, 40)).top).toBe(200);
	});
});
