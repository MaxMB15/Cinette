// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/**
 * Another Cinette device as a {@link PlaybackDestination}. It plays items
 * from its own catalog, known here only by their ids, with its own mpv, so
 * every format plays there. Its state comes from the `remote://state`
 * messages the Rust side passes on, newest first already.
 */

import type {
	ExternalSubtitle,
	PlaybackCapabilities,
	PlaybackDestination,
	PlaybackError,
	PlaybackItem,
	PlaybackState,
	PlaybackStatus,
	Track,
} from "@/lib/destination";
import { UnsupportedError } from "@/lib/destination";
import type { RemoteCommand } from "@/lib/remote-target";
import type { Channel, SubtitleCue } from "@/lib/types";

/** Catalog items asked for in one page. */
export const CATALOG_PAGE = 100;

/** One item of the other device's catalog. */
export interface CatalogItem {
	id: string;
	name: string;
	contentType: string;
	group: string;
	logo?: string;
	seriesTitle?: string;
	season?: number;
	episode?: number;
	nowPlaying?: string;
	/** For an episode, its series' id, as `catalog.episodes` takes it. Older
	 *  targets leave it out. */
	seriesId?: string;
	/** In a state, which of its sources plays, counted from 0. Older
	 *  targets leave it out. */
	source?: number;
}

/** `item`, to play on the device whose catalog it's from. */
export const remoteItem = (item: CatalogItem): PlaybackItem => ({
	kind: "remote",
	itemId: item.id,
	title: item.name,
	seriesId: item.seriesId,
});

/** The other device's state, as its player reports it. */
export interface RemoteSnapshot {
	status: PlaybackStatus;
	item: CatalogItem | null;
	position: number;
	duration: number;
	volume: number | null;
	subtitles: Track[];
	subtitleId: string | null;
	audio: Track[];
	audioId: string | null;
	capabilities: {
		pause: boolean;
		seek: boolean;
		volume: boolean;
		subtitles: boolean;
		audioTracks: boolean;
		resumeAt: boolean;
		/** Shows the subtitles this device sends; false from older ones. */
		externalSubtitles: boolean;
	};
	/** A playback error's code; one from a newer Cinette reads as "unknown". */
	error: string | null;
}

/** Where the connection to the other device stands. */
export type LinkPhase =
	| { phase: "connecting" }
	| {
			phase: "verifying";
			code: string;
			name: string;
			/** What the other device offers besides control, like "providers". */
			features?: string[];
	  }
	| { phase: "pending"; expiresInMs: number }
	| { phase: "connected" }
	| { phase: "reconnecting"; attempt: number }
	| { phase: "closed"; reason: LinkEnded };

/** Why a connection ended: the other device's reason, or one of these. */
export type LinkEnded = { target: string } | "unreachable" | "lost" | "left";

/** The content types besides live, which is what anything else shows as. */
const contentTypes: readonly Channel["contentType"][] = ["movie", "series", "recording"];

const contentTypeOf = (t: string): Channel["contentType"] =>
	contentTypes.find((known) => known === t) ?? "live";

/** The error codes besides failed, which is what anything else shows as. */
const errorCodes: readonly PlaybackError["code"][] = ["openFailed", "loadFailed", "refused"];

const errorCodeOf = (code: string): PlaybackError["code"] =>
	errorCodes.find((known) => known === code) ?? "failed";

/** The other device's state in the destination's terms. `at` is
 *  `performance.now()` when it arrived. */
export const remotePlaybackState = (
	snapshot: RemoteSnapshot,
	connection: PlaybackState["connection"],
	at: number
): PlaybackState => {
	const error: PlaybackError | null = snapshot.error
		? { code: errorCodeOf(snapshot.error) }
		: null;
	return {
		status: snapshot.status,
		item: snapshot.item
			? {
					title: snapshot.item.name,
					contentType: contentTypeOf(snapshot.item.contentType),
					ref: snapshot.item.id,
					...(snapshot.item.seriesId ? { seriesId: snapshot.item.seriesId } : {}),
					...(snapshot.item.source ? { source: snapshot.item.source } : {}),
				}
			: null,
		position: snapshot.position,
		positionAt: at,
		duration: snapshot.duration,
		volume: snapshot.volume ?? 0,
		subtitles: snapshot.subtitles,
		subtitleId: snapshot.subtitleId,
		audio: snapshot.audio,
		audioId: snapshot.audioId,
		connection,
		error,
	};
};

/** How a connection in this phase shows in the player. */
export const connectionOf = (phase: LinkPhase): PlaybackState["connection"] => {
	switch (phase.phase) {
		case "connected":
			return "connected";
		case "closed":
			return "lost";
		default:
			return "reconnecting";
	}
};

/** What the other device's player can do now. */
export const remoteCapabilities = (snapshot: RemoteSnapshot): PlaybackCapabilities => ({
	seek: snapshot.capabilities.seek,
	pause: snapshot.capabilities.pause,
	volume: snapshot.capabilities.volume ? "absolute" : "none",
	subtitles: snapshot.capabilities.subtitles ? "select" : "none",
	externalSubtitles: snapshot.capabilities.externalSubtitles,
	audioTracks: snapshot.capabilities.audioTracks,
	resumeAt: snapshot.capabilities.resumeAt,
	catalog: true,
});

