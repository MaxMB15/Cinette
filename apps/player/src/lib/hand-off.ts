// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { isXtreamSeries, seriesTitleOf, titleKey } from "./channels";
import { remoteControlMessage } from "./cinette-destination";
import { resumePoint, type PlaybackDestination, type PlaybackStatus } from "./destination";
import { isSameEpisode } from "./episodes";
import { remotePlaybackItem } from "./library";
import { mpvGetState, mpvStop } from "./tauri";
import type { Channel } from "./types";

/** What played on this device as it started to control another, and where
 *  it got to, in seconds. */
export interface Playing {
	channel: Channel;
	at: number;
}

/** The states in which an item is still on, so it can go on elsewhere. */
const ON: ReadonlySet<PlaybackStatus> = new Set(["opening", "playing", "paused", "buffering"]);

/**
 * Stops what this device plays, and gives it with where it got to, or null
 * when nothing plays. `channel` is the one the player page has open, or had
 * when it closed. `player` is the open page's player, whose state is read
 * before anything waits, as the page stops it for a link itself. With the
 * page closed, mpv may still play the page's last channel, and it's
 * stopped here.
 */
export const takePlaying = async (
	channel: Channel | null,
	player: PlaybackDestination | null,
	now: number
): Promise<Playing | null> => {
	if (player) {
		const state = player.getState();
		return channel && ON.has(state.status)
			? { channel, at: resumePoint(state, player.capabilities, now) }
			: null;
	}
	const mpv = await mpvGetState();
	if (!mpv.currentUrl) return null;
	await mpvStop();
	return channel && { channel, at: mpv.duration > 0 ? mpv.position : 0 };
};

/**
 * The item in another device's library, `channels`, that is the same as
 * `channel` from this one. Two libraries share no ids, so it goes by title:
 * an episode by its show's title, season and number, anything else by its
 * name and kind. `episodesOf` loads an Xtream series' episodes, which its
 * provider lists apart.
 */
export const findSameItem = async (
	channel: Channel,
	channels: Channel[],
	episodesOf: (seriesId: string) => Promise<Channel[]>
): Promise<Channel | null> => {
	if (channel.season != null && channel.episode != null) {
		const show = titleKey(seriesTitleOf(channel));
		const shows = channels.filter((c) => titleKey(seriesTitleOf(c)) === show);
		const listed = shows.find((c) => isSameEpisode(channel, c));
		if (listed) return listed;
		for (const series of shows.filter(isXtreamSeries)) {
			// A series whose episodes won't load is passed over.
			const found = await episodesOf(series.id).then(
				(episodes) => episodes.find((c) => isSameEpisode(channel, c)),
				() => undefined
			);
			if (found) return found;
		}
		return null;
	}
	const name = titleKey(channel.name);
	return (
		channels.find((c) => c.contentType === channel.contentType && titleKey(c.name) === name) ??
		null
	);
};

/** The device that takes over what played here. */
export interface Taker {
	name: string;
	/** Its whole library. */
	channels: () => Promise<Channel[]>;
	/** The episodes of its Xtream series `seriesId`. */
	episodesOf: (seriesId: string) => Promise<Channel[]>;
	destination: Pick<PlaybackDestination, "load">;
}

/** Plays `playing` on `taker`, from where it got to here. Resolves to why it
 *  couldn't, or null once it plays there. */
export const playThere = async ({ channel, at }: Playing, taker: Taker): Promise<string | null> => {
	const found = await taker
		.channels()
		.then((all) => findSameItem(channel, all, taker.episodesOf))
		.catch(() => undefined);
	if (!found) return `Couldn't find ${channel.name} on ${taker.name}.`;
	return taker.destination
		.load(remotePlaybackItem(found, found.name), { startAt: at > 0 ? at : undefined })
		.then(
			() => null,
			(e: unknown) => `Couldn't play ${channel.name}. ${remoteControlMessage(taker.name, e)}`
		);
};
