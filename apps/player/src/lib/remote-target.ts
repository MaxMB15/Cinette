// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/**
 * This device as a remote-control target: carrying out the commands other
 * Cinette devices send, and describing what plays for them.
 *
 * The Rust side has already checked each command against the last state it
 * sent (the item, the numbers, the capabilities), so these helpers only
 * carry it out.
 */

import type {
	PlaybackCapabilities,
	PlaybackDestination,
	PlaybackError,
	PlaybackState,
} from "@/lib/destination";
import { channelSources } from "@/lib/sources";
import type { Channel, SubtitleCue } from "@/lib/types";

/** A command from a controller, as `remote://command` carries it. */
export type RemoteCommand =
	| { action: "load"; itemId: string; startAt?: number; source?: number }
	| { action: "play"; itemId: string }
	| { action: "pause"; itemId: string }
	| { action: "seek"; itemId: string; to?: number; by?: number }
	| { action: "volume"; value: number }
	| { action: "subtitle"; itemId: string; trackId: string | null }
	| { action: "audio"; itemId: string; trackId: string }
	| {
			action: "externalSubtitle";
			itemId: string;
			/** Part 0 starts them again, and the `last` part shows them. */
			part: number;
			last: boolean;
			cues: SubtitleCue[];
			/** In seconds. A positive delay shows each cue later. */
			delay: number;
	  }
	| { action: "stop" };

/** What the player answers, for `remote_finish_command`. */
export type CommandOutcome = "ok" | "staleItem" | "unsupported" | "notFound" | "failed";

/** The player's state as `remote_set_state` takes it. */
export interface RemotePlayerState {
	status: PlaybackState["status"];
	item: {
		id: string;
		name: string;
		contentType: Channel["contentType"];
		group: string;
		logoUrl: string | null;
		seriesTitle: string | null;
		season: number | null;
		episode: number | null;
		/** The hosts it streams from. Rust only uses them to drop a logo on
		 *  the same site; they never go to a controller. */
		streamHosts: string[];
		/** Which of its sources plays, counted from 0. */
		source: number;
	} | null;
	position: number;
	duration: number;
	volume: number | null;
	subtitles: PlaybackState["subtitles"];
	subtitleId: string | null;
	audio: PlaybackState["audio"];
	audioId: string | null;
	capabilities: {
		pause: boolean;
		seek: boolean;
		volume: boolean;
		subtitles: boolean;
		audioTracks: boolean;
		resumeAt: boolean;
		/** Shows the subtitles a controller sends. */
		externalSubtitles: boolean;
	};
	error: PlaybackError["code"] | null;
}

/**
 * The state controllers see. `now` is `performance.now()`, so a playing
 * position moves on by the time since it was read.
 */
export const remotePlayerState = (
	state: PlaybackState,
	channel: Channel | null,
	capabilities: PlaybackCapabilities,
	now: number
): RemotePlayerState => {
	const moving = state.status === "playing";
	const position = moving
		? state.position + Math.max(0, now - state.positionAt) / 1000
		: state.position;
	return {
		status: state.status,
		item:
			channel && state.item
				? {
						id: channel.id,
						name: channel.name,
						contentType: channel.contentType,
						group: channel.groupTitle,
						logoUrl: channel.logoUrl ?? null,
						seriesTitle: channel.seriesTitle ?? null,
						season: channel.season ?? null,
						episode: channel.episode ?? null,
						streamHosts: hostsOf([channel.url, ...channel.sources]),
						source: Math.max(0, channelSources(channel).indexOf(channel.url)),
					}
				: null,
		position,
		duration: state.duration,
		volume: capabilities.volume === "absolute" ? state.volume : null,
		subtitles: state.subtitles,
		subtitleId: state.subtitleId,
		audio: state.audio,
		audioId: state.audioId,
		capabilities: {
			pause: capabilities.pause,
			seek: capabilities.seek,
			volume: capabilities.volume === "absolute",
			subtitles: capabilities.subtitles === "select",
			audioTracks: capabilities.audioTracks,
			resumeAt: capabilities.resumeAt,
			externalSubtitles: capabilities.externalSubtitles,
		},
		// Only the code: the player's message can hold a stream's address.
		error: state.error?.code ?? null,
	};
};

/** What a player sends when it closes: nothing playing, nothing to do. */
export const IDLE_REMOTE_STATE: RemotePlayerState = {
	status: "idle",
	item: null,
	position: 0,
	duration: 0,
	volume: null,
	subtitles: [],
	subtitleId: null,
	audio: [],
	audioId: null,
	capabilities: {
		pause: false,
		seek: false,
		volume: false,
		subtitles: false,
		audioTracks: false,
		resumeAt: false,
		externalSubtitles: false,
	},
	error: null,
};

/** The hosts of `urls`, leaving out what isn't a URL. */
const hostsOf = (urls: string[]): string[] =>
	urls.flatMap((url) => {
		try {
			const { hostname } = new URL(url);
			return hostname ? [hostname.toLowerCase()] : [];
		} catch {
			return [];
		}
	});

/** What carrying out a command needs. */
export interface CommandTarget {
	/** The mounted player's destination, or null when no player is open. */
	player: PlaybackDestination | null;
	/** With no player open, mpv as it plays on, where a controller follows
	 *  it. Every command but a load acts on it then. */
	playingOn?: PlaybackDestination | null;
	/** This device's channel with this id, if it has one. */
	findChannel: (id: string) => Channel | undefined;
	/** Every source of `channel`, as the player lists them, which a load
	 *  counts its source in. Only the channel's own where it's not given. */
	sourcesOf?: (channel: Channel) => string[];
	/** The series of the episode a load brought, for the player's list. */
	episodes?: Channel[];
	/** Opens the player page when none is open. */
	openPlayer: () => void;
	/** The player's destination once the page has opened, or one whose
	 *  load fails if it didn't in time. */
	waitForPlayer: () => Promise<Pick<PlaybackDestination, "load">>;
	/** Stops mpv when no player page is open. Leaving the page with Back
	 *  keeps it playing. */
	stopWithoutPlayer: () => Promise<void>;
}

