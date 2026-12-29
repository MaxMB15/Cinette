// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { Box } from "./spatial-nav";

interface Size {
	width: number;
	height: number;
}

/**
 * Where a card goes on the screen so it's next to `anchor` and all of it
 * shows: on its right, or else on its left, with their tops level. Beside a
 * row too wide for both, it goes under the row's right end, or else over it.
 * It keeps `gap` from the anchor and the screen's edges.
 */
export const popoverPlace = (
	anchor: Box,
	card: Size,
	screen: Size,
	gap: number
): { left: number; top: number } => {
	const lowest = screen.height - card.height - gap;
	const right = anchor.right + gap;
	const left = anchor.left - gap - card.width;
	if (right + card.width + gap <= screen.width || left >= gap) {
		const fits = right + card.width + gap <= screen.width;
		return { left: fits ? right : left, top: Math.max(gap, Math.min(anchor.top, lowest)) };
	}
	const under = anchor.bottom + gap;
	const over = Math.max(gap, anchor.top - gap - card.height);
	return { left: anchor.right - card.width, top: under <= lowest ? under : over };
};
