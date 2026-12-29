// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/** Where a D-pad press moves focus. */
export type Direction = "up" | "down" | "left" | "right";

/** A box on screen, in CSS pixels, as `getBoundingClientRect` gives it. */
export interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

const DIRECTIONS = new Map<string, Direction>([
	["ArrowUp", "up"],
	["ArrowDown", "down"],
	["ArrowLeft", "left"],
	["ArrowRight", "right"],
]);

/** The direction an arrow key moves focus in, or null for any other key. */
export const directionForKey = (key: string): Direction | null => DIRECTIONS.get(key) ?? null;

/**
 * How far a box may reach back past the edge it's moving from and still
 * count as ahead. Neighbors in a list or grid often overlap by a border.
 */
const OVERLAP = 2;

/**
 * Sideways distance counts this many times as much as distance ahead, so a
 * press moves to what's in line with the focus before what's nearer at an
 * angle.
 */
const SIDEWAYS_WEIGHT = 3;

/** The gap between `[a1, a2]` and `[b1, b2]`, or 0 where they overlap. */
const gap = (a1: number, a2: number, b1: number, b2: number): number =>
	Math.max(0, b1 - a2, a1 - b2);

/**
 * How far `to` is from `from` in `direction`, or null when it isn't in that
 * direction. Smaller is nearer. Distance ahead is from the edge `from`
 * moves away from to the near edge of `to`. Sideways distance is 0 when the
 * two boxes overlap across the direction, so a box in the same row or
 * column always wins over one beside it.
 */
export const distanceIn = (from: Box, to: Box, direction: Direction): number | null => {
	let ahead: number;
	let sideways: number;
	switch (direction) {
		case "right":
			ahead = to.left - from.right;
			sideways = gap(from.top, from.bottom, to.top, to.bottom);
			break;
		case "left":
			ahead = from.left - to.right;
			sideways = gap(from.top, from.bottom, to.top, to.bottom);
			break;
		case "down":
			ahead = to.top - from.bottom;
			sideways = gap(from.left, from.right, to.left, to.right);
			break;
		case "up":
			ahead = from.top - to.bottom;
			sideways = gap(from.left, from.right, to.left, to.right);
			break;
	}
	if (ahead < -OVERLAP) return null;
	return Math.max(0, ahead) + SIDEWAYS_WEIGHT * sideways;
};

/**
 * The edge of `box` that focus enters it from when moving in `direction`,
 * as a box with no depth: its top edge for a move down, its bottom edge for
 * a move up, and so on. Moving from it reaches the first thing inside.
 */
export const entryEdge = (box: Box, direction: Direction): Box => {
	// A browser's DOMRect keeps these on its prototype, so spreading one copies nothing.
	const { left, top, right, bottom } = box;
	switch (direction) {
		case "down":
			return { left, top, right, bottom: top };
		case "up":
			return { left, top: bottom, right, bottom };
		case "right":
			return { left, top, right: left, bottom };
		case "left":
			return { left: right, top, right, bottom };
	}
};

/**
 * The part of `box` that shows past `over`, which lies on top of it, in
 * `direction`. It's all of `box` when it doesn't reach past `over`.
 */
export const partPast = (box: Box, over: Box, direction: Direction): Box => {
	const { left, top, right, bottom } = box;
	switch (direction) {
		case "down":
			if (bottom <= over.bottom) return box;
			return { left, top: Math.max(top, over.bottom), right, bottom };
		case "up":
			if (top >= over.top) return box;
			return { left, top, right, bottom: Math.min(bottom, over.top) };
		case "right":
			if (right <= over.right) return box;
			return { left: Math.max(left, over.right), top, right, bottom };
		case "left":
			if (left >= over.left) return box;
			return { left, top, right: Math.min(right, over.left), bottom };
	}
};

/**
 * The candidate nearest to `from` in `direction`, or null when none is in
 * that direction. Of two at the same distance, the first wins, so callers
 * pass candidates in document order.
 */
export const pickNext = <T>(
	from: Box,
	candidates: readonly { item: T; box: Box }[],
	direction: Direction
): T | null => {
	let best: T | null = null;
	let bestDistance = Infinity;
	for (const { item, box } of candidates) {
		const distance = distanceIn(from, box, direction);
		if (distance !== null && distance < bestDistance) {
			best = item;
			bestDistance = distance;
		}
	}
	return best;
};
