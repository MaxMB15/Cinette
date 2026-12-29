// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useRef, useState } from "react";
import { consentText } from "@/components/remote/consent";
import {
	CodeTiles,
	DeviceLink,
	PANEL,
	Points,
	TimeLeft,
	useClock,
} from "@/components/remote/device-parts";
import { DialogButton, DialogCard } from "@/components/ui/dialog-card";
import { useConsentRequest, type ConsentRequest } from "@/hooks/useRemoteTarget";
import { getPlatform } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { secondsLeft, thisDeviceType } from "@/lib/remote-devices";
import type { ConsentAnswer } from "@/lib/tauri";

/** How long Allow waits after a request shows, or the window gains focus,
 *  before it works, so a click or key meant for something else can't
 *  allow a request no one read. */
export const ARM_MS = 1000;

/**
 * Asks whether another device may control this one, under "Only when
 * allowed", or, from a device already in control, whether it may copy
 * history or add providers and API keys, which always asks. It shows the
 * device's name and type and the code the other screen shows, so the user
 * can tell their own request from a neighbor's.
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
	const now = useClock();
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
	const {
		title,
		text,
		points,
		allow: allowLabel,
		deny,
		note,
	} = consentText(request.deviceType, request.asked);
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
	return (
		<DialogCard
			onClose={() => answer("dismiss")}
			className="tv:w-[50rem]"
			top={<DeviceLink from={request.deviceType} to={thisDeviceType()} />}
			// Focus starts on the title rather than on Deny, so a key pressed for
			// the player behind, like Space, doesn't answer the request. On a TV
			// it starts on Allow, which waits a moment before it works.
			focusTitle={!tv}
			title={
				<>
					<bdi>{request.name}</bdi> {title}
				</>
			}
			text={text}
			aside={
				<div className={cn(PANEL, "space-y-4 p-4 sm:p-5 tv:p-[1.25rem]")}>
					<CodeTiles code={request.code} />
					<TimeLeft expiresAt={request.expiresAt} />
				</div>
			}
			note={note}
			buttons={
				<>
					<DialogButton
						className="max-sm:bg-transparent max-sm:text-foreground/65"
						onClick={() => answer("deny")}
					>
						{deny}
					</DialogButton>
					<DialogButton
						ref={allowButton}
						kind="main"
						disabled={left === 0}
						aria-disabled={armed ? undefined : "true"}
						className={armed ? undefined : "cursor-default opacity-50 hover:bg-primary"}
						onPointerDown={(e) => {
							pressedHere.current = true;
							touchedInTime.current =
								e.pointerType === "touch" && performance.now() >= armedAt;
						}}
						// A click from a key has no pointer press; detail counts clicks.
						onClick={(e) => allow(e.detail > 0)}
					>
						{allowLabel}
					</DialogButton>
				</>
			}
		>
			{/* Only the end is read out, not every second of the count. */}
			<p className="sr-only" aria-live="polite">
				{left > 0 ? "" : "The request expired."}
			</p>
			<Points points={points} />
		</DialogCard>
	);
};
