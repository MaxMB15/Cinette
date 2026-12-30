// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { isXtreamSeries, seriesTitleOf, titleKey } from "./channels";
import { remoteControlMessage } from "./cinette-destination";
import { resumePoint, type PlaybackDestination, type PlaybackStatus } from "./destination";
import { isSameEpisode } from "./episodes";
import { libraryOf, remotePlaybackItem, type Source } from "./library";
import { getMountedPlayer, waitForMountedPlayer } from "./remote-target";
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

/** A library to find an item in. */
interface Items {
	/** Everything in it. */
	channels: () => Promise<Channel[]>;
	/** The episodes of its Xtream series `seriesId`. */
	episodesOf: (seriesId: string) => Promise<Channel[]>;
	/** What it has under `channel`'s title, also in the groups its viewer hides. */
	titled: (channel: Channel) => Promise<Channel[]>;
}

/** The library of `source` to find an item in, whose lists `channels` loads. */
export const itemsOf = (source: Source, channels: Items["channels"]): Items => {
	const library = libraryOf(source);
	return {
		channels,
		// Asked of the device each time, so it knows the episode it's asked to play.
		episodesOf: (seriesId) => library.getXtreamSeriesEpisodes(seriesId),
		titled: (channel) =>
			library.getHistoryChannels(
				channel.contentType,
				channel.id,
				channel.contentType === "series" ? seriesTitleOf(channel) : channel.name
			),
	};
};

/** The same item as `channel` in `items`, or null. The lists leave out the
 *  hidden groups, so those are only asked for when the lists don't have it. */
const findIn = async (channel: Channel, items: Items): Promise<Channel | null> =>
	(await findSameItem(channel, await items.channels(), items.episodesOf)) ??
	// A device with an older Cinette can't say.
	items.titled(channel).then(
		(titled) => findSameItem(channel, titled, items.episodesOf),
		() => null
	);

/** The device that takes over what played here. */
export interface Taker extends Items {
	name: string;
	destination: Pick<PlaybackDestination, "load">;
}

/** Plays `playing` on `taker`, from where it got to here. Resolves to why it
 *  couldn't, or null once it plays there. */
export const playThere = async ({ channel, at }: Playing, taker: Taker): Promise<string | null> => {
	const found = await findIn(channel, taker).catch(() => undefined);
	if (!found) return `Couldn't find ${channel.name} on ${taker.name}.`;
	return taker.destination
		.load(remotePlaybackItem(found, found.name), { startAt: at > 0 ? at : undefined })
		.then(
			() => null,
			(e: unknown) => `Couldn't play ${channel.name}. ${remoteControlMessage(taker.name, e)}`
		);
};

/** An item of this device's library, with its Xtream series' episodes, for
 *  the player's list. */
export interface Own {
	channel: Channel;
	episodes?: Channel[];
}

/** The item in this device's library that is the same as `channel` from the
 *  device it controls, or null where it has none to play. */
export const findOwn = async (channel: Channel, own: Items): Promise<Own | null> => {
	let episodes: Channel[] | undefined;
	const found = await findIn(channel, {
		...own,
		episodesOf: async (seriesId) => {
			episodes = await own.episodesOf(seriesId);
			return episodes;
		},
	});
	return found && { channel: found, episodes };
};

/** How long the other device has to let go of what it plays. One that its
 *  system stopped from running never answers. */
export const LET_GO_WITHIN_MS = 3_000;

/**
 * Plays `own` here from `at` seconds, in place of the device `there`, whose
 * session `leave` ends. That device stops it first, since many accounts allow
 * one connection at a time. `openPlayer` opens the player page when it isn't.
 */
export const playHere = async (
	{ channel, episodes }: Own,
	at: number,
	there: Pick<PlaybackDestination, "stop">,
	leave: () => void,
	openPlayer: () => void
): Promise<void> => {
	const late = new Promise((resolve) => setTimeout(resolve, LET_GO_WITHIN_MS));
	await Promise.race([there.stop().catch(() => {}), late]);
	leave();
	if (!getMountedPlayer()) openPlayer();
	const player = await waitForMountedPlayer();
	// The player says why it couldn't.
	await player
		.load({ kind: "local", channel, episodes }, { startAt: at > 0 ? at : undefined })
		.catch(() => {});
};
