// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/**
 * Copying history and sending providers and API keys between Cinette devices:
 * what the dialogs say, and how a send moves along on the device that asked.
 */

import { getPlatform, isMobilePlatform } from "@/lib/platform";
import { isTv } from "@/lib/remote-devices";
import type { Platform, Provider } from "@/lib/types";
import type {
	KeyResult,
	KeyService,
	ProviderResult,
	RemoteAsked,
	RemoteProvidersAdded,
	TransferCounts,
	TransferReport,
	TransferTally,
	TransferWhat,
	RemoteErrorCode,
	RemoteTransferNotice,
	SendResults,
} from "@/lib/tauri";

/** What opens the send dialog, and its title. */
export const SEND_LABEL = "Send providers and API keys";

const KEY_NAMES: Record<KeyService, string> = {
	omdb: "OMDb",
	openSubtitles: "OpenSubtitles",
	gemini: "Gemini",
};

/** A service's API key, as in "OMDb API key". */
export const keyName = (service: KeyService): string => `${KEY_NAMES[service]} API key`;

/** The consent dialog's title, as the words before and after the asking
 *  device's name, which the dialog shows apart so it reads right in any
 *  script. */
export const consentTitle = (asked: RemoteAsked | undefined): [string, string] => {
	if (!asked) return ["Allow “", "” to control this device?"];
	if (asked.kind === "providers") {
		return [`Add ${howMany(asked.providers.length, asked.keys?.length ?? 0)} from “`, "”?"];
	}
	return asked.direction === "send"
		? ["Add history from “", "” to this device?"]
		: ["Let “", "” copy this device's history?"];
};

/** "a, b and c". */
export const listOf = (items: string[]): string => {
	if (items.length <= 1) return items[0] ?? "";
	return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
};

/** "2 providers and an API key", without the kind there's none of. */
const howMany = (providers: number, keys: number): string => {
	const kinds: string[] = [];
	if (providers) kinds.push(providers === 1 ? "a provider" : `${providers} providers`);
	if (keys) kinds.push(keys === 1 ? "an API key" : `${keys} API keys`);
	return listOf(kinds);
};

/** What a history request covers, as words. */
const parts = (asked: Extract<RemoteAsked, { kind: "history" }>): string => {
	const counted = (label: string, n: number | undefined) =>
		n === undefined ? label : `${label} (${n})`;
	const c = asked.counts;
	const list: string[] = [];
	if (asked.what.history) list.push(counted("watch history", c?.history));
	if (asked.what.favorites) list.push(counted("favorites", c?.favorites));
	if (asked.what.pins) list.push(counted("pinned groups", c?.pins));
	return listOf(list);
};

/** What a request for providers and API keys saves here. It names the
 *  services, never a key, and says which keys of this device's own go. */
const savesText = ({ providers, keys = [] }: Extract<RemoteAsked, { kind: "providers" }>) => {
	const services = (of: typeof keys) => listOf(of.map((k) => KEY_NAMES[k.service]));
	const sentences: string[] = [];
	if (providers.length) {
		const names = listOf(providers.map((p) => `“${p.name}”`));
		const logins = providers.length === 1 ? "its login" : "their logins";
		sentences.push(`${names}, with ${logins}, will be saved on this device as its own.`);
	}
	if (keys.length) {
		const key = keys.length === 1 ? "key" : "keys";
		const too = providers.length ? " too" : "";
		sentences.push(`The API ${key} for ${services(keys)} will be saved on this device${too}.`);
	}
	const replaced = keys.filter((k) => k.replaces);
	if (replaced.length) {
		const key = replaced.length === 1 ? "key" : "keys";
		sentences.push(`The ${services(replaced)} ${key} saved here now will be replaced.`);
	}
	return sentences.join(" ");
};

/** The consent dialog's explanation, under the title. */
export const consentBody = (deviceType: string, asked: RemoteAsked | undefined): string => {
	if (!asked) {
		return `${deviceType} on your network. It will be able to play, pause and choose what plays here, and see what this device can play. Only allow it if the code matches the one on that device. Deny blocks it until you unblock it in Settings.`;
	}
	if (asked.kind === "providers") {
		return `${savesText(asked)} Only allow it if the code matches the one on that device.`;
	}
	return asked.direction === "send"
		? `Its ${parts(asked)} will be added to this device's own. Nothing here is deleted. Only allow it if the code matches the one on that device.`
		: `It will get a copy of this device's ${parts(asked)}. Provider logins aren't part of it. Only allow it if the code matches the one on that device.`;
};

