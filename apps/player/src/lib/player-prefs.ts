// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

// Player preferences kept in web storage.
//
// The volume picked in the player lasts until the app quits (sessionStorage),
// so leaving and reopening the player doesn't reset it. The default volume,
// hardware decoding and skip lengths are Settings choices and persist across
// launches (localStorage), as do the skip modes for intros and credits.
// Storage can throw (private mode, quota), so every access is guarded and
// falls back to the built-in defaults.

import { readStorage, writeStorage } from "@/lib/storage";

const VOLUME_KEY = "mvp_volume";
const DEFAULT_VOLUME_KEY = "mvp_default_volume";
const HWDEC_KEY = "mvp_hwdec";

export const MAX_VOLUME = 150;
const BUILTIN_VOLUME = 100;

export interface VolumePreference {
	/** The volume the user last chose. */
	volume: number;
	/** Volume to restore when unmuting. */
	preMute: number;
}

const clampVolume = (v: number): number => Math.min(MAX_VOLUME, Math.max(0, Math.round(v)));

const isVolumePreference = (v: unknown): v is VolumePreference =>
	typeof v === "object" &&
	v !== null &&
	Number.isFinite((v as VolumePreference).volume) &&
	Number.isFinite((v as VolumePreference).preMute);

/** The volume playback starts at in a new session (Settings → Default volume). */
export const readDefaultVolume = (): number => {
	try {
		const raw = localStorage.getItem(DEFAULT_VOLUME_KEY);
		const n = raw === null ? NaN : Number.parseFloat(raw);
		return Number.isFinite(n) ? clampVolume(n) : BUILTIN_VOLUME;
	} catch {
		return BUILTIN_VOLUME;
	}
};

/**
 * Save a new default volume. It also drops the volume remembered for this
 * session, so the next stream starts at the new default instead of waiting
 * for a restart.
 */
export const writeDefaultVolume = (volume: number): void => {
	try {
		localStorage.setItem(DEFAULT_VOLUME_KEY, String(clampVolume(volume)));
		sessionStorage.removeItem(VOLUME_KEY);
	} catch {}
};

/** The volume to use for the next stream: this session's choice, else the default. */
export const readVolumePreference = (): VolumePreference => {
	try {
		const raw = sessionStorage.getItem(VOLUME_KEY);
		const saved: unknown = raw ? JSON.parse(raw) : null;
		if (isVolumePreference(saved)) {
			return { volume: clampVolume(saved.volume), preMute: clampVolume(saved.preMute) };
		}
	} catch {}
	const volume = readDefaultVolume();
	return { volume, preMute: volume > 0 ? volume : BUILTIN_VOLUME };
};

export const writeVolumePreference = (pref: VolumePreference): void => {
	try {
		sessionStorage.setItem(VOLUME_KEY, JSON.stringify(pref));
	} catch {}
};

const AUTOPLAY_KEY = "mvp_autoplay";

/** Whether the next episode plays by itself. On until the viewer turns it off in the player. */
export const readAutoplay = (): boolean => readStorage(AUTOPLAY_KEY) !== "off";

export const writeAutoplay = (on: boolean): void => {
	writeStorage(AUTOPLAY_KEY, on ? "on" : "off");
};

const HIDE_WATCHED_KEY = "mvp_hide_watched";

/** Whether the Movies list leaves out what's watched. */
export const readHideWatched = (): boolean => readStorage(HIDE_WATCHED_KEY) === "on";

export const writeHideWatched = (on: boolean): void => {
	writeStorage(HIDE_WATCHED_KEY, on ? "on" : "off");
};

const SUBTITLE_LOOK_KEY = "mvp_subtitle_look";

/** How the viewer last set the subtitles to look. What they never changed is left out. */
export interface SubtitleLook {
	/** In pixels. */
	size?: number;
	font?: string;
}

export const readSubtitleLook = (): SubtitleLook => {
	try {
		// Nothing saved reads as null, which has no fields and ends up below too.
		const saved: unknown = JSON.parse(readStorage(SUBTITLE_LOOK_KEY) as string);
		const { size, font } = saved as Record<string, unknown>;
		return {
			...(typeof size === "number" && size >= 8 && size <= 120 && { size }),
			...(typeof font === "string" && font && { font }),
		};
	} catch {
		return {};
	}
};

export const writeSubtitleLook = (change: SubtitleLook): void => {
	writeStorage(SUBTITLE_LOOK_KEY, JSON.stringify({ ...readSubtitleLook(), ...change }));
};

