// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it } from "vitest";
import { pointOf, popoverPlace, underOf } from "./popover";

const SCREEN = { width: 1000, height: 600 };
const CARD = { width: 300, height: 200 };
const box = (left: number, top: number, width: number, height: number) => ({
	left,
	top,
	right: left + width,
	bottom: top + height,
});
const place = (anchor: ReturnType<typeof box>, card = CARD) =>
	popoverPlace({ box: anchor }, card, SCREEN, 10);

describe("popoverPlace", () => {
	it("goes on the right, level with the top", () => {
		expect(place(box(100, 150, 200, 40))).toEqual({ left: 310, top: 150 });
	});

	it("fits on the right to the last pixel", () => {
		expect(place(box(480, 150, 200, 40)).left).toBe(690);
		expect(place(box(481, 150, 200, 40)).left).toBe(171);
		// With no room on the left either.
		expect(place(box(100, 150, 580, 40))).toEqual({ left: 690, top: 150 });
		expect(place(box(100, 150, 581, 40)).top).toBe(200);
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

	describe("under a button", () => {
		const under = (anchor: ReturnType<typeof box>) =>
			popoverPlace({ box: anchor, under: true }, CARD, SCREEN, 10);

		it("starts where the button does", () => {
			expect(under(box(100, 50, 80, 20))).toEqual({ left: 100, top: 80 });
		});

		it("stays on the screen at either side", () => {
			expect(under(box(900, 50, 80, 20)).left).toBe(690);
			expect(under(box(-40, 50, 80, 20)).left).toBe(10);
		});

		it("goes over it when there's no room below", () => {
			expect(under(box(100, 500, 80, 20)).top).toBe(290);
		});
	});
});

describe("what a card opens on", () => {
	it("is a button to go under", () => {
		const button = document.createElement("button");
		button.getBoundingClientRect = () => DOMRect.fromRect({ x: 1, y: 2, width: 3, height: 4 });
		expect(underOf(button)).toMatchObject({ under: true, box: { left: 1, bottom: 6 } });
	});

	it("is the place of a press to go beside", () => {
		expect(pointOf({ clientX: 7, clientY: 9 })).toEqual({
			box: { left: 7, right: 7, top: 9, bottom: 9 },
		});
	});
});