const nothingPlaying: RemoteSnapshot = {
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

/** Sends one command, resolving once the other device carried it out, with
 *  its state version then. */
export type SendCommand = (command: RemoteCommand) => Promise<unknown>;

/** The other device's state, with the version that orders it. */
export interface VersionedSnapshot {
	epoch: string;
	version: number;
	state: RemoteSnapshot;
}

/** A command the other device, or the link to it, turned down. `code` is
 *  the protocol's, like `stale_item`, or the link's own, which start with
 *  `link_`: `link_not_connected`, `link_timed_out` or `link_busy`. */
export class RemoteCommandError extends Error {
	readonly code: string;
	/** The command's action, or undefined for a call on the library. */
	readonly action?: RemoteCommand["action"];
	constructor(code: string, action?: RemoteCommand["action"]) {
		super(`The other device didn't carry it out: ${code}`);
		this.name = "RemoteCommandError";
		this.code = code;
		this.action = action;
	}
}

/** What to say when a command to `name`, or a call on its library, failed.
 *  Only a link that isn't up means the device couldn't be reached; it
 *  answered every other code. */
export const remoteControlMessage = (name: string, error: unknown): string => {
	if (error instanceof UnsupportedError) return `${name} can't do that right now.`;
	const refused = error instanceof RemoteCommandError ? error : null;
	switch (refused?.code) {
		case "link_not_connected":
			return `Couldn't reach ${name}.`;
		case "link_timed_out":
			return `${name} didn't respond.`;
		case "link_busy":
		case "rate_limited":
			return `Too many commands went to ${name} at once. Try again in a moment.`;
		case "not_found":
			// Only a load names an item. The rest name a track of what plays.
			return refused.action === "load"
				? `That isn't in the library on ${name}.`
				: `${name} doesn't have that track anymore.`;
		case "stale_item":
			return `${name} isn't playing that anymore.`;
		case "failed":
			return refused.action
				? `The player on ${name} had a problem.`
				: `Something went wrong on ${name}.`;
		default:
			return `${name} couldn't do that.`;
	}
};

/** What a rejected command becomes: the destination's own error for what
 *  isn't supported there, and a {@link RemoteCommandError} for the rest.
 *  `action` is the command's, left out for a call on the library. */
export const commandError = (e: unknown, action?: RemoteCommand["action"]): Error => {
	const code = typeof e === "string" ? e : "unknown";
	return code === "unsupported"
		? new UnsupportedError("That on the other device")
		: new RemoteCommandError(code, action);
};

/** The least time between two volumes sent to the other device. A slider
 *  sets one for every step it moves, faster than the other device takes
 *  commands. */
export const VOLUME_GAP_MS = 100;

/** The most bytes of cues one `externalSubtitle` command carries. A
 *  message holds at most 65,519, which leaves room for the rest. */
export const SUBTITLE_PART_BYTES = 48_000;

const encoder = new TextEncoder();

/** `cues` in parts of at most {@link SUBTITLE_PART_BYTES} bytes of JSON
 *  each, in order. A bigger cue goes in a part alone, and no cues make one
 *  empty part. */
export const subtitleParts = (cues: SubtitleCue[]): SubtitleCue[][] => {
	const parts: SubtitleCue[][] = [[]];
	let size = 0;
	for (const cue of cues) {
		// With the comma before it.
		const bytes = encoder.encode(JSON.stringify(cue)).length + 1;
		const part = parts[parts.length - 1];
		if (part.length > 0 && size + bytes > SUBTITLE_PART_BYTES) {
			parts.push([cue]);
			size = bytes;
		} else {
			part.push(cue);
			size += bytes;
		}
	}
	return parts;
};

/** The least time, for each part, between two sets of subtitles sent to
 *  the other device. Moving the delay sends them all again, and this leaves
 *  room in its rate limit for other commands. */
export const SUBTITLE_GAP_MS = 100;

/** A destination for another Cinette device, and the way to feed it. */
export interface CinetteDestination extends PlaybackDestination {
	/** A newer state from the other device. */
	receive(snapshot: VersionedSnapshot, at: number): void;
	/** The connection moved on. */
	setPhase(phase: LinkPhase): void;
}

/**
 * The destination for the device `deviceId`, called `name`. Commands go
 * out through `send`. A command about the item playing names it, so the
 * other device refuses it if the item changed meanwhile.
 */
export const createCinetteDestination = (
	deviceId: string,
	name: string,
	send: SendCommand
): CinetteDestination => {
	let snapshot = nothingPlaying;
	let capabilities = remoteCapabilities(snapshot);
	// Not connected yet.
	let connection: PlaybackState["connection"] = "reconnecting";
	let arrived = 0;
	// The version of the newest state received.
	let seen = -1;
	let state = remotePlaybackState(snapshot, connection, arrived);
	const listeners = new Set<(state: PlaybackState) => void>();
	const publish = () => {
		state = remotePlaybackState(snapshot, connection, arrived);
		for (const listener of listeners) listener(state);
	};
	const sent = async (command: RemoteCommand): Promise<unknown> => {
		try {
			return await send(command);
		} catch (e) {
			throw commandError(e, command.action);
		}
	};
	const current = (): string => {
		const id = snapshot.item?.id;
		if (id === undefined) throw new UnsupportedError("Controlling nothing");
		return id;
	};
	const run = async (command: () => RemoteCommand): Promise<void> => {
		await sent(command());
	};
	// One volume goes out at a time, at most one every VOLUME_GAP_MS. Only the
	// newest one set meanwhile goes next, and the ones it replaced resolve
	// without being sent.
	let volumeTurn: Promise<unknown> = Promise.resolve();
	let newestVolume = {};
	const setVolume = async (volume: number): Promise<void> => {
		const mine = {};
		newestVolume = mine;
		await volumeTurn;
		if (newestVolume !== mine) return;
		const done = run(() => ({ action: "volume", value: Math.round(volume) }));
		const gap = new Promise((resolve) => setTimeout(resolve, VOLUME_GAP_MS));
		volumeTurn = Promise.allSettled([done, gap]);
		await done;
	};
	// One set of subtitles goes out at a time, then waits SUBTITLE_GAP_MS for
	// each of its parts. Only the newest one set meanwhile goes next, and a
	// newer one stops the one going out at its next part.
	let subtitleTurn: Promise<unknown> = Promise.resolve();
	let newestSubtitle: ExternalSubtitle | null = null;
	const sendSubtitle = async (subtitle: ExternalSubtitle | null, parts: SubtitleCue[][]) => {
		const itemId = current();
		const delay = subtitle?.delay ?? 0;
		for (const [part, cues] of parts.entries()) {
			if (newestSubtitle !== subtitle) return;
			const last = part === parts.length - 1;
			await sent({ action: "externalSubtitle", itemId, part, last, cues, delay });
		}
	};
	const setExternalSubtitle = (subtitle: ExternalSubtitle | null): void => {
		if (subtitle === newestSubtitle) return;
		newestSubtitle = subtitle;
		subtitleTurn = subtitleTurn.then(async () => {
			if (newestSubtitle !== subtitle) return;
			const parts = subtitleParts(subtitle?.cues ?? []);
			const gap = new Promise((resolve) =>
				setTimeout(resolve, parts.length * SUBTITLE_GAP_MS)
			);
			// As on a Cast receiver, they just don't show there.
			await sendSubtitle(subtitle, parts).catch(() => {});
			await gap;
		});
	};
	return {
		id: `cinette:${deviceId}`,
		kind: "cinette",
		name,
		catalog: { kind: "remote", deviceId },
		get capabilities() {
			return capabilities;
		},
		route: async (item) =>
			item.kind === "remote"
				? { ok: true, route: { via: "cinette" } }
				: { ok: false, reason: "notFound" },
		load: async (item, opts) => {
			if (item.kind !== "remote")
				throw new UnsupportedError("Playing this device's channel on another device");
			const startAt = opts?.startAt;
			const version = await sent({
				action: "load",
				itemId: item.itemId,
				...(startAt === undefined ? {} : { startAt }),
				...(item.source === undefined ? {} : { source: item.source }),
			});
			// The other device's state can come before its answer does. Once
			// one as new as the answer is here, it says more than this would.
			// An answer without a version is NaN here, which is never older.
			if (Number(version) <= seen) return;
			// It's opening there now. Until that device's next state says
			// more, this one names the new item, so a command right after
			// names it too. The tracks were the old item's.
			snapshot = {
				...snapshot,
				status: "opening",
				item: {
					id: item.itemId,
					name: item.title,
					// Stryker disable next-line StringLiteral: an empty type reads as live too.
					contentType: "live",
					// Stryker disable next-line StringLiteral: the group shows nowhere.
					group: "",
					seriesId: item.seriesId,
					source: item.source,
				},
				position: startAt ?? 0,
				duration: 0,
				subtitles: [],
				subtitleId: null,
				audio: [],
				audioId: null,
				error: null,
			};
			arrived = performance.now();
			publish();
		},
		play: () => run(() => ({ action: "play", itemId: current() })),
		pause: () => run(() => ({ action: "pause", itemId: current() })),
		seek: (seconds) => run(() => ({ action: "seek", itemId: current(), to: seconds })),
		setVolume,
		selectSubtitle: (trackId) =>
			run(() => ({ action: "subtitle", itemId: current(), trackId })),
		selectAudio: (trackId) => run(() => ({ action: "audio", itemId: current(), trackId })),
		setExternalSubtitle,
		stop: () => run(() => ({ action: "stop" })),
		getState: () => state,
		subscribe: (listener) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		receive: (next, at) => {
			seen = next.version;
			snapshot = next.state;
			const now = remoteCapabilities(snapshot);
			// The same object until something in it changes.
			if (JSON.stringify(now) !== JSON.stringify(capabilities)) capabilities = now;
			arrived = at;
			publish();
		},
		setPhase: (next) => {
			const changed = connectionOf(next);
			if (changed === connection) return;
			connection = changed;
			publish();
		},
	};
};