/**
 * What a transfer sheet adds on a phone, tablet or TV while it waits or
 * moves data: the system may stop an app that's left, and a transfer that
 * stops writes nothing. iOS gives a transfer about 30 seconds after the app
 * is left. Computers keep it running.
 */
export const stayOpenNote = (platform: Platform = getPlatform()): string | null =>
	isMobilePlatform(platform)
		? "Keep Cinette open until it's done. If it stops, nothing is changed on either device."
		: null;

/** Why another device didn't take a transfer, as a sentence. */
export const refusalText = (name: string, code: RemoteErrorCode): string => {
	switch (code) {
		case "denied":
			return `${name} said no.`;
		case "expired":
			return `No one answered on ${name} in time.`;
		case "busy":
			return `${name} is busy with another request. Try again in a moment.`;
		case "rate_limited":
			return `${name} is pausing new requests. Try again in a minute.`;
		case "cancelled":
			return "It was cancelled.";
		case "unsupported":
			return `${name} can't take this. It may need a newer Cinette.`;
		case "too_large":
			return `That's more than one transfer can carry. Nothing was changed on ${name}.`;
		default:
			return `It didn't work. Nothing was changed on ${name}.`;
	}
};

/** One sent provider's line in the result. */
export const providerResultText = (result: ProviderResult, device: string): string => {
	switch (result.outcome) {
		case "added":
			return result.savedAs ? `Added as “${result.savedAs}”` : "Added";
		case "exists":
			return `Already on ${device}`;
		case "failed":
			return result.error ?? `Couldn't add it on ${device}`;
		default:
			return "Unknown";
	}
};

/** One sent API key's line in the result. */
export const keyResultText = (result: KeyResult, device: string): string => {
	switch (result.outcome) {
		case "added":
			return "Added";
		case "replaced":
			return "Replaced the old key";
		case "same":
			return "Already the same";
		case "failed":
			return `Couldn't save it on ${device}`;
		default:
			return "Unknown";
	}
};

/** A line of the result for each provider and API key sent. */
export const resultLines = (results: SendResults, device: string) => [
	...results.providers.map((r) => ({
		name: r.name,
		text: providerResultText(r, device),
		failed: r.outcome === "failed",
	})),
	...results.keys.map((r) => ({
		name: keyName(r.service),
		text: keyResultText(r, device),
		failed: r.outcome === "failed",
	})),
];

/** The services whose keys a device of type `deviceType` has a use for, out
 *  of `saved`. Cinette on a TV has no AI features, and no field that shows or
 *  removes a Gemini key. */
export const keysFor = (deviceType: string, saved: KeyService[]): KeyService[] =>
	isTv(deviceType) ? saved.filter((service) => service !== "gemini") : saved;

/** Where sending providers and API keys stands on the device that asked. */
export type SendState =
	| { step: "choosing" }
	| { step: "asking" }
	| { step: "waiting"; expiresAt: number }
	| { step: "saving" }
	| { step: "done"; results: SendResults }
	| { step: "failed"; message: string };

/** The send after a `remote://transfer` notice for its link. `now` is
 *  `performance.now()`. */
export const nextSendState = (
	state: SendState,
	notice: RemoteTransferNotice,
	device: string,
	now: number
): SendState => {
	// Before asking, or once it's over, nothing changes it.
	if (state.step === "choosing" || state.step === "done" || state.step === "failed") return state;
	switch (notice.step) {
		case "pending":
			return { step: "waiting", expiresAt: now + notice.expiresInMs };
		case "refused":
			return { step: "failed", message: refusalText(device, notice.code) };
		// History transfer steps, which a send never gets.
		case "preview":
		case "granted":
			return state;
		case "progress": {
			const progress = notice.progress;
			if (progress.state === "providersDone") return { step: "done", results: progress.data };
			if (progress.state === "failed")
				return { step: "failed", message: refusalText(device, progress.data) };
			return { step: "saving" };
		}
	}
};

/** A playlist that's a file on this device, which no other device can open. */
export const isLocalFile = (provider: Pick<Provider, "type" | "url">): boolean =>
	provider.type === "m3u" && provider.url.trim().startsWith("file:");

/** What this device says when another one's providers and API keys were saved
 *  here. */
export const providersAddedText = ({ from, names, keys = [] }: RemoteProvidersAdded): string => {
	const quoted = names.map((n) => `“${n}”`);
	if (quoted.length + keys.length === 1) {
		return `Added ${quoted[0] ?? `the ${keyName(keys[0])}`} from ${from}.`;
	}
	const all = listOf([...quoted, ...keys.map((service) => KEY_NAMES[service])]);
	return `Added ${howMany(names.length, keys.length)} from ${from}: ${all}.`;
};

