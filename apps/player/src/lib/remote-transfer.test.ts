// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it } from "vitest";
import {
	countStats,
	howMany,
	nextHistoryState,
	reportStats,
	unchangedText,
	unmatchedLines,
	UNMATCHED_SHOWN,
	writtenText,
	type HistoryState,
	isLocalFile,
	keyResultText,
	keysFor,
	listOf,
	nextSendState,
	providersAddedText,
	providerResultText,
	refusalText,
	resultLines,
	type SendState,
	stayOpenNote,
} from "./remote-transfer";
import type {
	KeyResult,
	KeyService,
	RemoteTransferNotice,
	SendResults,
	TransferReport,
} from "./tauri";

describe("listOf", () => {
	it("joins with commas and a last and", () => {
		expect(listOf([])).toBe("");
		expect(listOf(["a"])).toBe("a");
		expect(listOf(["a", "b"])).toBe("a and b");
		expect(listOf(["a", "b", "c"])).toBe("a, b and c");
	});
});

describe("howMany", () => {
	it("counts each kind there is", () => {
		expect(howMany(1, 0)).toBe("a provider");
		expect(howMany(2, 0)).toBe("2 providers");
		expect(howMany(0, 1)).toBe("an API key");
		expect(howMany(1, 2)).toBe("a provider and 2 API keys");
	});
});

describe("refusalText", () => {
	it("turns each code into a sentence", () => {
		expect(refusalText("TV", "denied")).toBe("TV said no.");
		expect(refusalText("TV", "expired")).toBe("No one answered on TV in time.");
		expect(refusalText("TV", "busy")).toBe(
			"TV is busy with another request. Try again in a moment."
		);
		expect(refusalText("TV", "rate_limited")).toBe(
			"TV is pausing new requests. Try again in a minute."
		);
		expect(refusalText("TV", "cancelled")).toBe("It was cancelled.");
		expect(refusalText("TV", "unsupported")).toBe(
			"TV can't take this. It may need a newer Cinette."
		);
		expect(refusalText("TV", "failed")).toBe("It didn't work. Nothing was changed on TV.");
		expect(refusalText("TV", "too_large")).toBe(
			"That's more than one transfer can carry. Nothing was changed on TV."
		);
	});
});

describe("providerResultText", () => {
	it("says what became of each provider", () => {
		expect(providerResultText({ name: "Home", outcome: "added" }, "TV")).toBe("Added");
		expect(
			providerResultText({ name: "Home", outcome: "added", savedAs: "Home (from Mac)" }, "TV")
		).toBe("Added as “Home (from Mac)”");
		expect(providerResultText({ name: "Home", outcome: "exists" }, "TV")).toBe("Already on TV");
		expect(
			providerResultText({ name: "Home", outcome: "failed", error: "It didn't load." }, "TV")
		).toBe("It didn't load.");
		expect(providerResultText({ name: "Home", outcome: "failed" }, "TV")).toBe(
			"Couldn't add it on TV"
		);
		expect(providerResultText({ name: "Home", outcome: "unknown" }, "TV")).toBe("Unknown");
	});
});

describe("keyResultText", () => {
	it("says what became of each key", () => {
		const text = (outcome: KeyResult["outcome"]) =>
			keyResultText({ service: "omdb", outcome }, "TV");
		expect(text("added")).toBe("Added");
		expect(text("replaced")).toBe("Replaced the old key");
		expect(text("same")).toBe("Already the same");
		expect(text("failed")).toBe("Couldn't save it on TV");
		expect(text("unknown")).toBe("Unknown");
	});
});

describe("resultLines", () => {
	it("has a line for each provider, then for each key", () => {
		expect(
			resultLines(
				{
					providers: [
						{ name: "Home", outcome: "added" },
						{ name: "Sports", outcome: "failed" },
					],
					keys: [
						{ service: "openSubtitles", outcome: "failed" },
						{ service: "gemini", outcome: "same" },
					],
				},
				"TV"
			)
		).toEqual([
			{ name: "Home", text: "Added", failed: false },
			{ name: "Sports", text: "Couldn't add it on TV", failed: true },
			{ name: "OpenSubtitles API key", text: "Couldn't save it on TV", failed: true },
			{ name: "Gemini API key", text: "Already the same", failed: false },
		]);
	});
});

describe("keysFor", () => {
	it("leaves Gemini's key out for a TV, which has no use for it", () => {
		const saved: KeyService[] = ["omdb", "openSubtitles", "gemini"];
		expect(keysFor("fire-tv", saved)).toEqual(["omdb", "openSubtitles"]);
		expect(keysFor("iphone", saved)).toEqual(saved);
	});
});

