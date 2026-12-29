// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { dropNextClick } from "@/lib/drop-click";
import { pointOf, type PopoverAnchor } from "@/lib/popover";
import { cn } from "@/lib/utils";

/** How long a finger stays down to open a menu, in milliseconds. */
export const PRESS_MS = 450;
/** How far it may move meanwhile, in pixels. */
const SLOP = 8;

/** For what a menu opens on, so a held finger doesn't also select its text or lift its picture. */
export const PRESSABLE = cn("select-none [-webkit-touch-callout:none]");

/**
 * Opens a menu on a right click, or on a finger held still, which an iPhone
 * has no event for. Spread what it returns on the element. Without `open`
 * the element keeps its own right click.
 */
export const usePressMenu = (open: ((at: PopoverAnchor) => void) | undefined) => {
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	// Stryker disable next-line ObjectLiteral: a press sets it before a move reads it.
	const from = useRef({ x: 0, y: 0 });
	/** The finger that opened it is still down, and its press isn't a click. */
	const held = useRef(false);
	const stop = () => clearTimeout(timer.current);
	useEffect(
		() => () => clearTimeout(timer.current),
		// Stryker disable next-line ArrayDeclaration: any constant list runs the cleanup only on unmount, as an empty one does.
		[]
	);
	if (!open) return {};
	const end = () => {
		stop();
		if (held.current) dropNextClick();
		held.current = false;
	};
	return {
		onContextMenu: (e: MouseEvent) => {
			e.preventDefault();
			stop();
			open(pointOf(e));
		},
		onPointerDown: (e: PointerEvent) => {
			stop();
			if (e.pointerType === "mouse" || !e.isPrimary) return;
			from.current = { x: e.clientX, y: e.clientY };
			const at = pointOf(e);
			timer.current = setTimeout(() => {
				held.current = true;
				open(at);
			}, PRESS_MS);
		},
		onPointerMove: (e: PointerEvent) => {
			const { x, y } = from.current;
			if (Math.hypot(e.clientX - x, e.clientY - y) > SLOP) stop();
		},
		onPointerUp: end,
		onPointerCancel: end,
	};
};
