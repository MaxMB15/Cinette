// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { seriesTitleOf } from "./channels";
import { parseSeasonEpisode } from "./episodes";
import type { Channel, DownloadRecord } from "./types";

const downloaded = { groupTitle: "Downloads", isFavorite: false, sources: [] };

/**
 * A channel for a downloaded movie or episode that's in no playlist any more,
 * so its file can still be played and deleted.
 */
export const downloadChannel = (rec: DownloadRecord): Channel => ({
	...downloaded,
	id: rec.channelId,
	name: rec.title,
	url: rec.destPath,
	contentType: rec.kind === "movie" ? "movie" : "series",
	...(rec.kind === "episode" && parseSeasonEpisode(rec.title)),
});

/** The same for the show of downloaded episodes. `episodes` has at least one. */
export const downloadShow = (id: string, episodes: DownloadRecord[]): Channel => ({
	...downloaded,
	id,
	name: seriesTitleOf({ name: episodes[0].title }),
	url: "",
	contentType: "series",
});