describe("nextSendState", () => {
	const notice = (rest: object) => ({ deviceId: "d", link: 1, ...rest }) as RemoteTransferNotice;

	it("waits for the other device once it asks its user", () => {
		expect(
			nextSendState(
				{ step: "asking" },
				notice({ step: "pending", expiresInMs: 30000 }),
				"TV",
				5
			)
		).toEqual({ step: "waiting", expiresAt: 30005 });
	});

	it("says why it was refused", () => {
		expect(
			nextSendState(
				{ step: "waiting", expiresAt: 1 },
				notice({ step: "refused", code: "denied" }),
				"TV",
				0
			)
		).toEqual({ step: "failed", message: "TV said no." });
	});

	it("saves, then shows the results", () => {
		const saving = nextSendState(
			{ step: "waiting", expiresAt: 1 },
			notice({ step: "progress", transfer: "t", progress: { state: "saving" } }),
			"TV",
			0
		);
		expect(saving).toEqual({ step: "saving" });
		const results: SendResults = {
			providers: [{ name: "Home", outcome: "added" }],
			keys: [{ service: "omdb", outcome: "same" }],
		};
		expect(
			nextSendState(
				saving,
				notice({
					step: "progress",
					transfer: "t",
					progress: { state: "providersDone", data: results },
				}),
				"TV",
				0
			)
		).toEqual({ step: "done", results });
	});

	it("fails with the transfer's own code", () => {
		expect(
			nextSendState(
				{ step: "saving" },
				notice({
					step: "progress",
					transfer: "t",
					progress: { state: "failed", data: "expired" },
				}),
				"TV",
				0
			)
		).toEqual({ step: "failed", message: "No one answered on TV in time." });
	});

	it("ignores a history transfer's preview", () => {
		const state: SendState = { step: "asking" };
		const counts = { history: 1, positions: 0, favorites: 0, pins: 0 };
		expect(
			nextSendState(state, notice({ step: "preview", transfer: "t", counts }), "TV", 0)
		).toBe(state);
		expect(nextSendState(state, notice({ step: "granted", transfer: "t" }), "TV", 0)).toBe(
			state
		);
	});

	it("ignores notices before asking and after the end", () => {
		const pending = notice({ step: "pending", expiresInMs: 1 });
		for (const state of [
			{ step: "choosing" },
			{ step: "done", results: { providers: [], keys: [] } },
			{ step: "failed", message: "x" },
		] as SendState[]) {
			expect(nextSendState(state, pending, "TV", 0)).toBe(state);
		}
	});
});

describe("isLocalFile", () => {
	it("is an M3U playlist with a file address", () => {
		expect(isLocalFile({ type: "m3u", url: " file:///home/me/a.m3u" })).toBe(true);
		expect(isLocalFile({ type: "m3u", url: "http://lists.example/a.m3u" })).toBe(false);
		expect(isLocalFile({ type: "xtream", url: "file:///x" })).toBe(false);
	});
});

describe("providersAddedText", () => {
	it("names what was added and where it came from", () => {
		expect(providersAddedText({ from: "Mac", names: ["Home"] })).toBe("Added “Home” from Mac.");
		expect(providersAddedText({ from: "Mac", names: ["Home", "Sports"] })).toBe(
			"Added 2 providers from Mac: “Home” and “Sports”."
		);
	});

	it("names the services that got a key", () => {
		const text = (names: string[], keys: KeyService[]) =>
			providersAddedText({ from: "Mac", names, keys });
		expect(text([], ["omdb"])).toBe("Added the OMDb API key from Mac.");
		expect(text([], ["omdb", "gemini"])).toBe("Added 2 API keys from Mac: OMDb and Gemini.");
		expect(text(["Home"], ["openSubtitles"])).toBe(
			"Added a provider and an API key from Mac: “Home” and OpenSubtitles."
		);
	});
});

const tally = (added = 0, updated = 0, unchanged = 0) => ({ added, updated, unchanged });
const report = (extra: Partial<TransferReport> = {}): TransferReport => ({
	history: tally(),
	positions: tally(),
	favorites: tally(),
	pins: tally(),
	unmatched: [],
	unmatchedTotal: 0,
	...extra,
});

describe("countStats", () => {
	it("gives a number for each kind there is", () => {
		expect(countStats({ history: 12, positions: 1, favorites: 5, pins: 2 })).toEqual([
			{ count: 12, what: "titles" },
			{ count: 1, what: "place" },
			{ count: 5, what: "favorites" },
			{ count: 2, what: "pinned groups" },
		]);
		expect(countStats({ history: 1, positions: 0, favorites: 0, pins: 0 })).toEqual([
			{ count: 1, what: "title" },
		]);
	});
});

describe("reportStats", () => {
	it("counts what was written, new and newer alike, and leaves out the rest", () => {
		expect(
			reportStats(
				report({ history: tally(3, 1, 2), favorites: tally(0, 0, 4), pins: tally(1) })
			)
		).toEqual([
			{ count: 4, what: "titles copied" },
			{ count: 1, what: "pinned group copied" },
		]);
	});
});

describe("writtenText", () => {
	it("says in a line what was written, or nothing", () => {
		expect(writtenText(report({ history: tally(1200, 4, 2), positions: tally(1) }))).toBe(
			"1,204 titles and 1 place"
		);
		expect(writtenText(report({ history: tally(0, 0, 3) }))).toBe("");
	});
});