/** Whether mpv may use hardware decoding. On unless turned off in Settings. */
export const readHwdecEnabled = (): boolean => {
	try {
		return localStorage.getItem(HWDEC_KEY) !== "off";
	} catch {
		return true;
	}
};

export const writeHwdecEnabled = (enabled: boolean): void => {
	try {
		localStorage.setItem(HWDEC_KEY, enabled ? "on" : "off");
	} catch {}
};

/**
 * Reads and saves a group of Settings choices, one localStorage key per
 * field. A value that isn't in `allowed` reads as `fallback` and isn't
 * saved. Saving fires `event`, which `usePlayerPref` listens for.
 */
const choiceGroup = <F extends string, V extends string | number>(
	keys: Record<F, string>,
	allowed: readonly V[],
	fallback: V,
	event: string,
	parse: (raw: string | null) => unknown
) => {
	const isAllowed = (v: unknown): v is V => allowed.includes(v as V);
	const readOne = (field: F): V => {
		try {
			const v = parse(localStorage.getItem(keys[field]));
			return isAllowed(v) ? v : fallback;
		} catch {
			return fallback;
		}
	};
	const fields = Object.keys(keys) as F[];
	return {
		read: (): Record<F, V> =>
			Object.fromEntries(fields.map((f) => [f, readOne(f)])) as Record<F, V>,
		write: (field: F, value: V): void => {
			if (!isAllowed(value)) return;
			try {
				localStorage.setItem(keys[field], String(value));
				window.dispatchEvent(new Event(event));
			} catch {}
		},
	};
};

/** The skip lengths Settings offers, in seconds. */
export const SKIP_OPTIONS: readonly number[] = [5, 10, 15, 30, 60];
const BUILTIN_SKIP = 10;

/** Window event fired after either skip length changes. */
export const SKIP_INTERVALS_EVENT = "mvp-skip-intervals";

export interface SkipIntervals {
	/** Seconds the skip back button, double-tap and left arrow jump. */
	back: number;
	/** Seconds the skip forward button, double-tap and right arrow jump. */
	forward: number;
}

const skipIntervals = choiceGroup<keyof SkipIntervals, number>(
	{ back: "mvp_skip_back", forward: "mvp_skip_forward" },
	SKIP_OPTIONS,
	BUILTIN_SKIP,
	SKIP_INTERVALS_EVENT,
	Number
);

/** How far the player skips back and forward. 10 seconds each unless changed in Settings. */
export const readSkipIntervals: () => SkipIntervals = skipIntervals.read;

/** Save one skip length. Values that aren't in SKIP_OPTIONS are ignored. */
export const writeSkipInterval: (direction: keyof SkipIntervals, seconds: number) => void =
	skipIntervals.write;

/**
 * What the player does at a part of a movie or episode that can be skipped.
 * "button" shows a Skip button, "auto" skips on its own with a way to undo,
 * and "off" does neither.
 */
export type SkipSegmentMode = "button" | "auto" | "off";

/** The two groups of skippable parts, each with its own Settings choice. */
export interface SkipSegmentModes {
	/** Intros and recaps. */
	opening: SkipSegmentMode;
	/** End credits and previews of the next episode. */
	ending: SkipSegmentMode;
}

/** Window event fired after either skip mode changes. */
export const SKIP_SEGMENT_MODES_EVENT = "mvp-skip-segment-modes";

const skipSegmentModes = choiceGroup<keyof SkipSegmentModes, SkipSegmentMode>(
	{ opening: "mvp_skip_opening", ending: "mvp_skip_ending" },
	["button", "auto", "off"],
	"button",
	SKIP_SEGMENT_MODES_EVENT,
	(raw) => raw
);

/** How the player handles intros and credits. A Skip button for both unless changed in Settings. */
export const readSkipSegmentModes: () => SkipSegmentModes = skipSegmentModes.read;

/** Save the mode for one group. Unknown modes are ignored. */
export const writeSkipSegmentMode: (group: keyof SkipSegmentModes, mode: SkipSegmentMode) => void =
	skipSegmentModes.write;

/**
 * How the volume is evened out. "same" brings channels and videos to about
 * the same volume, and "speech" also brings quiet speech up and loud effects
 * down. The names are the backend's, in crates/tauri-plugin-mpv/src/leveling.rs.
 */
export type Leveling = "off" | "same" | "speech";

/** Window event fired after the volume leveling changes. */
export const LEVELING_EVENT = "mvp-leveling";

