// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { expect, it } from "vitest";
import { sourceChanged } from "./provider-source";
import type { Provider } from "./types";

const provider = (extra: Partial<Provider> = {}): Provider => ({
	id: "p1",
	name: "Home",
	type: "xtream",
	url: "http://tv.example.test",
	username: "user",
	password: "pass",
	channelCount: 1,
	...extra,
});

it("tells a new address or login from other changes", () => {
	const url = provider().url;
	expect(sourceChanged(provider(), url, "user", "pass")).toBe(false);
	expect(sourceChanged(provider(), "http://new.example.test", "user", "pass")).toBe(true);
	expect(sourceChanged(provider(), url, "user", "new")).toBe(true);
	expect(sourceChanged(provider(), url, "new", "pass")).toBe(true);
	expect(sourceChanged(undefined, url, "new", "pass")).toBe(false);
});

it("takes a playlist without a login as it is", () => {
	const playlist = provider({ type: "m3u", username: undefined, password: undefined });
	expect(sourceChanged(playlist, playlist.url)).toBe(false);
	expect(sourceChanged(playlist, playlist.url, "", "")).toBe(false);
});