const outcomeOf = async (run: () => Promise<void>): Promise<CommandOutcome> => {
	try {
		await run();
		return "ok";
	} catch (e) {
		return (e as { code?: string } | null)?.code === "unsupported" ? "unsupported" : "failed";
	}
};

/** The parts of the subtitles a controller sends, up to the last one. */
let incoming: { next: number; cues: SubtitleCue[] } | null = null;

/** Takes one part of the subtitles a controller sends, and shows them on
 *  `player` with the last one. */
const takeSubtitlePart = (
	player: PlaybackDestination,
	command: Extract<RemoteCommand, { action: "externalSubtitle" }>
): CommandOutcome => {
	if (!player.setExternalSubtitle) return "unsupported";
	// A part that doesn't follow the last one means one went missing.
	const before = command.part === 0 ? [] : incoming?.next === command.part ? incoming.cues : null;
	if (before === null) return "failed";
	const cues = before.concat(command.cues);
	incoming = command.last ? null : { next: command.part + 1, cues };
	if (command.last)
		player.setExternalSubtitle(
			cues.length > 0 ? { cues, delay: command.delay, name: "", language: null } : null
		);
	return "ok";
};

/** Carries out one command on this device's player. */
export const applyRemoteCommand = async (
	command: RemoteCommand,
	target: CommandTarget
): Promise<CommandOutcome> => {
	// With no player open, mpv may still play what the last one had.
	const player = target.player ?? target.playingOn;
	if (command.action === "load") {
		const found = target.findChannel(command.itemId);
		const sources = found && (target.sourcesOf ?? channelSources)(found);
		const url = sources?.[command.source ?? 0];
		if (!found || !url) return "notFound";
		const channel = url === found.url ? found : { ...found, url, sourceList: sources };
		// The open page plays it, so it goes in this device's history and
		// starts where the controller asked.
		let destination: Pick<PlaybackDestination, "load"> | null = target.player;
		if (!destination) {
			target.openPlayer();
			destination = await target.waitForPlayer();
		}
		const opened = destination;
		const startAt = command.startAt;
		const episodes = target.episodes;
		return outcomeOf(() => opened.load({ kind: "local", channel, episodes }, { startAt }));
	}
	if (command.action === "stop") {
		// mpv can play on after its page closed, so stop it either way.
		return outcomeOf(() => (player ? player.stop() : target.stopWithoutPlayer()));
	}
	if (!player) return "failed";
	if (command.action !== "volume" && player.getState().item?.ref !== command.itemId)
		return "staleItem";
	switch (command.action) {
		case "play":
			return outcomeOf(() => player.play());
		case "pause":
			return outcomeOf(() => player.pause());
		case "seek": {
			const state = player.getState();
			// A relative seek counts from where the player is now.
			const elapsed =
				state.status === "playing"
					? Math.max(0, performance.now() - state.positionAt) / 1000
					: 0;
			const to = command.to ?? state.position + elapsed + (command.by ?? 0);
			const end = state.duration > 0 ? state.duration : Number.POSITIVE_INFINITY;
			return outcomeOf(() => player.seek(Math.min(Math.max(0, to), end)));
		}
		case "volume":
			return outcomeOf(() => player.setVolume(command.value));
		case "subtitle":
			return outcomeOf(() => player.selectSubtitle(command.trackId));
		case "audio":
			return outcomeOf(() => player.selectAudio(command.trackId));
		case "externalSubtitle":
			return takeSubtitlePart(player, command);
	}
};

let mountedPlayer: PlaybackDestination | null = null;

/** What the pages that open next resolve, for whoever waits for one. */
let next: {
	opened: Promise<PlaybackDestination>;
	resolve: (p: PlaybackDestination) => void;
} | null = null;

/** The player page registers its destination while it's open. */
export const setMountedPlayer = (player: PlaybackDestination | null): void => {
	mountedPlayer = player;
	if (player && next) {
		next.resolve(player);
		next = null;
	}
};

/** How long a page that's opening has to register its player. */
export const PLAYER_OPENS_WITHIN_MS = 5_000;

/** Stands in for a player page that didn't open: nothing loads. */
const noPlayer: Pick<PlaybackDestination, "load"> = {
	load: () => Promise.reject(new Error()),
};

/** The player's destination as soon as a page registers one, or after
 *  {@link PLAYER_OPENS_WITHIN_MS} one that loads nothing. */
export const waitForMountedPlayer = (): Promise<Pick<PlaybackDestination, "load">> => {
	if (mountedPlayer) return Promise.resolve(mountedPlayer);
	if (!next) {
		let resolve: (p: PlaybackDestination) => void = () => {};
		const opened = new Promise<PlaybackDestination>((r) => (resolve = r));
		next = { opened, resolve };
	}
	const late = new Promise<typeof noPlayer>((r) =>
		setTimeout(() => r(noPlayer), PLAYER_OPENS_WITHIN_MS)
	);
	return Promise.race([next.opened, late]);
};

/** The open player's destination, or null. */
export const getMountedPlayer = (): PlaybackDestination | null => mountedPlayer;