/** What a history transfer would copy, with how many of each when known. */
export const countsText = (what: TransferWhat, counts?: TransferCounts): string => {
	const counted = (label: string, n: number | undefined) =>
		n === undefined ? label : `${label} (${n})`;
	const list: string[] = [];
	if (what.history) {
		list.push(counted("watch history", counts?.history));
		list.push(counted("saved places", counts?.positions));
	}
	if (what.favorites) list.push(counted("favorites", counts?.favorites));
	if (what.pins) list.push(counted("pinned groups", counts?.pins));
	return listOf(list);
};

/** Shown before a history transfer, on the device that asks. It names the
 *  device the history goes to. */
export const historyPrivacy = (direction: "send" | "import", device: string): string => {
	const to = direction === "send" ? device : "this device";
	const from = direction === "send" ? "this device" : device;
	return `Watch history, playback positions, favorites and pinned groups are copied between your devices over the encrypted connection. Provider logins, API keys and passwords aren't part of it. Copied history becomes part of ${to}'s own history. Cinette has no accounts, so it stays on ${to} and doesn't sync anywhere else. Nothing is deleted on ${from}.`;
};

/** One line of a history transfer's result, or null when nothing happened. */
const tallyLine = (label: string, t: TransferTally): string | null => {
	const parts: string[] = [];
	if (t.added) parts.push(`${t.added} added`);
	if (t.updated) parts.push(`${t.updated} updated`);
	if (t.unchanged) parts.push(`${t.unchanged} already there`);
	return parts.length ? `${label}: ${parts.join(", ")}` : null;
};

/** What a history transfer did, a line for each kind it changed or checked. */
export const reportLines = (report: TransferReport): string[] => {
	const lines = [
		tallyLine("Watch history", report.history),
		tallyLine("Saved places", report.positions),
		tallyLine("Favorites", report.favorites),
		tallyLine("Pinned groups", report.pins),
	].filter((line): line is string => line !== null);
	return lines.length ? lines : ["Nothing to copy."];
};

/** How many unmatched items the result lists. */
export const UNMATCHED_SHOWN = 20;

/** The unmatched items to list, and a line for the rest, if any. */
export const unmatchedLines = (
	report: TransferReport
): { items: string[]; more: string | null } => {
	const items = report.unmatched
		.slice(0, UNMATCHED_SHOWN)
		.map((u) =>
			u.reason === "ambiguous"
				? `${u.name} (more than one match)`
				: u.reason === "invalid"
					? `${u.name} (its details didn't make sense)`
					: u.name
		);
	const rest = report.unmatchedTotal - items.length;
	return { items, more: rest > 0 ? `and ${rest} more` : null };
};

/** Where a history transfer stands on the device that asked. */
export type HistoryState =
	| { step: "choosing" }
	| { step: "asking" }
	| { step: "waiting"; expiresAt: number }
	| { step: "preview"; transfer: string; counts: TransferCounts }
	| { step: "starting" }
	| { step: "moving"; done: number; total: number | null }
	| { step: "saving" }
	| { step: "done"; report: TransferReport }
	| { step: "failed"; message: string };

/** The transfer after a `remote://transfer` notice for its link. `now` is
 *  `performance.now()`. */
export const nextHistoryState = (
	state: HistoryState,
	notice: RemoteTransferNotice,
	device: string,
	now: number
): HistoryState => {
	if (state.step === "choosing" || state.step === "done" || state.step === "failed") return state;
	switch (notice.step) {
		case "pending":
			return { step: "waiting", expiresAt: now + notice.expiresInMs };
		case "refused":
			return { step: "failed", message: refusalText(device, notice.code) };
		case "preview":
			return { step: "preview", transfer: notice.transfer, counts: notice.counts };
		// Allowed: the export is being made, which can take a moment.
		case "granted":
			return { step: "moving", done: 0, total: null };
		case "progress": {
			const p = notice.progress;
			switch (p.state) {
				case "sending":
					return { step: "moving", done: p.data.done, total: p.data.total };
				case "receiving":
					return { step: "moving", done: p.data.received, total: null };
				case "saving":
					return { step: "saving" };
				case "done":
					return { step: "done", report: p.data as TransferReport };
				case "failed":
					return { step: "failed", message: refusalText(device, p.data) };
				default:
					return state;
			}
		}
	}
};
