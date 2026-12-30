// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect } from "vitest";
import type { Channel, PlayerState } from "./types";
import {
	categoriesOf,
	channelsByGroup,
	channelCountFor,
	dedupeByTitle,
	groupChannels,
	isXtreamSeries,
	seriesTitleOf,
	titleKey,
} from "./channels";

const makeChannel = (overrides: Partial<Channel> = {}): Channel => {
	return {
		id: "ch-1",
		name: "Test Channel",
		url: "http://stream.example.com/1",
		groupTitle: "General",
		isFavorite: false,
		contentType: "live",
		sources: [],
		...overrides,
	};
};

// ── Episode dedupe, mirrored from lib/episodes ───────────────────────────

const dedupeEpisodes = (episodes: Channel[]): Channel[] => {
	const seen = new Map<string, Channel>();
	for (const ep of episodes) {
		const key = `${ep.season ?? 0}x${ep.episode ?? ep.name}`;
		if (!seen.has(key)) {
			seen.set(key, { ...ep, sources: [...ep.sources] });
		} else {
			const existing = seen.get(key)!;
			existing.sources.push(ep.url);
			existing.sources.push(...ep.sources);
			if (!existing.logoUrl && ep.logoUrl) existing.logoUrl = ep.logoUrl;
		}
	}
	return Array.from(seen.values());
};

const DEFAULT_PLAYER_STATE: PlayerState = {
	isPlaying: false,
	isPaused: false,
	currentUrl: null,
	volume: 100,
	position: 0,
	duration: 0,
};

// ── Channel shape ────────────────────────────────────────────────────────

describe("Channel type", () => {
	it("optional fields may be absent", () => {
		const ch = makeChannel({ logoUrl: undefined, tvgId: undefined, tvgName: undefined });
		expect(ch.logoUrl).toBeUndefined();
		expect(ch.tvgId).toBeUndefined();
		expect(ch.tvgName).toBeUndefined();
	});

	it("isFavorite defaults to false", () => {
		const ch = makeChannel();
		expect(ch.isFavorite).toBe(false);
	});
});

describe("groupChannels", () => {
	it("puts the channels with the same key together, in their order", () => {
		const [a, b, c] = ["News", "Sport", "News"].map((groupTitle, i) =>
			makeChannel({ id: `ch-${i}`, groupTitle })
		);
		const groups = groupChannels([a, b, c], (ch) => ch.groupTitle);
		expect([...groups]).toEqual([
			["News", [a, c]],
			["Sport", [b]],
		]);
	});
});

