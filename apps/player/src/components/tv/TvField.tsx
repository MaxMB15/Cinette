// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import {
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	type ComponentProps,
	type ReactNode,
	type RefObject,
} from "react";
import { directionForKey } from "@/lib/spatial-nav";
import { TV_LIST_ATTRIBUTE, caretCanMove } from "@/lib/tv-focus";
import { cn } from "@/lib/utils";

declare global {
	interface Window {
		/** Set by MainActivity.kt on Android. */
		__cinetteKeyboard?: { show: () => void };
	}
}

/**
 * Opens the system's keyboard on a field, with its caret where it was. The
 * WebView only looks at inputMode as the field takes the focus. A Fire TV's
 * then still leaves the keyboard closed, so the app opens it.
 */
export const openSystemKeyboard = (field: HTMLInputElement): void => {
	field.blur();
	field.inputMode = "text";
	field.focus();
	window.__cinetteKeyboard?.show();
};

/** Window event the Android app fires when Back closes a Fire TV's keyboard. */
const KEYBOARD_CLOSED = "cinette-keyboard-closed";

/**
 * Changes a field's text at its caret, as typing in it does, and leaves the
 * caret after the change. `text` null deletes the character before the caret.
 */
export const typeAtCaret = (field: HTMLInputElement, text: string | null): void => {
	const from = field.selectionStart!;
	const to = field.selectionEnd!;
	if (text === null)
		field.setRangeText("", from === to ? Math.max(0, from - 1) : from, to, "end");
	else field.setRangeText(text, from, to, "end");
	field.dispatchEvent(new Event("input", { bubbles: true }));
};

export interface TvFieldProps extends Omit<
	ComponentProps<"input">,
	"ref" | "onSelect" | "onScroll" | "onKeyDown" | "onBlur"
> {
	value: string;
	ref?: RefObject<HTMLInputElement | null>;
	/** The system keyboard's own Done key. */
	onDone?: () => void;
	/** For the box around the field, which has its size, padding and font. */
	className?: string;
	/** Before the text, such as an icon. */
	lead?: ReactNode;
	/** After it. */
	trail?: ReactNode;
}

/**
 * A text field for the D-pad. Left and Right move the caret, which is drawn
 * here because the browser's own is too thin to see from a couch. It also
 * shows while the focus is on the keys beside the field, since they type at it.
 *
 * A WebView opens the system's keyboard as a field takes the focus, which
 * would cover the page each time the D-pad crossed this one. So that only
 * happens when OK is pressed on it. That keyboard also has the remote's
 * microphone, and its Done key closes it.
 */
export const TvField = ({ ref, value, onDone, className, lead, trail, ...props }: TvFieldProps) => {
	const own = useRef<HTMLInputElement>(null);
	const fieldRef = ref ?? own;
	const caretRef = useRef<HTMLSpanElement>(null);
	const [caret, setCaret] = useState(value.length);
	const [scrolled, setScrolled] = useState(0);

	// The caret starts at the end of what's there, where the next letter goes.
	useLayoutEffect(
		() => {
			const field = fieldRef.current!;
			field.setSelectionRange(field.value.length, field.value.length);
		},
		// Stryker disable next-line ArrayDeclaration: the ref stays the same for the field's life, so the effect runs once either way.
		[fieldRef]
	);

	// The next OK then opens the keyboard again, and isn't its Done key.
	useEffect(() => {
		const onClosed = () => {
			fieldRef.current!.inputMode = "none";
		};
		window.addEventListener(KEYBOARD_CLOSED, onClosed);
		return () => window.removeEventListener(KEYBOARD_CLOSED, onClosed);
	}, [fieldRef]);

	useLayoutEffect(() => {
		setCaret(fieldRef.current!.selectionEnd!);
	}, [fieldRef, value]);

	// The browser only keeps the caret in view while the field has the focus.
	useLayoutEffect(() => {
		const field = fieldRef.current!;
		const { offsetLeft, offsetWidth } = caretRef.current!;
		const least = offsetLeft + offsetWidth - field.clientWidth;
		field.scrollLeft = Math.min(offsetLeft, Math.max(field.scrollLeft, least));
		setScrolled(field.scrollLeft);
	}, [fieldRef, value, caret]);

	return (
		<div
			{...{ [TV_LIST_ATTRIBUTE]: "" }}
			className={cn("tv-field flex items-center", className)}
		>
			{lead}
			<div className="relative h-full min-w-0 flex-1">
				<input
					{...props}
					ref={fieldRef}
					value={value}
					inputMode="none"
					enterKeyHint="done"
					className="size-full bg-transparent placeholder:text-current placeholder:opacity-70"
					onSelect={(e) => setCaret(e.currentTarget.selectionEnd!)}
					onScroll={(e) => setScrolled(e.currentTarget.scrollLeft)}
					onKeyDown={(e) => {
						const field = e.currentTarget;
						if (e.key === "Enter") {
							// The rest of the press would go to whatever takes the focus
							// here, such as the first result, and open it.
							e.preventDefault();
							if (field.inputMode === "none") {
								openSystemKeyboard(field);
								return;
							}
							field.inputMode = "none";
							onDone?.();
							return;
						}
						const direction = directionForKey(e.key);
						if (!direction) return;
						// The system's keyboard takes the arrows while it's open. One
						// that comes here means Back closed it, so OK opens it again.
						field.inputMode = "none";
						// A held key stops at the end of the text and doesn't run on
						// into the rail.
						const sideways = direction === "left" || direction === "right";
						if (e.repeat && sideways && !caretCanMove(field, direction))
							e.preventDefault();
					}}
					onBlur={(e) => {
						e.currentTarget.inputMode = "none";
					}}
				/>
				<div
					aria-hidden
					className="pointer-events-none absolute inset-0 flex items-center overflow-clip"
				>
					<div
						className="relative flex items-center whitespace-pre"
						style={{ transform: `translateX(${-scrolled}px)` }}
					>
						<span className="invisible">{value.slice(0, caret)}</span>
						<span
							ref={caretRef}
							className="tv-caret -ml-[0.0625rem] h-[1.2em] w-[0.125rem] shrink-0"
						/>
					</div>
				</div>
			</div>
			{trail}
		</div>
	);
};