const leveling = choiceGroup<"mode", Leveling>(
	{ mode: "mvp_leveling" },
	["off", "same", "speech"],
	"off",
	LEVELING_EVENT,
	(raw) => raw
);

/** How the volume is evened out. It isn't unless chosen in Settings or the player. */
export const readLeveling = (): Leveling => leveling.read().mode;

/** Save the volume leveling. Unknown modes are ignored. */
export const writeLeveling = (mode: Leveling): void => leveling.write("mode", mode);

/** What the channel screens sort a provider's groups by. */
export const GROUP_SORT_KEYS = ["provider", "size", "name"] as const;
export type GroupSortKey = (typeof GROUP_SORT_KEYS)[number];
/** What the groups are sorted by, the usual way around or the other. */
export type GroupSort = GroupSortKey | `${GroupSortKey}-reversed`;

/** Window event fired after the groups' sorting changes. */
export const GROUP_SORT_EVENT = "mvp-group-sort";

const groupSort = choiceGroup<"sort", GroupSort>(
	{ sort: "mvp_group_order" },
	GROUP_SORT_KEYS.flatMap((key): GroupSort[] => [key, `${key}-reversed`]),
	"provider",
	GROUP_SORT_EVENT,
	(raw) => raw
);

/** How groups are sorted, on every channel screen. As the provider lists them unless changed there. */
export const readGroupSort = (): GroupSort => groupSort.read().sort;

/** Save how groups are sorted. Unknown ways are ignored. */
export const writeGroupSort = (sort: GroupSort): void => groupSort.write("sort", sort);

/** How many minutes of a live channel the player keeps to go back in. */
export const LIVE_REWIND_OPTIONS: readonly number[] = [1, 2, 5, 10];

/** Window event fired after the live rewind length changes. */
export const LIVE_REWIND_EVENT = "mvp-live-rewind";

const liveRewind = choiceGroup<"minutes", number>(
	{ minutes: "mvp_live_rewind" },
	LIVE_REWIND_OPTIONS,
	5,
	LIVE_REWIND_EVENT,
	Number
);

/** How far back a live channel can go. 5 minutes unless changed in Settings. */
export const readLiveRewind: () => { minutes: number } = liveRewind.read;

/** Save the live rewind length. Values that aren't in LIVE_REWIND_OPTIONS are ignored. */
export const writeLiveRewind = (minutes: number): void => liveRewind.write("minutes", minutes);

/**
 * The memory mpv keeps behind the position for the live rewind length, in
 * MiB. A minute is 40 MiB, which holds a stream of about 5 Mbit/s, the most
 * HD channels use. A stream with more bits per second goes back less far.
 */
export const readBackBufferMib = (): number => readLiveRewind().minutes * 40;

/** A Settings switch kept under `key` as "on" or "off". It reads as
 *  `fallback` until saved. */
const readOnOff = (key: string, fallback: boolean): boolean => {
	try {
		const saved = localStorage.getItem(key);
		return saved === null ? fallback : saved === "on";
	} catch {
		return fallback;
	}
};

/** Saves a Settings switch and fires `event`, which `usePlayerPref` listens for. */
const writeOnOff = (key: string, event: string, on: boolean): void => {
	try {
		localStorage.setItem(key, on ? "on" : "off");
		window.dispatchEvent(new Event(event));
	} catch {}
};

const STREAM_THROUGH_KEY = "mvp_cast_stream_through";

/** Window event fired after "Stream through this computer" changes. */
export const STREAM_THROUGH_EVENT = "mvp-cast-stream-through";

/**
 * Whether casting always goes through this computer, even when the
 * receiver could fetch the stream itself, so the stream uses this
 * computer's connection and the receiver never gets the provider's link.
 * Off unless turned on in Settings.
 */
export const readStreamThrough = (): boolean => readOnOff(STREAM_THROUGH_KEY, false);

export const writeStreamThrough = (on: boolean): void =>
	writeOnOff(STREAM_THROUGH_KEY, STREAM_THROUGH_EVENT, on);

const HAND_OFF_KEY = "mvp_remote_hand_off";

/** Window event fired after "Keep playing on the device you control" changes. */
export const HAND_OFF_EVENT = "mvp-remote-hand-off";

/**
 * Whether what plays here goes on playing on a Cinette device this one
 * starts to control, from the same point. On unless turned off in Settings.
 */
export const readHandOff = (): boolean => readOnOff(HAND_OFF_KEY, true);

export const writeHandOff = (on: boolean): void => writeOnOff(HAND_OFF_KEY, HAND_OFF_EVENT, on);