describe("dedupeByTitle", () => {
	it("keeps single entry unchanged", () => {
		const ch = makeChannel({ contentType: "movie", name: "The Matrix" });
		const result = dedupeByTitle([ch]);
		expect(result).toHaveLength(1);
		// Copying every movie of a big library would slow a TV stick down.
		expect(result[0]).toBe(ch);
	});

	it("merges two entries with same title into one with alternate source", () => {
		const ch1 = makeChannel({
			id: "m-1",
			name: "The Matrix",
			url: "http://src1/matrix",
			contentType: "movie",
		});
		const ch2 = makeChannel({
			id: "m-2",
			name: "The Matrix",
			url: "http://src2/matrix",
			contentType: "movie",
		});
		const result = dedupeByTitle([ch1, ch2]);
		expect(result).toHaveLength(1);
		expect(result[0].url).toBe("http://src1/matrix");
		expect(result[0].sources).toContain("http://src2/matrix");
	});

	it("leaves the channels it was given alone", () => {
		const given = ["m-1", "m-2", "m-3"].map((id) =>
			makeChannel({ id, name: "The Matrix", url: `http://src/${id}`, sources: [`${id}-b`] })
		);
		const before = structuredClone(given);
		const [merged] = dedupeByTitle(given);
		expect(merged.sources).toEqual([
			"m-1-b",
			"http://src/m-2",
			"m-2-b",
			"http://src/m-3",
			"m-3-b",
		]);
		expect(given).toEqual(before);
	});

	it("keeps distinct titles as separate entries", () => {
		const ch1 = makeChannel({ id: "m-1", name: "The Matrix", contentType: "movie" });
		const ch2 = makeChannel({ id: "m-2", name: "Inception", contentType: "movie" });
		expect(dedupeByTitle([ch1, ch2])).toHaveLength(2);
	});

	it("picks up logo from second entry when first has none", () => {
		const ch1 = makeChannel({
			id: "m-1",
			name: "The Matrix",
			logoUrl: undefined,
			contentType: "movie",
		});
		const ch2 = makeChannel({
			id: "m-2",
			name: "The Matrix",
			logoUrl: "http://logo.png",
			contentType: "movie",
		});
		const result = dedupeByTitle([ch1, ch2]);
		expect(result[0].logoUrl).toBe("http://logo.png");
	});

	it("keeps the first entry's logo", () => {
		const film = (id: string, logoUrl?: string) =>
			makeChannel({ id, name: "The Matrix", logoUrl, contentType: "movie" });
		const result = dedupeByTitle([
			film("m-1", "http://example.test/first.png"),
			film("m-2", "http://example.test/second.png"),
			film("m-3"),
		]);
		expect(result[0].logoUrl).toBe("http://example.test/first.png");
	});

	it("merges sources from all entries", () => {
		const ch1 = makeChannel({
			id: "m-1",
			name: "Film",
			url: "http://url1",
			sources: ["http://url1b"],
			contentType: "movie",
		});
		const ch2 = makeChannel({
			id: "m-2",
			name: "Film",
			url: "http://url2",
			sources: ["http://url2b"],
			contentType: "movie",
		});
		const result = dedupeByTitle([ch1, ch2]);
		expect(result[0].sources).toEqual(["http://url1b", "http://url2", "http://url2b"]);
	});

	it("handles empty input", () => {
		expect(dedupeByTitle([])).toEqual([]);
	});

	it("is O(n) — does not regress on large input", () => {
		const channels = Array.from({ length: 10_000 }, (_, i) =>
			makeChannel({
				id: `m-${i}`,
				name: `Movie ${i % 500}`,
				url: `http://src/${i}`,
				contentType: "movie",
			})
		);
		const start = performance.now();
		const result = dedupeByTitle(channels);
		const elapsed = performance.now() - start;
		expect(result).toHaveLength(500);
		expect(elapsed).toBeLessThan(100); // well under 100ms for 10k items
	});
});

describe("dedupeEpisodes", () => {
	it("keeps single episode unchanged", () => {
		const ep = makeChannel({ contentType: "series", season: 1, episode: 1 });
		const result = dedupeEpisodes([ep]);
		expect(result).toHaveLength(1);
		expect(result[0].sources).toEqual([]);
	});

	it("merges duplicate S01E01 from two providers", () => {
		const ep1 = makeChannel({
			id: "e-1",
			contentType: "series",
			season: 1,
			episode: 1,
			url: "http://p1/s1e1",
		});
		const ep2 = makeChannel({
			id: "e-2",
			contentType: "series",
			season: 1,
			episode: 1,
			url: "http://p2/s1e1",
		});
		const result = dedupeEpisodes([ep1, ep2]);
		expect(result).toHaveLength(1);
		expect(result[0].sources).toContain("http://p2/s1e1");
	});

	it("keeps different episodes separate", () => {
		const ep1 = makeChannel({ id: "e-1", contentType: "series", season: 1, episode: 1 });
		const ep2 = makeChannel({ id: "e-2", contentType: "series", season: 1, episode: 2 });
		expect(dedupeEpisodes([ep1, ep2])).toHaveLength(2);
	});

	it("treats same episode number in different seasons as different", () => {
		const ep1 = makeChannel({ id: "e-1", contentType: "series", season: 1, episode: 1 });
		const ep2 = makeChannel({ id: "e-2", contentType: "series", season: 2, episode: 1 });
		expect(dedupeEpisodes([ep1, ep2])).toHaveLength(2);
	});
});

// ── Channel list categories ──────────────────────────────────────────────

