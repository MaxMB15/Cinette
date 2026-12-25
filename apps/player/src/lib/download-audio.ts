// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { CHANNEL_LAYOUTS, trackName } from "@/lib/playback-options";
import { readStorage, writeStorage } from "@/lib/storage";
import { languageName } from "@/lib/subtitle-style";
import type { AudioChoice, DownloadTrack, MissingAudio, MpvTrack } from "@/lib/types";

/** The language of the last download that had more than one. */
const LANGUAGE_KEY = "mvp_download_language";
export const readDownloadLanguage = (): string | null => readStorage(LANGUAGE_KEY);

/** One tag for a language, since files say "nl", "nld" or "dut" for the same one. */
const languageOf = (tag: string | null): string | null => {
	try {
		// No tag throws, just as one that means nothing does.
		return new Intl.Locale(tag as string).language;
	} catch {
		return tag;
	}
};

/** The tracks mpv plays, for downloading what's in the player without asking the provider. */
export const playingTracks = (tracks: readonly MpvTrack[]): DownloadTrack[] =>
	tracks
		.filter((track) => track.type === "audio" && !track.external)
		.map(({ lang, title, codec, channels, default: main }) => ({
			language: lang,
			title,
			codec: codec ?? "",
			layout: CHANNEL_LAYOUTS[channels ?? 0] ?? null,
			default: main,
		}));

/** What a track is called, as in the player: "English 5.1", or "Track 2" without a language. */
export const downloadTrackName = (
	{ language, title, layout }: DownloadTrack,
	place: number
): string => {
	// ffmpeg says "stereo" or "5.1(side)".
	const plain = layout?.replace(/\(.*/, "").replace(/^[a-z]/, (letter) => letter.toUpperCase());
	return trackName({ id: place + 1, lang: language, title }, plain);
};

/** The track to offer first: one in the language chosen last time, or else the main one. */
export const suggestedTrack = (tracks: readonly DownloadTrack[], last: string | null): number => {
	const wanted = languageOf(last);
	const inLanguage = wanted
		? tracks.findIndex((track) => languageOf(track.language) === wanted)
		: -1;
	if (inLanguage >= 0) return inLanguage;
	return Math.max(
		tracks.findIndex((track) => track.default),
		0
	);
};

/** The user's pick, for this download and the other episodes with it. */
export const chooseTrack = (tracks: readonly DownloadTrack[], track: number): AudioChoice => {
	const { language } = tracks[track];
	if (language && tracks.length > 1) writeStorage(LANGUAGE_KEY, language);
	return { language, track, of: tracks.length };
};

/** Why a download has other audio than the user chose. */
export const missingAudioText = ({ wanted, kept }: MissingAudio): string => {
	const has = kept ? `, kept ${languageName(kept)}` : "";
	if (!wanted) return `May not be the audio you chose${has}`;
	// Without a kept language nobody checked, or the tracks don't say.
	return kept
		? `No ${languageName(wanted)} audio${has}`
		: `May not have ${languageName(wanted)} audio`;
};
