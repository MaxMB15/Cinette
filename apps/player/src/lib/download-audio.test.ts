// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { beforeEach, describe, expect, it } from "vitest";
import {
	chooseTrack,
	downloadTrackName,
	missingAudioText,
	playingTracks,
	readDownloadLanguage,
	suggestedTrack,
} from "./download-audio";
import type { DownloadTrack, MpvTrack } from "./types";

const track = (language: string | null, extra: Partial<DownloadTrack> = {}): DownloadTrack => ({
	language,
	title: null,
	codec: "ac3",
	layout: "5.1(side)",
	default: false,
	...extra,
});

beforeEach(() => localStorage.clear());

describe("downloadTrackName", () => {
	it("names the language and the layout the way the player does", () => {
		expect(downloadTrackName(track("eng"), 0)).toBe("English 5.1");
		expect(downloadTrackName(track("dut", { layout: "stereo" }), 1)).toBe("Dutch Stereo");
		expect(downloadTrackName(track("dut", { layout: "2 channels" }), 1)).toBe(
			"Dutch 2 channels"
		);
	});

	it("falls back to the title and then to the place", () => {
		expect(downloadTrackName(track(null, { title: "Director", layout: null }), 0)).toBe(
			"Director"
		);
		expect(downloadTrackName(track(null, { layout: "mono" }), 1)).toBe("Track 2 Mono");
	});
});

describe("suggestedTrack", () => {
	const tracks = [track("fra"), track("eng", { default: true }), track("dut")];

	it("offers the language chosen last time, whichever tag it goes by", () => {
		expect(suggestedTrack(tracks, "nld")).toBe(2);
		expect(suggestedTrack(tracks, "fre")).toBe(0);
		expect(suggestedTrack([track("eng"), track("not a tag")], "not a tag")).toBe(1);
	});

	it("offers the main track otherwise, or the first", () => {
		expect(suggestedTrack(tracks, null)).toBe(1);
		expect(suggestedTrack(tracks, "deu")).toBe(1);
		expect(suggestedTrack([track(null), track(null)], "deu")).toBe(0);
		expect(suggestedTrack([track("not a tag"), track("eng")], "eng")).toBe(1);
	});
});

describe("chooseTrack", () => {
	it("remembers a language the user picked out of several", () => {
		expect(chooseTrack([track("eng"), track("dut")], 1)).toEqual({
			language: "dut",
			track: 1,
			of: 2,
		});
		expect(readDownloadLanguage()).toBe("dut");
	});

	it("remembers nothing when there was no choice, or no language", () => {
		chooseTrack([track("eng")], 0);
		chooseTrack([track(null), track("eng")], 0);
		expect(readDownloadLanguage()).toBeNull();
	});
});

describe("playingTracks", () => {
	it("lists the audio of the stream mpv plays", () => {
		const playing = (extra: Partial<MpvTrack>): MpvTrack => ({
			id: 1,
			type: "audio",
			title: null,
			lang: "en",
			codec: "eac3",
			default: true,
			selected: true,
			external: false,
			channels: 6,
			...extra,
		});
		expect(
			playingTracks([
				playing({ type: "video" }),
				playing({}),
				playing({ external: true }),
				playing({ title: "Commentary", codec: null, channels: 3, default: false }),
			])
		).toEqual([
			{ language: "en", title: null, codec: "eac3", layout: "5.1", default: true },
			{ language: "en", title: "Commentary", codec: "", layout: null, default: false },
		]);
	});
});

describe("missingAudioText", () => {
	it("says what's missing and what's there instead", () => {
		expect(missingAudioText({ wanted: "nld", kept: "eng" })).toBe(
			"No Dutch audio, kept English"
		);
	});

	it("doesn't claim what it doesn't know", () => {
		expect(missingAudioText({ wanted: "nld", kept: null })).toBe("May not have Dutch audio");
		expect(missingAudioText({ wanted: null, kept: "eng" })).toBe(
			"May not be the audio you chose, kept English"
		);
		expect(missingAudioText({ wanted: null, kept: null })).toBe(
			"May not be the audio you chose"
		);
	});
});