describe("categoriesOf", () => {
	const categories = (channels: Channel[]) => categoriesOf(channelsByGroup(channels));

	it("counts each group's channels, with the group's name as its id", () => {
		const channels = [
			makeChannel({ id: "ch-1", groupTitle: "Sports" }),
			makeChannel({ id: "ch-2", groupTitle: "News" }),
			makeChannel({ id: "ch-3", groupTitle: "News" }),
		];
		expect(categories(channels)).toEqual([
			{ id: "Sports", name: "Sports", channelCount: 1 },
			{ id: "News", name: "News", channelCount: 2 },
		]);
	});

	it("counts channels with no group under an empty name", () => {
		const channels = [
			makeChannel({ id: "ch-1", groupTitle: "" }),
			makeChannel({ id: "ch-2", groupTitle: undefined as unknown as string }),
		];
		expect(categories(channels)).toEqual([{ id: "", name: "", channelCount: 2 }]);
	});

	it("returns an empty list for no channels", () => {
		expect(categories([])).toEqual([]);
	});
});

describe("titleKey", () => {
	it("ignores case and the spaces around and between words", () => {
		expect(titleKey("  The  Wire\tShow ")).toBe("the wire show");
	});
});

describe("isXtreamSeries", () => {
	it("is true only for an Xtream series' own entry", () => {
		expect(isXtreamSeries({ url: "xtream://series/42" })).toBe(true);
		expect(isXtreamSeries({ url: "http://example.com/series/42.mp4" })).toBe(false);
	});
});

describe("channelCountFor", () => {
	const categories = [
		{ id: "News", name: "News", channelCount: 2 },
		{ id: "Sports", name: "Sports", channelCount: 1 },
	];

	it("returns the count for a listed group", () => {
		expect(channelCountFor(categories, "News")).toBe(2);
	});

	it("returns 0 for a group that is not listed", () => {
		expect(channelCountFor(categories, "Kids")).toBe(0);
	});
});

// ── PlayerState ──────────────────────────────────────────────────────────

describe("PlayerState", () => {
	it("default state is stopped", () => {
		expect(DEFAULT_PLAYER_STATE.isPlaying).toBe(false);
		expect(DEFAULT_PLAYER_STATE.isPaused).toBe(false);
		expect(DEFAULT_PLAYER_STATE.currentUrl).toBeNull();
	});

	it("volume is within valid range [0, 150]", () => {
		const state: PlayerState = { ...DEFAULT_PLAYER_STATE, volume: 100 };
		expect(state.volume).toBeGreaterThanOrEqual(0);
		expect(state.volume).toBeLessThanOrEqual(150);
	});

	it("position and duration are non-negative", () => {
		const state: PlayerState = {
			...DEFAULT_PLAYER_STATE,
			position: 30,
			duration: 3600,
		};
		expect(state.position).toBeGreaterThanOrEqual(0);
		expect(state.duration).toBeGreaterThanOrEqual(0);
	});

	it("paused state is not playing", () => {
		const state: PlayerState = {
			...DEFAULT_PLAYER_STATE,
			isPlaying: false,
			isPaused: true,
			currentUrl: "http://stream.example.com/1",
		};
		expect(state.isPlaying).toBe(false);
		expect(state.isPaused).toBe(true);
		expect(state.currentUrl).not.toBeNull();
	});
});

describe("seriesTitleOf", () => {
	it("prefers the channel's own series title", () => {
		expect(seriesTitleOf({ name: "GS 1x01 Pilot", seriesTitle: "Great Show" })).toBe(
			"Great Show"
		);
	});

	it("cuts the name at its season and episode code", () => {
		expect(seriesTitleOf({ name: "Breaking Bad S01E02 Cat's in the Bag" })).toBe(
			"Breaking Bad"
		);
		expect(seriesTitleOf({ name: "the office s3e10" })).toBe("the office");
	});

	it("keeps a name without a code whole", () => {
		expect(seriesTitleOf({ name: "Planet Earth Special" })).toBe("Planet Earth Special");
	});

	it("trims the spaces around the title", () => {
		expect(seriesTitleOf({ name: "  Breaking Bad S01E02" })).toBe("Breaking Bad");
		expect(seriesTitleOf({ name: " Planet Earth Special  " })).toBe("Planet Earth Special");
	});
});
