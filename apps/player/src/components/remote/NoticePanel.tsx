// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import {
	useEffect,
	useRef,
	useState,
	type CSSProperties,
	type KeyboardEvent,
	type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Info, type LucideIcon } from "lucide-react";
import { useChanged } from "@/hooks/useChanged";
import { useLatestRef } from "@/hooks/useLatestRef";
import { getPlatform } from "@/lib/platform";
import { TV_FLOATING_ATTRIBUTE } from "@/lib/tv-focus";
import { cn } from "@/lib/utils";

/** How long a notice without a button stays on a TV. */
export const NOTICE_LIFE = 30_000;
/** How long one stays on a phone, tablet or computer, where whoever uses it is right there, and a brief one anywhere. */
export const NOTICE_LIFE_NEAR = 8_000;
/** The most it stays on a TV after the next key press, which shows someone is there. */
export const NOTICE_LIFE_AFTER_KEY = 5_000;
/** How long a notice with a button stays once the focus leaves it. */
export const NOTICE_AWAY = 4_000;
/** How long OK does nothing after a notice with a button takes the focus. */
export const NOTICE_ENTER_GUARD = 500;
/** How long a notice takes to fade out, as `duration-300` draws it. */
export const NOTICE_FADE = 300;

/** A notice's buttons on a TV, with the same cursor as the rest of the screens. */
export const TV_NOTICE_BUTTON = cn(
	"tv-cursor tv:min-h-[2.25rem] tv:min-w-[2.25rem] tv:rounded-[0.375rem] tv:bg-transparent tv:text-base tv:text-foreground tv:[&_svg]:size-[1.25rem]"
);

/** A notice on a TV, in the stack at the top right. */
const TV_CARD =
	"relative flex items-center gap-[0.875rem] overflow-hidden rounded-[0.875rem] border border-white/8 bg-card px-[1rem] py-[0.875rem] text-[0.9375rem] font-semibold break-words shadow-[0_0.75rem_2rem_rgb(0_0_0/0.45)] transition-opacity duration-300";

/** A notice on a phone, tablet or computer. */
const NEAR_CARD =
	"pointer-events-auto flex max-w-full items-center gap-3 rounded-xl border border-border bg-card px-4 py-2 text-sm break-words shadow-2xl transition-opacity duration-300";

/** The ids of the column the notices stack in, on a TV and elsewhere. */
export const TV_STACK_ID = "tv-notices";
export const NEAR_STACK_ID = "notices";

/**
 * The column the notices stack in. Each one joins it at the end.
 *
 * On a TV it's at the top right and runs upward, so the newest is on top. It
 * starts below the corner, so the time and the devices controlling the TV
 * still show.
 *
 * Elsewhere it's at the top, since sheets open from the bottom with their
 * buttons there, and leave the top free. It runs down, so a new one doesn't
 * move the others. Around the notices, clicks go to the page.
 */
const noticeStack = (tv: boolean): HTMLElement => {
	const id = tv ? TV_STACK_ID : NEAR_STACK_ID;
	const found = document.getElementById(id);
	if (found) return found;
	const stack = document.createElement("div");
	stack.id = id;
	stack.toggleAttribute(TV_FLOATING_ATTRIBUTE, tv);
	stack.className = tv
		? "fixed top-[3.5rem] right-[2rem] z-10000 flex w-[23.75rem] flex-col-reverse gap-[0.625rem]"
		: "pointer-events-none fixed inset-x-4 top-[calc(0.5rem+env(safe-area-inset-top))] z-10000 flex flex-col items-center gap-2";
	document.body.append(stack);
	return stack;
};

/** How long a notice has left. Each new one counts `n` up, which starts its line again. */
interface Countdown {
	ms: number;
	n: number;
}

/** A state update that starts a countdown of `ms`. */
const countdownOf =
	(ms: number) =>
	// Stryker disable next-line ArithmeticOperator: counting down also gives each countdown a key of its own, so the line starts over either way.
	(last: Countdown): Countdown => ({ ms, n: last.n + 1 });

/**
 * A notice, in the stack at the top of the screen. On a TV it has `icon`
 * beside it.
 *
 * One without a button (`action` false) only tells something, so it goes by
 * itself, after 30 s on a TV and 8 s elsewhere, and never takes the focus. It
 * waits while a pointer or the focus is on it, and starts over after. On a TV
 * a line along its foot runs down, and it stays 5 s at most after the next key
 * press.
 *
 * One with a button stays until it's used or dismissed, but not on a TV. There
 * it takes the focus when it shows, or shows something new (`shown` changes),
 * since nothing else would bring the D-pad to it. The panel takes it, not a
 * button, so a center press meant for the player behind does nothing, and OK
 * does nothing at all for half a second. It goes 4 s after the focus leaves
 * it, unless the focus comes back. If it goes while it has the focus, the
 * focus goes back to where it was.
 *
 * One that's `brief` has a button that's nice to have, such as Undo. It goes
 * by itself on every device, 8 s after it shows, and leaves the focus where
 * it is. A TV's remote reaches it like any other control.
 *
 * Escape, which is the TV's Back, dismisses it, and stops there.
 */
