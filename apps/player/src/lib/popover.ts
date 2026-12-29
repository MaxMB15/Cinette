// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { Box } from "./spatial-nav";

interface Size {
	width: number;
	height: number;
}

/** What a card opens on, and whether it goes under that or beside it. */
export interface PopoverAnchor {
	box: Box;
	under?: boolean;
}

/** A button, to open a card under. */
export const underOf = (button: Element): PopoverAnchor => ({
	box: button.getBoundingClientRect(),
	under: true,
});

/** Where a pointer is, to open a card beside. */
export const pointOf = ({
	clientX,
	clientY,
}: {
	clientX: number;
	clientY: number;
}): PopoverAnchor => ({
	box: { left: clientX, right: clientX, top: clientY, bottom: clientY },
});

/**
 * Where a card goes on the screen so all of it shows. Beside its anchor it's
 * on the right, or else on the left, with their tops level. Under it, or
 * beside a row too wide for that, it's below, or else above. It keeps `gap`
 * from the anchor and the screen's edges.
 */
export const popoverPlace = (
	{ box, under = false }: PopoverAnchor,
	card: Size,
	screen: Size,
	gap: number
): { left: number; top: number } => {
	const lowest = screen.height - card.height - gap;
	const furthest = screen.width - card.width - gap;
	const right = box.right + gap;
	const left = box.left - gap - card.width;
	if (!under && (right <= furthest || left >= gap)) {
		return {
			left: right <= furthest ? right : left,
			top: Math.max(gap, Math.min(box.top, lowest)),
		};
	}
	const below = box.bottom + gap;
	return {
		left: under ? Math.max(gap, Math.min(box.left, furthest)) : box.right - card.width,
		top: below <= lowest ? below : Math.max(gap, box.top - gap - card.height),
	};
};
