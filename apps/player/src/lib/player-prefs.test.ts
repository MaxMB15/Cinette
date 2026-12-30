// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, beforeEach, vi } from "vitest";
import {
	readAutoplay,
	readHideWatched,
	writeHideWatched,
	writeAutoplay,
	readSubtitleLook,
	writeSubtitleLook,
	readDefaultVolume,
	writeDefaultVolume,
	readVolumePreference,
	writeVolumePreference,
	readHwdecEnabled,
	readStreamThrough,
	STREAM_THROUGH_EVENT,
	writeStreamThrough,
	readHandOff,
	HAND_OFF_EVENT,
	writeHandOff,
	writeHwdecEnabled,
	readSkipIntervals,
	writeSkipInterval,
	SKIP_INTERVALS_EVENT,
	readSkipSegmentModes,
	writeSkipSegmentMode,
	SKIP_SEGMENT_MODES_EVENT,
	type SkipSegmentMode,
	LIVE_REWIND_EVENT,
	readBackBufferMib,
	readLiveRewind,
	writeLiveRewind,
	GROUP_SORT_EVENT,
	LEVELING_EVENT,
	readGroupSort,
	readLeveling,
	writeGroupSort,
	writeLeveling,
	type GroupSort,
	type Leveling,
} from "./player-prefs";