export const NoticePanel = ({
	shown,
	onDismiss,
	action = false,
	brief = false,
	icon: Icon = Info,
	children,
}: {
	/** What it says. Something new starts it over. */
	shown: unknown;
	onDismiss: () => void;
	/** It has a button to press, or for a TV's remote to reach. */
	action?: boolean;
	/** Its button is only nice to have, so it goes by itself. */
	brief?: boolean;
	/** Beside it on a TV. */
	icon?: LucideIcon;
	children: ReactNode;
}) => {
	const tv = getPlatform() === "tv";
	const info = tv && !action;
	const away = tv && action && !brief;
	const stays = action && !tv && !brief;
	const life = !tv || brief ? NOTICE_LIFE_NEAR : action ? NOTICE_AWAY : NOTICE_LIFE;
	const panel = useRef<HTMLDivElement>(null);
	const dismiss = useLatestRef(onDismiss);
	// When the countdown runs out.
	const ends = useRef(0);
	// OK does nothing before this.
	const enterFrom = useRef(0);
	const [countdown, setCountdown] = useState<Countdown>({ ms: life, n: 0 });
	const [pointerOn, setPointerOn] = useState(false);
	const [focusOn, setFocusOn] = useState(false);
	const held = pointerOn || focusOn;
	const [fading, setFading] = useState(false);
	if (useChanged(shown)) {
		setCountdown(countdownOf(life));
		setFading(false);
	}

	useEffect(() => {
		if (stays || held) return;
		ends.current = Date.now() + countdown.ms;
		const fade = setTimeout(() => setFading(true), countdown.ms);
		const gone = setTimeout(() => dismiss.current(), countdown.ms + NOTICE_FADE);
		return () => {
			clearTimeout(fade);
			clearTimeout(gone);
		};
	}, [countdown, stays, held, dismiss]);

	// A key press says someone has seen it, so it needn't stay long.
	useEffect(() => {
		if (!info) return;
		const cut = () =>
			setCountdown(countdownOf(Math.min(ends.current - Date.now(), NOTICE_LIFE_AFTER_KEY)));
		window.addEventListener("keydown", cut, { capture: true, once: true });
		return () => window.removeEventListener("keydown", cut, { capture: true });
	}, [info, shown]);

	useEffect(() => {
		if (!away) return;
		const node = panel.current!;
		const before = document.activeElement;
		node.focus();
		enterFrom.current = Date.now() + NOTICE_ENTER_GUARD;
		return () => {
			const now = document.activeElement;
			// The focus moved on from it, and stays where it went.
			if (now !== document.body && !node.contains(now)) return;
			// The page's element may have gone meanwhile, and focusing one
			// that's off the page does nothing.
			// Stryker disable next-line ConditionalExpression: document.activeElement is always the body or a focused element here, which these are, so no test can make it anything else.
			if (before instanceof HTMLElement || before instanceof SVGElement) before.focus();
		};
	}, [away, shown]);

	const onKeyDown = (e: KeyboardEvent) => {
		// A press meant for what was there before it showed.
		if (e.key === "Enter" && Date.now() < enterFrom.current) e.preventDefault();
		if (e.key !== "Escape") return;
		e.preventDefault();
		e.stopPropagation();
		onDismiss();
	};
	const onPointerEnter = () => {
		setPointerOn(true);
		setFading(false);
	};
	const onFocus = () => {
		setFocusOn(true);
		setFading(false);
	};

	return createPortal(
		<div
			ref={panel}
			role="status"
			tabIndex={away ? 0 : undefined}
			onKeyDown={onKeyDown}
			onFocus={onFocus}
			onBlur={() => setFocusOn(false)}
			onPointerEnter={onPointerEnter}
			onPointerLeave={() => setPointerOn(false)}
			className={cn(tv ? TV_CARD : NEAR_CARD, fading && "opacity-0")}
		>
			{tv ? (
				<>
					<span className="flex size-[2.375rem] shrink-0 items-center justify-center rounded-[0.625rem] bg-primary/16 text-primary">
						<Icon aria-hidden className="size-[1.125rem]" />
					</span>
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-[0.5rem]">
						{children}
					</div>
					{info && !held && (
						<span
							key={countdown.n}
							aria-hidden
							data-testid="notice-life"
							className="notice-life absolute inset-x-0 bottom-0 h-[2px] bg-primary"
							style={
								{
									"--life": countdown.ms / NOTICE_LIFE,
									animationDuration: `${countdown.ms}ms`,
								} as CSSProperties
							}
						/>
					)}
				</>
			) : (
				children
			)}
		</div>,
		noticeStack(tv)
	);
};
