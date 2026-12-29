// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it } from "vitest";
import { makeDownload } from "@/test/channel-fixtures";
import { downloadChannel, downloadShow } from "./download-channel";

const episode = (n: number) =>
	makeDownload({
		channelId: `e${n}`,
		title: `Harbor Lights S01E0${n} Pilot`,
		kind: "episode",
		destPath: `/dl/${n}.mkv`,
	});

describe("a download that's in no playlist", () => {
	it("plays a movie from its file", () => {
		const rec = makeDownload({
			channelId: "m1",
			title: "Dune S01E01",
			destPath: "/dl/Dune.mkv",
		});
		expect(downloadChannel(rec)).toEqual({
			id: "m1",
			name: "Dune S01E01",
			url: "/dl/Dune.mkv",
			contentType: "movie",
			groupTitle: "Downloads",
			isFavorite: false,
			sources: [],
		});
	});

	it("plays an episode from its file", () => {
		expect(downloadChannel(episode(2))).toMatchObject({
			id: "e2",
			url: "/dl/2.mkv",
			contentType: "series",
			season: 1,
			episode: 2,
		});
		const unnumbered = downloadChannel(makeDownload({ kind: "episode", title: "Pilot" }));
		expect(unnumbered).not.toHaveProperty("season");
	});

	it("names a show after its episodes", () => {
		expect(downloadShow("s1", [episode(1), episode(2)])).toEqual({
			id: "s1",
			name: "Harbor Lights",
			url: "",
			contentType: "series",
			groupTitle: "Downloads",
			isFavorite: false,
			sources: [],
		});
	});
});
