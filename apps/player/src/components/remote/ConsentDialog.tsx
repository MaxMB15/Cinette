// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Dialog } from "@/components/ui/dialog";
import { useConsentRequest, type ConsentRequest } from "@/hooks/useRemoteTarget";
import { getPlatform } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { deviceTypeName, formatCode, secondsLeft } from "@/lib/remote-devices";
import { consentBody, consentTitle } from "@/lib/remote-transfer";
import type { ConsentAnswer } from "@/lib/tauri";

/** How long Allow waits after a request shows, or the window gains focus,
 *  before it works, so a click or key meant for something else can't
 *  allow a request no one read. */
export const ARM_MS = 1000;

const BUTTON = cn(
	"px-4 py-2 text-sm rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
	"tv-cursor tv:h-[2.75rem] tv:rounded-[0.5rem] tv:px-[1.25rem] tv:py-0 tv:text-base tv:font-medium tv:focus-visible:ring-0"
);

/**
 * Asks whether another device may control this one, under "Only when
 * allowed", or, from a device already in control, whether it may copy
 * history or add providers, which always asks. It shows the device's name
 * and type and the code the other screen shows, so the user can tell their
 * own request from a neighbor's.
 * Deny on a request for control blocks that device until it's unblocked in
 * Settings. Closing it, Escape or a click outside refuses only this
 * request. It goes away by itself when the request runs out or is withdrawn.
 */
export const ConsentDialog = () => {
	const { request, answer } = useConsentRequest();
	// A new request gets a dialog, and a clock, of its own.
	return request ? (
		<ConsentPrompt
			key={request.request}
			request={request}
			answer={(given) => answer(request, given)}
		/>
	) : null;
};

const ConsentPrompt = ({
	request,
	answer,
}: {
	request: ConsentRequest;
	answer: (given: ConsentAnswer) => void;
}) => {
	const titleId = useId();
	const [now, setNow] = useState(() => performance.now());
	useEffect(
		() => {
			const timer = setInterval(() => setNow(performance.now()), 250);
			return () => clearInterval(timer);
		},
		// Stryker disable next-line ArrayDeclaration: any list that never changes runs the effect once, as this one does.
		[]
	);
	const left = secondsLeft(request.expiresAt, now);
	// A new request mounts a new prompt, so it waits again.
	const [armedAt, setArmedAt] = useState(() => performance.now() + ARM_MS);
	useEffect(
		() => {
			const rearm = () => setArmedAt(performance.now() + ARM_MS);
			window.addEventListener("focus", rearm);
			return () => window.removeEventListener("focus", rearm);
		},
		// Stryker disable next-line ArrayDeclaration: any list that never changes runs the effect once, as this one does.
		[]
	);
	const armed = now >= armedAt;
	const [before, after] = consentTitle(request.asked);
	// A pointer press that began before this prompt was on screen was
	// meant for what was there before.
	const pressedHere = useRef(false);
	// Whether the last press was a touch once Allow worked. iOS gives the page
	// its focus with the first touch, between the press and the click, so that
	// focus doesn't make the touch one for another window.
	// Stryker disable next-line BooleanLiteral: a click only counts after a press here, which sets it.
	const touchedInTime = useRef(false);
	const allowButton = useRef<HTMLButtonElement>(null);
	// On a TV the remote moves only between Deny and Allow, and starts on
	// Allow. A center press on the title did nothing and showed no cursor,
	// so the remote seemed unable to allow. Allow still waits ARM_MS, so a
	// press meant for the screen behind can't answer. This runs after the
	// dialog focused its first button.
	const tv = getPlatform() === "tv";
	useEffect(
		() => {
			if (tv) allowButton.current!.focus();
		},
		// Stryker disable next-line ArrayDeclaration: any list that never changes runs the effect once, as this one does.
		[tv]
	);
	const allow = (fromPointer: boolean) => {
		// Past its time, the button is disabled.
		if (fromPointer && !pressedHere.current) return;
		if (performance.now() < armedAt && !(fromPointer && touchedInTime.current)) return;
		answer("allow");
	};
	return createPortal(
		<Dialog
			onClose={() => answer("dismiss")}
			labelledBy={titleId}
			// Above the full screen player, which sits at z-9999.
			overlayClassName="z-10000"
			// A long list of providers scrolls inside it, so Deny and Allow stay
			// on screen, and a TV remote's focus scrolls them into view.
			className="bg-card border border-border rounded-lg p-5 w-[340px] max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto shadow-xl tv:w-[34rem] tv:rounded-[0.75rem] tv:border-0 tv:p-[2rem] tv:shadow-none"
		>
			{/* Focus starts here rather than on Deny, so a key pressed for the
			    player behind, like Space, doesn't answer the request. On a TV
			    it starts on Allow, which waits a moment before it works. */}
			<h2
				id={titleId}
				tabIndex={tv ? undefined : 0}
				className="text-base font-semibold mb-1 break-words focus-visible:outline-hidden tv:text-[1.5rem] tv:leading-[2rem]"
			>
				{before}
				<bdi className="font-bold">{request.name}</bdi>
				{after}
			</h2>
			<p className="text-xs text-muted-foreground mb-4 break-words tv:text-base">
				{consentBody(deviceTypeName(request.deviceType), request.asked)}
			</p>
			<p className="text-3xl font-mono font-semibold tracking-widest text-center mb-1 tv:text-[3rem] tv:leading-[3.5rem]">
				<span aria-hidden>{formatCode(request.code)}</span>
				<span className="sr-only">Code {request.code.split("").join(" ")}</span>
			</p>
			<p className="text-xs text-muted-foreground text-center mb-5 tv:text-[0.875rem]">
				{left > 0 ? `Expires in ${left} s` : "Expired"}
			</p>
			{/* Only the end is read out, not every second of the count. */}
			<p className="sr-only" aria-live="polite">
				{left > 0 ? "" : "The request expired."}
			</p>
			<div className="flex justify-end gap-2 tv:justify-start tv:gap-[0.75rem]">
				<button
					type="button"
					className={`${BUTTON} hover:bg-accent tv:bg-white/10`}
					onClick={() => answer("deny")}
				>
					Deny
				</button>
				<button
					ref={allowButton}
					type="button"
					disabled={left === 0}
					aria-disabled={armed ? undefined : "true"}
					className={cn(
						`${BUTTON} bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50`,
						!armed && "opacity-50 cursor-default hover:bg-primary"
					)}
					onPointerDown={(e) => {
						pressedHere.current = true;
						touchedInTime.current =
							e.pointerType === "touch" && performance.now() >= armedAt;
					}}
					// A click from a key has no pointer press; detail counts clicks.
					onClick={(e) => allow(e.detail > 0)}
				>
					Allow
				</button>
			</div>
		</Dialog>,
		document.body
	);
};
