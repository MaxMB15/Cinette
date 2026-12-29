// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/**
 * Drops the click the browser still sends after a press that did something
 * else, such as a drag or opening a menu. Call it as the press ends.
 */
export const dropNextClick = (): void => {
	const drop = (e: MouseEvent) => {
		e.stopPropagation();
		e.preventDefault();
	};
	window.addEventListener("click", drop, { capture: true, once: true });
	// The click comes in the same task as the pointerup, if at all.
	setTimeout(() => window.removeEventListener("click", drop, { capture: true }), 0);
};
