// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/** What the consent dialog says for each thing another device can ask. */

import { Heart, History, LayoutGrid, ListPlus, Lock, Pin, Play } from "lucide-react";
import type { Point } from "@/components/remote/device-parts";
import { formatCount } from "@/lib/format";
import { deviceWord, thisDevice } from "@/lib/remote-devices";
import type { RemoteAsked } from "@/lib/tauri";

export interface ConsentText {
	/** The title after the asking device's name, which the dialog shows apart
	 *  so it reads right in any language. */
	title: string;
	text: string;
	points: Point[];
	allow: string;
	deny: string;
	/** What Deny does beyond saying no. */
	note?: string;
}

const KIND = { xtream: "Xtream Codes", m3u: "M3U playlist" };

/** What a history request covers, with how many of each when it says. */
const historyPoints = (asked: Extract<RemoteAsked, { kind: "history" }>): Point[] => {
	const { what, counts } = asked;
	const counted = (n: number | undefined, noun: string, all: string) =>
		n === undefined ? all : formatCount(n, noun);
	const points: Point[] = [];
	if (what.history)
		points.push({
			icon: History,
			text: counted(counts?.history, "watched title", "Watch history"),
		});
	if (what.favorites)
		points.push({ icon: Heart, text: counted(counts?.favorites, "favorite", "Favorites") });
	if (what.pins)
		points.push({ icon: Pin, text: counted(counts?.pins, "pinned group", "Pinned groups") });
	return points;
};

/** The dialog's words for what a device of `deviceType` asks, or for control
 *  when there's nothing else it asks. */
export const consentText = (deviceType: string, asked: RemoteAsked | undefined): ConsentText => {
	const theirs = deviceWord(deviceType);
	const here = thisDevice();
	const sameCode = `only if your ${theirs} shows the same code.`;
	if (!asked)
		return {
			title: `wants to control ${here}`,
			text: `Allow it ${sameCode}`,
			points: [
				{ icon: Play, text: "Play, pause and choose what's on" },
				{ icon: LayoutGrid, text: "See the channels, movies and series here" },
				{ icon: Lock, text: `Your provider logins stay on ${here}`, quiet: true },
			],
			allow: "Allow",
			deny: "Deny",
			note: `Deny also blocks this ${theirs}. You can unblock it in Settings.`,
		};
	if (asked.kind === "providers") {
		const one = asked.providers.length === 1;
		return {
			title: one
				? "is sending you a provider"
				: `is sending you ${asked.providers.length} providers`,
			text: `Add ${one ? "it" : "them"} ${sameCode}`,
			points: [
				...asked.providers.map(({ name, kind }) => ({
					icon: ListPlus,
					text: `${name}, ${KIND[kind]}`,
				})),
				{
					icon: Lock,
					text: `${one ? "Its login comes" : "Their logins come"} along, so ${here} can play ${one ? "it" : "them"} by itself`,
					quiet: true,
				},
			],
			allow: one ? "Add it" : "Add them",
			deny: one ? "Don't add it" : "Don't add them",
		};
	}
	const sending = asked.direction === "send";
	return {
		title: sending ? `wants to copy its history to ${here}` : `wants a copy of your history`,
		text: `Allow it ${sameCode}`,
		points: [
			...historyPoints(asked),
			{
				icon: Lock,
				text: sending ? "Nothing here is deleted" : `Your provider logins stay on ${here}`,
				quiet: true,
			},
		],
		allow: "Allow",
		deny: "Don't allow",
	};
};
