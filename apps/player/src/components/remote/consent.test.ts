// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { RemoteAsked } from "@/lib/tauri";
import { consentText } from "./consent";

const os = vi.hoisted(() => ({ platform: "macos" }));
vi.mock("@/lib/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/platform")>()),
	getPlatform: () => os.platform,
}));

afterEach(() => {
	os.platform = "macos";
});

const ALL = { history: true, favorites: true, pins: true };
/** The points' words, with the quiet ones in brackets. */
const points = (deviceType: string, asked?: RemoteAsked) =>
	consentText(deviceType, asked).points.map(({ text, quiet }) => (quiet ? `(${text})` : text));

describe("consentText", () => {
	it("says what control means, and what Deny does", () => {
		os.platform = "tv";
		expect(consentText("mac", undefined)).toMatchObject({
			title: "wants to control this TV",
			text: "Allow it only if your Mac shows the same code.",
			allow: "Allow",
			deny: "Deny",
			note: "Deny also blocks this Mac. You can unblock it in Settings.",
		});
		expect(points("mac")).toEqual([
			"Play, pause and choose what's on",
			"See the channels, movies and series here",
			"(Your provider logins stay on this TV)",
		]);
	});

	it("names each provider and says its login comes along", () => {
		const one: RemoteAsked = {
			kind: "providers",
			providers: [{ name: "Home", kind: "xtream" }],
		};
		expect(consentText("fire-tv", one)).toMatchObject({
			title: "is sending you a provider",
			text: "Add it only if your TV shows the same code.",
			allow: "Add it",
			deny: "Don't add it",
		});
		expect(consentText("fire-tv", one).note).toBeUndefined();
		expect(points("fire-tv", one)).toEqual([
			"Home, Xtream Codes",
			"(The provider's login comes along, so this Mac can play it by itself)",
		]);

		const two: RemoteAsked = {
			kind: "providers",
			providers: [...one.providers, { name: "Sports", kind: "m3u" }],
		};
		expect(consentText("mac", two)).toMatchObject({
			title: "is sending you 2 providers",
			text: "Add them only if your Mac shows the same code.",
			allow: "Add them",
			deny: "Don't add them",
		});
		expect(points("mac", two)).toEqual([
			"Home, Xtream Codes",
			"Sports, M3U playlist",
			"(The providers' logins come along, so this Mac can play them by itself)",
		]);
	});

	it("names the services whose keys come, and says which keys they replace", () => {
		const keys: RemoteAsked = {
			kind: "providers",
			providers: [],
			keys: [{ service: "omdb", replaces: true }],
		};
		expect(consentText("mac", keys)).toMatchObject({
			title: "is sending you an API key",
			text: "Add it only if your Mac shows the same code.",
			allow: "Add it",
			deny: "Don't add it",
		});
		expect(points("mac", keys)).toEqual(["OMDb API key, in place of the one saved here"]);

		const both: RemoteAsked = {
			kind: "providers",
			providers: [{ name: "Home", kind: "xtream" }],
			keys: [{ service: "openSubtitles", replaces: false }],
		};
		expect(consentText("mac", both)).toMatchObject({
			title: "is sending you a provider and an API key",
			allow: "Add them",
		});
		expect(points("mac", both)).toEqual([
			"Home, Xtream Codes",
			"OpenSubtitles API key",
			"(The provider's login comes along, so this Mac can play it by itself)",
		]);
	});

	it("says which way history goes, with counts when it has them", () => {
		const send: RemoteAsked = {
			kind: "history",
			direction: "send",
			what: ALL,
			counts: { history: 12, positions: 3, favorites: 5, pins: 1 },
		};
		expect(consentText("mac", send)).toMatchObject({
			title: "wants to copy its history to this Mac",
			text: "Allow it only if your Mac shows the same code.",
			allow: "Allow",
			deny: "Don't allow",
		});
		expect(points("mac", send)).toEqual([
			"12 watched titles",
			"5 favorites",
			"1 pinned group",
			"(Nothing here is deleted)",
		]);

		const take: RemoteAsked = { kind: "history", direction: "import", what: ALL };
		expect(consentText("mac", take).title).toBe("wants a copy of your history");
		expect(points("mac", take)).toEqual([
			"Watch history",
			"Favorites",
			"Pinned groups",
			"(Your provider logins stay on this Mac)",
		]);
	});

	it("lists only what was picked to copy", () => {
		const what = { history: false, favorites: false, pins: false };
		const asked = (key: keyof typeof what): RemoteAsked => ({
			kind: "history",
			direction: "send",
			what: { ...what, [key]: true },
		});
		expect(points("mac", asked("history"))[0]).toBe("Watch history");
		expect(points("mac", asked("favorites"))[0]).toBe("Favorites");
		expect(points("mac", asked("pins"))[0]).toBe("Pinned groups");
		for (const key of ["history", "favorites", "pins"] as const)
			expect(points("mac", asked(key))).toHaveLength(2);
	});
});
