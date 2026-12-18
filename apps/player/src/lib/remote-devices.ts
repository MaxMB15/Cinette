// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/** How remote control names devices and counts down a request. */

import { getPlatform, isMobilePlatform, readViewport, TABLET_MIN_WIDTH } from "@/lib/platform";
import type { Platform } from "@/lib/types";

const TYPE_NAMES = new Map([
	["mac", "Mac"],
	["linux-pc", "Linux PC"],
	["windows-pc", "Windows PC"],
	["iphone", "iPhone"],
	["ipad", "iPad"],
	["android-phone", "Android phone"],
	["android-tablet", "Android tablet"],
	["android-tv", "Android TV"],
	["fire-tv", "Fire TV"],
]);

/**
 * What the settings add about when other devices can find this one, where
 * that depends on the app being open: on phones, tablets and TVs.
 */
export const discoveryLimit = (platform: Platform = getPlatform()): string | null =>
	isMobilePlatform(platform)
		? "Other devices can only find this one while you're using Cinette."
		: null;

/** Where macOS and iOS let Cinette onto the local network. The other
 *  systems don't ask. */
const LOCAL_NETWORK_SETTING: Partial<Record<Platform, string>> = {
	macos: "under Local Network in System Settings, Privacy & Security",
	ios: "in Settings, Privacy & Security, Local Network",
};

/** What shows while macOS keeps Cinette off the local network. */
export const LOCAL_NETWORK_DENIED = `Cinette can't look for other devices. Allow it ${LOCAL_NETWORK_SETTING.macos}.`;

/** What shows while iOS keeps Cinette off the local network. */
export const LOCAL_NETWORK_DENIED_IOS = `Cinette can't look for other devices. Allow it ${LOCAL_NETWORK_SETTING.ios}.`;

/** Where to allow the local network on `platform`. */
export const localNetworkDenied = (platform: Platform): string =>
	platform === "ios" ? LOCAL_NETWORK_DENIED_IOS : LOCAL_NETWORK_DENIED;

/** A device type as the protocol spells it, like `fire-tv`, in words. */
export const deviceTypeName = (deviceType: string): string =>
	TYPE_NAMES.get(deviceType) ?? "Device";

/** This device's type for the dialogs, as the protocol spells it. A TV has
 *  no need to tell its make, and a Fire TV's icon is a TV's. */
export const thisDeviceType = (platform: Platform = getPlatform()): string => {
	const tablet = readViewport().screenShortSide >= TABLET_MIN_WIDTH;
	switch (platform) {
		case "macos":
			return "mac";
		case "tv":
			return "android-tv";
		case "ios":
			return tablet ? "ipad" : "iphone";
		case "android":
			return tablet ? "android-tablet" : "android-phone";
		default:
			return "linux-pc";
	}
};

/** A short word for a device type, as in "the TV" or "your Mac". */
export const deviceWord = (deviceType: string): string => {
	if (isTv(deviceType)) return "TV";
	if (deviceType.endsWith("-pc")) return "computer";
	if (deviceType.startsWith("android-")) return deviceType.slice("android-".length);
	return TYPE_NAMES.get(deviceType) ?? "device";
};

/** This device in words, as in "this iPhone". */
export const thisDevice = (): string => `this ${deviceWord(thisDeviceType())}`;

/** Whether a device of this type is a TV, which the picker lists first. */
export const isTv = (deviceType: string): boolean =>
	deviceType === "android-tv" || deviceType === "fire-tv";

/** Whole seconds left until `expiresAt`, never below 0. Both are
 *  `performance.now()` times. */
export const secondsLeft = (expiresAt: number, now: number): number =>
	Math.max(0, Math.ceil((expiresAt - now) / 1000));

/** A 6-digit code in two groups of three, the way both screens show it. */
export const formatCode = (code: string): string =>
	code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;

/** Why a link ended, as the store keeps it. */
export type Ended = { target: string } | "unreachable" | "lost" | "left";

/** A sentence for a link that ended, or null when this device left. */
export const endedText = (
	name: string,
	reason: Ended,
	platform: Platform = getPlatform()
): string | null => {
	const code = typeof reason === "string" ? reason : reason.target;
	switch (code) {
		case "left":
			return null;
		case "unreachable": {
			// macOS and iOS refuse it until the user lets Cinette on the local network.
			const setting = LOCAL_NETWORK_SETTING[platform];
			return setting
				? `Couldn't reach ${name}. Check that Cinette is allowed ${setting}. A firewall on that device may also be blocking it.`
				: `Couldn't reach ${name}. A firewall on that device may be blocking Cinette.`;
		}
		case "denied":
			return `${name} didn't allow it.`;
		case "expired":
			return `${name} didn't answer in time.`;
		case "not_allowed":
			return `${name} doesn't allow remote control.`;
		case "not_discoverable":
			return `${name} isn't taking new connections.`;
		case "revoked":
			return `${name} disconnected this device.`;
		case "busy":
			return `${name} is busy with other requests. Try again in a moment.`;
		case "shutdown":
			return `Cinette closed on ${name}.`;
		case "cancelled":
			return `${name} took a newer connection from this device in place of this one.`;
		case "version":
			return `${name} has a version of Cinette this one can't talk to. Update both.`;
		case "identity_mismatch":
			return `The device that answered isn't ${name}. Nothing was sent to it.`;
		default:
			// Lost, timed out, broke the protocol, or a reason from a newer version.
			return `Lost the connection to ${name}.`;
	}
};

/** The longest device name, in UTF-8 bytes, that goes out whole. */
export const MAX_NAME_BYTES = 63;

/** `typed`, cut to the characters that fit in {@link MAX_NAME_BYTES}. It
 *  cuts by code point, as the core does, so the two agree. */
export const fitName = (typed: string): string => {
	const encoder = new TextEncoder();
	let fitted = "";
	for (const char of typed) {
		if (encoder.encode(fitted + char).length > MAX_NAME_BYTES) break;
		fitted += char;
	}
	return fitted;
};