describe("player-prefs", () => {
	beforeEach(() => {
		localStorage.clear();
		sessionStorage.clear();
	});

	describe("default volume", () => {
		it("is 100 when never set", () => {
			expect(readDefaultVolume()).toBe(100);
		});

		it("round-trips a saved value", () => {
			writeDefaultVolume(65);
			expect(readDefaultVolume()).toBe(65);
		});

		it("clamps to the range mpv accepts", () => {
			writeDefaultVolume(400);
			expect(readDefaultVolume()).toBe(150);
			writeDefaultVolume(-5);
			expect(readDefaultVolume()).toBe(0);
		});

		it("ignores a value that isn't a number", () => {
			localStorage.setItem("mvp_default_volume", "loud");
			expect(readDefaultVolume()).toBe(100);
		});
	});

	it("keeps autoplay on until it's turned off", () => {
		expect(readAutoplay()).toBe(true);
		writeAutoplay(false);
		expect(readAutoplay()).toBe(false);
		expect(localStorage.getItem("mvp_autoplay")).toBe("off");
		writeAutoplay(true);
		expect(readAutoplay()).toBe(true);
		expect(localStorage.getItem("mvp_autoplay")).toBe("on");
	});

	it("keeps whether watched movies are hidden, and shows them at first", () => {
		expect(readHideWatched()).toBe(false);
		writeHideWatched(true);
		expect(readHideWatched()).toBe(true);
		expect(localStorage.getItem("mvp_hide_watched")).toBe("on");
		writeHideWatched(false);
		expect(readHideWatched()).toBe(false);
		expect(localStorage.getItem("mvp_hide_watched")).toBe("off");
	});

	describe("how subtitles look", () => {
		const save = (value: string) => localStorage.setItem("mvp_subtitle_look", value);

		it("has nothing until the viewer changes something, then keeps each change", () => {
			expect(readSubtitleLook()).toEqual({});
			writeSubtitleLook({ size: 30 });
			expect(readSubtitleLook()).toEqual({ size: 30 });
			writeSubtitleLook({ font: "Georgia, serif" });
			writeSubtitleLook({ size: 22 });
			expect(readSubtitleLook()).toEqual({ size: 22, font: "Georgia, serif" });
		});

		it.each([8, 120])("takes a size of %d", (size) => {
			save(JSON.stringify({ size }));
			expect(readSubtitleLook()).toEqual({ size });
		});

		it.each([
			'{"size":7}',
			'{"size":121}',
			'{"size":"30"}',
			'{"font":""}',
			'{"font":4}',
			"null",
			"not json",
		])("leaves out what it can't use in %s", (saved) => {
			save(saved);
			expect(readSubtitleLook()).toEqual({});
		});
	});

	describe("volume preference", () => {
		it("falls back to the default volume", () => {
			writeDefaultVolume(70);
			expect(readVolumePreference()).toEqual({ volume: 70, preMute: 70 });
		});

		it("unmutes to 100 when the default volume is 0", () => {
			writeDefaultVolume(0);
			expect(readVolumePreference()).toEqual({ volume: 0, preMute: 100 });
		});

		it("prefers the volume chosen this session", () => {
			writeDefaultVolume(70);
			writeVolumePreference({ volume: 30, preMute: 50 });
			expect(readVolumePreference()).toEqual({ volume: 30, preMute: 50 });
		});

		it("drops this session's volume when the default changes", () => {
			writeVolumePreference({ volume: 30, preMute: 50 });
			writeDefaultVolume(90);
			expect(readVolumePreference()).toEqual({ volume: 90, preMute: 90 });
		});

		it("ignores session data that isn't a volume preference", () => {
			writeDefaultVolume(70);
			for (const bad of ["null", "42", "{}", '{"volume":"loud","preMute":50}', "not json"]) {
				sessionStorage.setItem("mvp_volume", bad);
				expect(readVolumePreference()).toEqual({ volume: 70, preMute: 70 });
			}
		});
	});

	describe("hardware decoding", () => {
		it("is on when never set", () => {
			expect(readHwdecEnabled()).toBe(true);
		});

		it("round-trips the setting", () => {
			writeHwdecEnabled(false);
			expect(readHwdecEnabled()).toBe(false);
			writeHwdecEnabled(true);
			expect(readHwdecEnabled()).toBe(true);
		});
	});

	describe("keep playing on the device you control", () => {
		it("is on when never set, and round-trips with an event for each change", () => {
			expect(readHandOff()).toBe(true);
			const listener = vi.fn();
			window.addEventListener(HAND_OFF_EVENT, listener);
			try {
				writeHandOff(false);
				expect(readHandOff()).toBe(false);
				expect(localStorage.getItem("mvp_remote_hand_off")).toBe("off");
				writeHandOff(true);
				expect(readHandOff()).toBe(true);
				expect(localStorage.getItem("mvp_remote_hand_off")).toBe("on");
				expect(listener).toHaveBeenCalledTimes(2);
				expect(HAND_OFF_EVENT).toBe("mvp-remote-hand-off");
			} finally {
				window.removeEventListener(HAND_OFF_EVENT, listener);
			}
		});

		it("is off for anything saved but on", () => {
			localStorage.setItem("mvp_remote_hand_off", "yes");
			expect(readHandOff()).toBe(false);
		});
	});

	describe("stream through this computer", () => {
		it("is off when never set, and round-trips with an event for each change", () => {
			expect(readStreamThrough()).toBe(false);
			const listener = vi.fn();
			window.addEventListener(STREAM_THROUGH_EVENT, listener);
			try {
				writeStreamThrough(true);
				expect(readStreamThrough()).toBe(true);
				expect(localStorage.getItem("mvp_cast_stream_through")).toBe("on");
				writeStreamThrough(false);
				expect(readStreamThrough()).toBe(false);
				expect(localStorage.getItem("mvp_cast_stream_through")).toBe("off");
				expect(listener).toHaveBeenCalledTimes(2);
				expect(STREAM_THROUGH_EVENT).toBe("mvp-cast-stream-through");
			} finally {
				window.removeEventListener(STREAM_THROUGH_EVENT, listener);
			}
		});
	});

	describe("skip intervals", () => {
		it("are 10 seconds each when never set", () => {
			expect(readSkipIntervals()).toEqual({ back: 10, forward: 10 });
		});

		it("round-trips each direction on its own", () => {
			writeSkipInterval("back", 5);
			expect(readSkipIntervals()).toEqual({ back: 5, forward: 10 });
			writeSkipInterval("forward", 30);
			expect(readSkipIntervals()).toEqual({ back: 5, forward: 30 });
		});

		it("ignores lengths Settings doesn't offer", () => {
			writeSkipInterval("forward", 30);
			writeSkipInterval("forward", 7);
			expect(readSkipIntervals().forward).toBe(30);
			for (const bad of ["7", "0", "-10", "ten", ""]) {
				localStorage.setItem("mvp_skip_back", bad);
				expect(readSkipIntervals().back).toBe(10);
			}
		});

		it("fires an event when a length changes", () => {
			const listener = vi.fn();
			window.addEventListener(SKIP_INTERVALS_EVENT, listener);
			writeSkipInterval("back", 15);
			writeSkipInterval("back", 8);
			window.removeEventListener(SKIP_INTERVALS_EVENT, listener);
			expect(listener).toHaveBeenCalledTimes(1);
		});
	});

	describe("sorting groups", () => {
		const WAYS = [
			"provider-reversed",
			"size",
			"size-reversed",
			"name",
			"name-reversed",
			"provider",
		] as const;

		it("starts with the provider's order", () => {
			expect(readGroupSort()).toBe("provider");
		});

		it("keeps the ways there are and nothing else, and says when it changed", () => {
			const listener = vi.fn();
			window.addEventListener(GROUP_SORT_EVENT, listener);
			for (const sort of WAYS) {
				writeGroupSort(sort);
				expect(readGroupSort()).toBe(sort);
			}
			expect(localStorage.getItem("mvp_group_order")).toBe("provider");
			writeGroupSort("random" as GroupSort);
			window.removeEventListener(GROUP_SORT_EVENT, listener);
			expect(readGroupSort()).toBe("provider");
			expect(listener).toHaveBeenCalledTimes(6);
			expect(GROUP_SORT_EVENT).toBe("mvp-group-sort");
		});
	});

	describe("volume leveling", () => {
		it("is off when never set", () => {
			expect(readLeveling()).toBe("off");
		});

		it("keeps the modes there are and nothing else, and says when it changed", () => {
			const listener = vi.fn();
			window.addEventListener(LEVELING_EVENT, listener);
			for (const mode of ["same", "speech", "off"] as const) {
				writeLeveling(mode);
				expect(readLeveling()).toBe(mode);
			}
			writeLeveling("loud" as Leveling);
			window.removeEventListener(LEVELING_EVENT, listener);
			expect(readLeveling()).toBe("off");
			expect(listener).toHaveBeenCalledTimes(3);
			expect(LEVELING_EVENT).toBe("mvp-leveling");
		});
	});

	describe("live rewind", () => {
		it("is 5 minutes, 200 MiB, when never set", () => {
			expect(readLiveRewind()).toEqual({ minutes: 5 });
			expect(readBackBufferMib()).toBe(200);
		});

		it("keeps the lengths Settings offers and nothing else", () => {
			const listener = vi.fn();
			window.addEventListener(LIVE_REWIND_EVENT, listener);
			writeLiveRewind(10);
			writeLiveRewind(3);
			window.removeEventListener(LIVE_REWIND_EVENT, listener);
			expect(listener).toHaveBeenCalledTimes(1);
			expect(LIVE_REWIND_EVENT).toBe("mvp-live-rewind");
			expect(readLiveRewind().minutes).toBe(10);
			expect(readBackBufferMib()).toBe(400);
			writeLiveRewind(1);
			expect(readBackBufferMib()).toBe(40);
		});
	});

	describe("skip segment modes", () => {
		it("show a button for both groups when never set", () => {
			expect(readSkipSegmentModes()).toEqual({ opening: "button", ending: "button" });
		});

		it("round-trips each group on its own", () => {
			writeSkipSegmentMode("opening", "auto");
			expect(readSkipSegmentModes()).toEqual({ opening: "auto", ending: "button" });
			writeSkipSegmentMode("ending", "off");
			expect(readSkipSegmentModes()).toEqual({ opening: "auto", ending: "off" });
		});

		it("ignores modes it doesn't know", () => {
			writeSkipSegmentMode("ending", "auto");
			writeSkipSegmentMode("ending", "always" as SkipSegmentMode);
			expect(readSkipSegmentModes().ending).toBe("auto");
			for (const bad of ["always", "", "AUTO"]) {
				localStorage.setItem("mvp_skip_opening", bad);
				expect(readSkipSegmentModes().opening).toBe("button");
			}
		});

		it("falls back to the button when storage throws", () => {
			const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
				throw new Error("denied");
			});
			try {
				expect(readSkipSegmentModes()).toEqual({ opening: "button", ending: "button" });
			} finally {
				get.mockRestore();
			}
		});

		it("fires an event when a mode changes", () => {
			const listener = vi.fn();
			window.addEventListener(SKIP_SEGMENT_MODES_EVENT, listener);
			writeSkipSegmentMode("opening", "off");
			writeSkipSegmentMode("opening", "never" as SkipSegmentMode);
			window.removeEventListener(SKIP_SEGMENT_MODES_EVENT, listener);
			expect(listener).toHaveBeenCalledTimes(1);
		});
	});
});