describe("unchangedText", () => {
	it("says how much was there already", () => {
		expect(unchangedText(report({ history: tally(3, 1, 2), favorites: tally(0, 0, 4) }))).toBe(
			"6 were there already."
		);
		expect(unchangedText(report({ pins: tally(0, 0, 1) }))).toBe("1 was there already.");
	});

	it("says when there was nothing to copy, and nothing when it all was new", () => {
		expect(unchangedText(report())).toBe("There was nothing to copy.");
		expect(unchangedText(report({ positions: tally(0, 2) }))).toBeNull();
	});
});

describe("unmatchedLines", () => {
	it("lists the first ones and counts the rest", () => {
		const unmatched = Array.from({ length: UNMATCHED_SHOWN + 2 }, (_, i) => ({
			name: `Item ${i}`,
			kind: "movie" as const,
			reason: (i === 0 ? "ambiguous" : "missing") as "ambiguous" | "missing",
		}));
		const lines = unmatchedLines(report({ unmatched, unmatchedTotal: 250 }));
		expect(lines.items).toHaveLength(UNMATCHED_SHOWN);
		expect(lines.items[0]).toBe("Item 0 (more than one match)");
		expect(lines.items[1]).toBe("Item 1");
		expect(lines.more).toBe(`and ${250 - UNMATCHED_SHOWN} more`);
	});

	it("has no more line when all are listed", () => {
		const lines = unmatchedLines(
			report({
				unmatched: [{ name: "A", kind: "live", reason: "missing" }],
				unmatchedTotal: 1,
			})
		);
		expect(lines).toEqual({ items: ["A"], more: null });
	});

	it("says which ones made no sense", () => {
		const lines = unmatchedLines(
			report({
				unmatched: [{ name: "A", kind: "movie", reason: "invalid" }],
				unmatchedTotal: 1,
			})
		);
		expect(lines.items).toEqual(["A (its details didn't make sense)"]);
	});
});

describe("nextHistoryState", () => {
	const notice = (rest: object) => ({ deviceId: "d", link: 1, ...rest }) as RemoteTransferNotice;
	const progress = (p: object) => notice({ step: "progress", transfer: "t", progress: p });
	const running: HistoryState = { step: "asking" };

	it("waits, previews and moves along", () => {
		expect(
			nextHistoryState(running, notice({ step: "pending", expiresInMs: 30000 }), "TV", 5)
		).toEqual({ step: "waiting", expiresAt: 30005 });
		const counts = { history: 1, positions: 0, favorites: 0, pins: 0 };
		expect(
			nextHistoryState(running, notice({ step: "preview", transfer: "t", counts }), "TV", 0)
		).toEqual({ step: "preview", transfer: "t", counts });
		expect(
			nextHistoryState(
				{ step: "waiting", expiresAt: 9 },
				notice({ step: "granted", transfer: "t" }),
				"TV",
				0
			)
		).toEqual({ step: "moving", done: 0, total: null });
		expect(
			nextHistoryState(
				running,
				progress({ state: "sending", data: { done: 2, total: 5 } }),
				"TV",
				0
			)
		).toEqual({ step: "moving", done: 2, total: 5 });
		expect(
			nextHistoryState(
				running,
				progress({ state: "receiving", data: { received: 3 } }),
				"TV",
				0
			)
		).toEqual({ step: "moving", done: 3, total: null });
		expect(nextHistoryState(running, progress({ state: "saving" }), "TV", 0)).toEqual({
			step: "saving",
		});
		const done = report({ history: tally(1) });
		expect(nextHistoryState(running, progress({ state: "done", data: done }), "TV", 0)).toEqual(
			{
				step: "done",
				report: done,
			}
		);
	});

	it("fails with a sentence", () => {
		expect(
			nextHistoryState(running, notice({ step: "refused", code: "denied" }), "TV", 0)
		).toEqual({ step: "failed", message: "TV said no." });
		expect(
			nextHistoryState(running, progress({ state: "failed", data: "expired" }), "TV", 0)
		).toEqual({ step: "failed", message: "No one answered on TV in time." });
	});

	it("ignores what isn't about history, and anything before asking or after the end", () => {
		expect(
			nextHistoryState(
				running,
				progress({ state: "providersDone", data: { providers: [], keys: [] } }),
				"TV",
				0
			)
		).toBe(running);
		for (const state of [
			{ step: "choosing" },
			{ step: "done", report: report() },
			{ step: "failed", message: "x" },
		] as HistoryState[]) {
			expect(
				nextHistoryState(state, notice({ step: "pending", expiresInMs: 1 }), "TV", 0)
			).toBe(state);
		}
	});
});

describe("stayOpenNote", () => {
	it("asks phones, tablets and TVs to stay open, where leaving can stop a transfer", () => {
		for (const p of ["ios", "android", "tv"] as const) {
			expect(stayOpenNote(p)).toBe(
				"Keep Cinette open until it's done. If it stops, nothing is changed on either device."
			);
		}
	});

	it("says nothing on a computer", () => {
		expect(stayOpenNote("macos")).toBeNull();
		expect(stayOpenNote("linux")).toBeNull();
	});
});