describe("player-prefs when storage is unavailable", () => {
	const blocked = () => {
		throw new DOMException("The operation is insecure.", "SecurityError");
	};

	it("falls back to the built-in settings when storage can't be read", () => {
		const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
		try {
			expect(readDefaultVolume()).toBe(100);
			expect(readVolumePreference()).toEqual({ volume: 100, preMute: 100 });
			expect(readHwdecEnabled()).toBe(true);
			expect(readStreamThrough()).toBe(false);
			expect(readHandOff()).toBe(true);
			expect(readSkipIntervals()).toEqual({ back: 10, forward: 10 });
		} finally {
			getItem.mockRestore();
		}
	});

	it("drops changes quietly when storage can't be written", () => {
		const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);
		const listener = vi.fn();
		window.addEventListener(SKIP_INTERVALS_EVENT, listener);
		window.addEventListener(STREAM_THROUGH_EVENT, listener);
		window.addEventListener(HAND_OFF_EVENT, listener);
		try {
			expect(() => {
				writeDefaultVolume(40);
				writeVolumePreference({ volume: 40, preMute: 40 });
				writeHwdecEnabled(false);
				writeStreamThrough(true);
				writeHandOff(false);
				writeSkipInterval("forward", 30);
			}).not.toThrow();
			expect(listener).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener(SKIP_INTERVALS_EVENT, listener);
			window.removeEventListener(STREAM_THROUGH_EVENT, listener);
			window.removeEventListener(HAND_OFF_EVENT, listener);
			setItem.mockRestore();
		}
	});
});
