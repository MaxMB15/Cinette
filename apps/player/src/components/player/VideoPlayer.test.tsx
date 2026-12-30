// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useState,
	type ComponentProps,
	type ReactNode,
} from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
	MemoryRouter,
	Route,
	Routes,
	useLocation,
	useNavigate,
	type NavigateFunction,
} from "react-router";
import type * as Bridge from "@/lib/tauri";
import type { PipState } from "@/lib/tauri";
import type { useMpv } from "@/hooks/useMpv";
import type { AirPlay } from "@/hooks/useAirPlay";
import type { Cast } from "@/hooks/useCast";
import type { Link } from "@/lib/remote-control";
import {
	createCinetteDestination,
	type CatalogItem,
	type LinkPhase,
	type RemoteSnapshot,
} from "@/lib/cinette-destination";
import { useLibrarySource } from "@/hooks/useLibrary";
import { channelSources } from "@/lib/sources";
import type { RemoteCommand } from "@/lib/remote-target";
import type { CastDestination } from "@/lib/cast-destination";
import type { PlaybackDestination, PlaybackState } from "@/lib/destination";
import type { MovieInfoDrawer } from "@/components/channels/MovieInfoDrawer";
import type { SeriesDetailModal } from "@/components/channels/SeriesDetailModal";
import type { LiveInfoDrawer } from "@/components/channels/LiveInfoDrawer";
import type { TvPlayerInfo } from "@/components/tv/TvPlayerInfo";
import type { TvSubtitlePanel } from "@/components/tv/TvSubtitlePanel";
import { Dialog } from "@/components/ui/dialog";
import type { SubtitlePick } from "@/hooks/useSubtitleSearch";
import type { SubtitlePicker } from "./SubtitlePicker";
import type {
	Channel,
	DownloadRecord,
	LayoutMode,
	MpvTrack,
	PlaybackPosition,
	PolledMpvState,
	Platform,
	SkipSegment,
	SubtitleSearchResult,
} from "@/lib/types";
import { FullscreenContext } from "@/lib/fullscreen-context";
import { consumeBrowseState, saveBrowseSearch } from "@/lib/browse-state";
import { writeSkipInterval, writeSkipSegmentMode } from "@/lib/player-prefs";
import { makeChannel, makeDownload } from "@/test/channel-fixtures";
import { makeEpisode, makeMovie, makeNewsChannel, makeOmdb } from "@/test/detail-fixtures";
import { deferred } from "@/test/deferred";
import { installPointerEvent } from "@/test/pointer-event";
import { makeSegment } from "@/test/segments";
import {
	fakeDestination,
	mpvTrack,
	playbackCapabilities,
	playbackState,
} from "@/test/destination-fixtures";
import { getMountedPlayer } from "@/lib/remote-target";
import { nowPlaying } from "@/lib/now-playing";
import { setZapList } from "@/lib/tv-zap";
import { formatHHMM } from "@/lib/epg-window";
import { saveProgressNow } from "@/lib/player-progress";
import { readSubtitleSession } from "@/lib/subtitle-session";
import { wrapperFor } from "@/test/query";
import { PlayerView } from "./VideoPlayer";

type Mpv = ReturnType<typeof useMpv>;

/** What mpv reports with nothing loaded. */
const idleState = vi.hoisted(() => (): PolledMpvState => ({
	isPlaying: false,
	isPaused: false,
	currentUrl: null,
	volume: 100,
	position: 0,
	duration: 0,
	playbackStarted: false,
	openFailed: false,
	reachedEnd: false,
	waiting: false,
	fallbackActive: false,
	tracks: [],
	buffered: null,
	positionAt: 0,
}));

const env = vi.hoisted(() => ({
	channels: [] as Channel[],
	downloads: [] as DownloadRecord[],
	layoutMode: "desktop" as LayoutMode,
	os: "macos" as Platform,
}));

/** The last subtitle pick the picker started for a download. */
const picker = vi.hoisted(() => ({ pick: undefined as SubtitlePick | undefined }));

const tauri = vi.hoisted(() => ({
	mpvSetBounds: vi.fn<typeof Bridge.mpvSetBounds>(async () => {}),
	warmStreamFormats: vi.fn<typeof Bridge.warmStreamFormats>(async () => {}),
	mpvSetMediaInfo: vi.fn<typeof Bridge.mpvSetMediaInfo>(async () => {}),
	mpvGetState: vi.fn<typeof Bridge.mpvGetState>(async () => idleState()),
	mpvSubAdd: vi.fn<typeof Bridge.mpvSubAdd>(async () => {}),
	mpvSubRemove: vi.fn<typeof Bridge.mpvSubRemove>(async () => {}),
	mpvSetSubDelay: vi.fn<typeof Bridge.mpvSetSubDelay>(async () => {}),
	mpvSetSubPos: vi.fn<typeof Bridge.mpvSetSubPos>(async () => {}),
	mpvSetLeveling: vi.fn<typeof Bridge.mpvSetLeveling>(async () => {}),
	mpvSetSpeed: vi.fn<typeof Bridge.mpvSetSpeed>(async () => {}),
	pipStart: vi.fn<typeof Bridge.pipStart>(async () => {}),
	pipStop: vi.fn<typeof Bridge.pipStop>(async () => {}),
	recordPlayStart: vi.fn<typeof Bridge.recordPlayStart>(async () => {}),
	recordPlayEnd: vi.fn<typeof Bridge.recordPlayEnd>(async () => {}),
	fetchOmdbData: vi.fn<typeof Bridge.fetchOmdbData>(async () => null),
	fetchWhatsonData: vi.fn<typeof Bridge.fetchWhatsonData>(async () => null),
	searchSubtitles: vi.fn<typeof Bridge.searchSubtitles>(async () => null),
	downloadSubtitle: vi.fn<typeof Bridge.downloadSubtitle>(async () => "/subtitles/chosen.srt"),
	readSubtitleFile: vi.fn<typeof Bridge.readSubtitleFile>(async () => ""),
	getPlaybackPosition: vi.fn<typeof Bridge.getPlaybackPosition>(async () => null),
	remoteCatalog: vi.fn<typeof Bridge.remoteCatalog>(async () => ({ items: [], next: null })),
	savePlaybackPosition: vi.fn<typeof Bridge.savePlaybackPosition>(async () => {}),
	deletePlaybackPosition: vi.fn<typeof Bridge.deletePlaybackPosition>(async () => {}),
	markPositionFinished: vi.fn<typeof Bridge.markPositionFinished>(async () => {}),
	handOffProgress: vi.fn<typeof Bridge.handOffProgress>(async () => {}),
	resolveLocalDownload: vi.fn<typeof Bridge.resolveLocalDownload>(async () => null),
	enqueueMovieDownload: vi.fn<typeof Bridge.enqueueMovieDownload>(async () => "dl-new"),
	enqueueEpisodeDownload: vi.fn<typeof Bridge.enqueueEpisodeDownload>(async () => "dl-new"),
	stopDownload: vi.fn<typeof Bridge.stopDownload>(async () => {}),
	removeDownload: vi.fn<typeof Bridge.removeDownload>(async () => {}),
	getSkipSegments: vi.fn<typeof Bridge.getSkipSegments>(async () => []),
	// No device controls this one in these tests.
	remoteSessions: vi.fn<typeof Bridge.remoteSessions>(async () => []),
	remoteSetState: vi.fn<typeof Bridge.remoteSetState>(async () => {}),
	// The library of the device this one controls, which only some tests have.
	remoteLibrary: vi.fn<typeof Bridge.remoteLibrary>(async () => {
		throw new Error("No library");
	}),
}));

/**
 * A mock function handles the promises it returns, so a rejection the player
 * doesn't catch would go unnoticed. This sends each call through a promise of
 * its own, and Vitest fails the run on one that's left unhandled.
 */
const ownPromise = vi.hoisted(
	() =>
		<A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
		(...args: A): Promise<R> =>
			fn(...args).then((v) => v)
);

/**
 * Stands in for useMpv. Tests set what mpv reports, as its polls would, and
 * check what the player asked it to do.
 */
const fakeMpv = vi.hoisted(() => {
	const actions = {
		load: vi.fn<Mpv["load"]>(async () => {}),
		reload: vi.fn<Mpv["reload"]>(async () => true),
		// As useMpv's: the last position past 1 s that mpv reported.
		getLastKnownPosition: vi.fn<Mpv["getLastKnownPosition"]>(() =>
			current.state.position > 1 ? current.state.position : 0
		),
		play: vi.fn<Mpv["play"]>(async () => {}),
		pause: vi.fn<Mpv["pause"]>(async () => {}),
		stop: vi.fn<Mpv["stop"]>(async () => {}),
		seek: vi.fn<Mpv["seek"]>(async () => {}),
		setVolume: vi.fn<Mpv["setVolume"]>(async () => {}),
		toggleMute: vi.fn<Mpv["toggleMute"]>(async () => {}),
		selectSubtitle: vi.fn<Mpv["selectSubtitle"]>(async () => {}),
		selectAudio: vi.fn<Mpv["selectAudio"]>(async () => {}),
		refresh: vi.fn<Mpv["refresh"]>(async () => {}),
	};
	const { getLastKnownPosition, ...asyncActions } = actions;
	const player = {
		getLastKnownPosition,
		...(Object.fromEntries(
			Object.entries(asyncActions).map(([name, fn]) => [
				name,
				ownPromise(fn as (...a: unknown[]) => Promise<unknown>),
			])
		) as typeof asyncActions),
	};
	const initial = (): Mpv => ({
		state: idleState(),
		error: null,
		fallbackActive: false,
		firstFrameReady: false,
		opening: false,
		loadId: 0,
		reconnecting: false,
		reconnectAttempt: 0,
		buffering: false,
		loadFailed: false,
		openFailed: false,
		recentlyRecovered: false,
		windowClosedId: 0,
		...player,
	});
	let current = initial();
	const listeners = new Set<() => void>();
	return {
		actions,
		get: () => current,
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		reset: () => {
			current = initial();
		},
		set: (patch: Partial<Omit<Mpv, "state">> & { state?: Partial<PolledMpvState> }) => {
			current = {
				...current,
				...patch,
				// Each state is a new reading of mpv's position, as useMpv's poll is.
				state: patch.state
					? { ...current.state, positionAt: performance.now(), ...patch.state }
					: current.state,
			};
			listeners.forEach((listener) => listener());
		},
	};
});

vi.mock("@/lib/tauri", () =>
	Object.fromEntries(
		Object.entries(tauri).map(([name, fn]) => [
			name,
			ownPromise(fn as (...a: unknown[]) => Promise<unknown>),
		])
	)
);

vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => env.os }));

/** Stands in for usePip. Tests set what the device reports. */
const fakePip = vi.hoisted(() => {
	const none = { available: false, active: false };
	let current: PipState = none;
	const listeners = new Set<() => void>();
	const set = (state: PipState) => {
		current = state;
		listeners.forEach((listener) => listener());
	};
	return {
		get: () => current,
		set,
		reset: () => set(none),
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
});
vi.mock("@/hooks/usePip", async () => {
	const { useSyncExternalStore } = await import("react");
	return { usePip: () => useSyncExternalStore(fakePip.subscribe, fakePip.get) };
});

vi.mock("@/hooks/usePlatform", () => ({
	usePlatform: () => ({ platform: env.os, layoutMode: env.layoutMode }),
}));

vi.mock("@/hooks/useChannels", () => ({ useChannels: () => ({ channels: env.channels }) }));

// What each test does with a download. Without a question, as here, it starts.
const download = vi.hoisted(() => ({
	requests: [] as import("@/components/downloads/StartDownload").DownloadRequest[],
}));
vi.mock("@/components/downloads/StartDownload", () => ({
	useStartDownload: () => (request: (typeof download.requests)[number]) => {
		download.requests.push(request);
		return request.start(null);
	},
}));

vi.mock("@/hooks/useDownloads", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/hooks/useDownloads")>();
	return {
		...actual,
		useDownloads: () => ({
			downloads: env.downloads,
			...actual.groupDownloads(env.downloads),
		}),
	};
});

/** The hooks' state is their destination's, so a test that sets one
 *  sets both. */
const mirror = vi.hoisted(
	() =>
		({ destination, state }: { destination: unknown; state: PlaybackState | null }) => {
			const getState = (destination as { getState?: unknown } | null)?.getState;
			if (state && vi.isMockFunction(getState)) getState.mockReturnValue(state);
		}
);

/** Stands in for useAirPlay, which has tests of its own. */
const fakeAirPlay = vi.hoisted(() => {
	// As the hook does, a stop, or Play here, ends AirPlay at once.
	const end = () => {
		current = { ...current, destination: null, state: null };
		listeners.forEach((listener) => listener());
	};
	const initial = (): AirPlay => ({
		available: false,
		destination: null,
		current: () => current.destination,
		state: null,
		send: vi.fn<AirPlay["send"]>(async () => null),
		stop: vi.fn<AirPlay["stop"]>(async () => end()),
		returnHere: vi.fn<AirPlay["returnHere"]>(async () => end()),
		notPicked: false,
	});
	let current = initial();
	const listeners = new Set<() => void>();
	return {
		enabled: [] as boolean[],
		macs: [] as boolean[],
		get: () => current,
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		reset: () => {
			current = initial();
		},
		set: (patch: Partial<AirPlay>) => {
			current = { ...current, ...patch };
			mirror(current);
			listeners.forEach((listener) => listener());
		},
	};
});

vi.mock("@/hooks/useAirPlay", async () => {
	const { useSyncExternalStore } = await import("react");
	return {
		useAirPlay: (enabled: boolean, mac = false) => {
			fakeAirPlay.enabled.push(enabled);
			fakeAirPlay.macs.push(mac);
			return useSyncExternalStore(fakeAirPlay.subscribe, fakeAirPlay.get);
		},
	};
});

/** Stands in for useCast, which has tests of its own. */
const fakeCast = vi.hoisted(() => {
	const initial = (): Cast => ({
		receivers: [],
		localNetworkDenied: false,
		statuses: new Map(),
		check: vi.fn(),
		release: vi.fn(),
		destination: null,
		current: () => current.destination,
		state: null,
		send: vi.fn<Cast["send"]>(async () => null),
		// As the hook does, a stop ends the cast at once.
		stop: vi.fn<Cast["stop"]>(async () => {
			current = { ...current, destination: null, state: null };
			listeners.forEach((listener) => listener());
		}),
		vpnActive: false,
	});
	let current = initial();
	const listeners = new Set<() => void>();
	return {
		enabled: [] as boolean[],
		/** What the player gave the hook to say why a cast ended. */
		get: () => current,
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		reset: () => {
			current = initial();
		},
		set: (patch: Partial<Cast>) => {
			current = { ...current, ...patch };
			mirror(current);
			listeners.forEach((listener) => listener());
		},
	};
});

vi.mock("@/hooks/useCast", async () => {
	const { useSyncExternalStore } = await import("react");
	return {
		useCast: (enabled: boolean) => {
			fakeCast.enabled.push(enabled);
			return useSyncExternalStore(fakeCast.subscribe, fakeCast.get);
		},
	};
});

/** Stands in for useRemoteControl, which has tests of its own: the link
 *  to the other Cinette device this one controls, if any. */
const fakeRemote = vi.hoisted(() => {
	let link: Link | null = null;
	const listeners = new Set<() => void>();
	return {
		get: () => link,
		leave: vi.fn<() => Promise<void>>(() => Promise.resolve()),
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		set: (next: Link | null) => {
			link = next;
			listeners.forEach((listener) => listener());
		},
	};
});

vi.mock("@/hooks/useRemoteControl", async () => {
	const { useSyncExternalStore } = await import("react");
	return {
		useRemoteControl: () => ({
			link: useSyncExternalStore(fakeRemote.subscribe, fakeRemote.get),
			leave: fakeRemote.leave,
		}),
	};
});

vi.mock("@/hooks/useMpv", async () => {
	const { useSyncExternalStore } = await import("react");
	return { useMpv: () => useSyncExternalStore(fakeMpv.subscribe, fakeMpv.get) };
});

/** The destination the player last handed its controls. */
const local = vi.hoisted(() => ({ destination: null as PlaybackDestination | null }));

// The real hook, keeping the destination so a test can drive it the way
// another device's controls will.
vi.mock("@/hooks/useLocalPlayback", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/hooks/useLocalPlayback")>();
	const { useEffect } = await import("react");
	return {
		...actual,
		useLocalPlayback: (...args: Parameters<typeof actual.useLocalPlayback>) => {
			const destination = actual.useLocalPlayback(...args);
			useEffect(() => {
				local.destination = destination;
			}, [destination]);
			return destination;
		},
	};
});

// The picker and the drawers have tests of their own. These stand-ins show
// what the player passed them and call back the way they would.
vi.mock("./SubtitlePicker", () => ({
	SubtitlePicker: (props: ComponentProps<typeof SubtitlePicker>) => (
		<div role="dialog" aria-label="Subtitle picker">
			<p>
				Looking up {props.imdbId ?? "nothing"} season {props.season ?? "none"} episode{" "}
				{props.episode ?? "none"}
			</p>
			<p>Shown {props.elsewhere ? "elsewhere" : "here"}</p>
			<input aria-label="Search subtitles" />
			<p>Current subtitle {props.currentSelectedEntry?.fileId ?? "none"}</p>
			{props.embedded?.tracks.map((track) => (
				<button
					key={track.id}
					type="button"
					aria-pressed={props.embedded!.selected === track.id}
					onClick={() => props.embedded!.onSelect(track.id)}
				>
					Track {track.label}
				</button>
			))}
			{props.embedded && (
				<button type="button" onClick={() => props.embedded!.onSelect(null)}>
					No track
				</button>
			)}
			<button type="button" onClick={() => pickEnglish(props)}>
				Pick English
			</button>
			<button
				type="button"
				onClick={() => {
					props.startPick();
					props.onSubtitleSelected?.(null);
				}}
			>
				Pick none
			</button>
			<button
				type="button"
				onClick={() => {
					picker.pick = props.startPick();
				}}
			>
				Start a download
			</button>
			<button type="button" onClick={() => props.onDelayChange?.(1.5)}>
				Delay subtitles
			</button>
			<button type="button" onClick={() => props.onFontSizeChange?.(26)}>
				Bigger subtitles
			</button>
			<button type="button" onClick={() => props.onFontFamilyChange?.("Georgia, serif")}>
				Serif subtitles
			</button>
			<button type="button" onClick={() => props.onSettingsModeChange?.(true)}>
				Adjust subtitles
			</button>
			<button type="button" onClick={props.onClose}>
				Close subtitles
			</button>
		</div>
	),
}));

vi.mock("@/components/channels/MovieInfoDrawer", () => ({
	MovieInfoDrawer: (props: ComponentProps<typeof MovieInfoDrawer>) => (
		<div role="dialog" aria-label={`About ${props.movie.name}`}>
			<p>
				Details {props.prefetchedOmdbData?.imdbId ?? "none"}, guide{" "}
				{props.prefetchedWhatsonData ? "found" : "none"}
			</p>
			<button
				type="button"
				onClick={() =>
					props.onPlay({ ...props.movie, url: channelSources(props.movie)[1] }, false)
				}
			>
				Play the second source
			</button>
			<button type="button" onClick={() => props.onPlay(harborLights(), false)}>
				Play another movie
			</button>
			<button type="button" onClick={props.onClose}>
				Close details
			</button>
		</div>
	),
}));

vi.mock("@/components/channels/SeriesDetailModal", () => ({
	SeriesDetailModal: (props: ComponentProps<typeof SeriesDetailModal>) => (
		<div role="dialog" aria-label={`Episodes of ${props.showTitle}`}>
			<p>Series card {props.seriesChannelId}</p>
			{props.episodes.map((ep) => (
				<button key={ep.id} type="button" onClick={() => props.onPlay(ep, false)}>
					Play {ep.id}
				</button>
			))}
			<button type="button" onClick={props.onClose}>
				Close episodes
			</button>
		</div>
	),
}));

vi.mock("@/components/channels/LiveInfoDrawer", () => ({
	LiveInfoDrawer: (props: ComponentProps<typeof LiveInfoDrawer>) => (
		<div role="dialog" aria-label={`About ${props.channel.name}`}>
			<p>Guide from {useLibrarySource()}</p>
			<button type="button" onClick={props.onClose}>
				Close details
			</button>
		</div>
	),
}));

vi.mock("@/components/tv/TvSubtitlePanel", () => ({
	TvSubtitlePanel: ({ style, ...props }: ComponentProps<typeof TvSubtitlePanel>) => (
		<div role="dialog" aria-label="TV subtitles">
			<p>
				Looking up {props.imdbId} season {props.season ?? "none"} episode{" "}
				{props.episode ?? "none"}
			</p>
			<p>Current subtitle {props.currentSelectedEntry?.fileId ?? "none"}</p>
			<p>
				Text {style.fontSize} in {style.fontFamily}, delay {style.delay}, at{" "}
				{style.position.x} {style.position.y}
			</p>
			<button type="button" onClick={() => pickEnglish(props)}>
				Pick English
			</button>
			<button type="button" onClick={() => style.onDelayChange(1.5)}>
				Delay subtitles
			</button>
			<button type="button" onClick={() => style.onFontSizeChange(30)}>
				Bigger subtitles
			</button>
			<button type="button" onClick={() => style.onFontFamilyChange("Georgia, serif")}>
				Serif subtitles
			</button>
			<button type="button" onClick={() => style.onPositionChange({ x: 50, y: 40 })}>
				Raise subtitles
			</button>
			<button type="button" onClick={props.onClose}>
				Close subtitles
			</button>
		</div>
	),
}));

vi.mock("@/components/tv/TvPlayerInfo", () => ({
	TvPlayerInfo: (props: ComponentProps<typeof TvPlayerInfo>) => (
		<div role="dialog" aria-label={`Info on ${props.channel.name}`}>
			<p>
				Show {props.show.name}, card {props.show.id}
			</p>
			<p>
				Details {props.omdbData?.imdbId ?? "none"}, guide{" "}
				{props.whatsonData ? "found" : "none"}
			</p>
			<button
				type="button"
				onClick={() => props.onPlay({ ...props.channel, url: MIRROR_URL })}
			>
				Play the second source
			</button>
			<button type="button" onClick={() => props.onPlay(harborLights())}>
				Play another movie
			</button>
			{props.episodes.map((ep) => (
				<button key={ep.id} type="button" onClick={() => props.onPlay(ep)}>
					Play {ep.id}
				</button>
			))}
			<button type="button" onClick={props.onClose}>
				Close details
			</button>
		</div>
	),
}));

// The guide has tests of its own, and these tests have no guide to read.
vi.mock("@/hooks/useNowNext", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/hooks/useNowNext")>()),
	useNowNext: () => ({
		now: 0,
		programsOf: () => [],
		nowNextOf: () => ({ now: null, next: null }),
		scheduleOf: () => [],
	}),
}));

/** Picks the English subtitles the way both subtitle stand-ins do. */
const pickEnglish = ({
	startPick,
	onSubtitleSelected,
}: Pick<ComponentProps<typeof SubtitlePicker>, "startPick" | "onSubtitleSelected">) => {
	startPick();
	onSubtitleSelected?.(
		101,
		[{ start: 1, end: 4, text: "Mind the lantern" }],
		{
			fileId: 101,
			languageCode: "en",
			format: "srt",
			releaseName: "Lantern.Keeper.2024",
		},
		1
	);
};

const MOVIE_URL = "https://cdn.example.test/movies/lantern-keeper.mkv";
const MIRROR_URL = "http://mirror.example.test/movies/lantern-keeper.mkv";
const MOVIE_KEY = "movie:the lantern keeper";
const DOWNLOADED_MOVIE = "/downloads/lantern-keeper.mkv";
const NEWS_URL = "http://live.example.test/news24.ts";

/** The movie most tests play. It has a second source on a mirror. */
const lanternKeeper = (overrides: Partial<Channel> = {}): Channel =>
	makeMovie({ name: "The Lantern Keeper", url: MOVIE_URL, sources: [MIRROR_URL], ...overrides });

/** Another movie, opened while the first one plays. */
const harborLights = (): Channel =>
	makeMovie({
		id: "mv2",
		name: "Harbor Lights",
		url: "https://cdn.example.test/movies/harbor-lights.mkv",
	});

/** OMDb details for The Lantern Keeper. */
const lanternOmdb = () =>
	makeOmdb({
		title: "The Lantern Keeper",
		director: "Ada Marsh",
		actors: "Tom Reed, Lena Vale",
		plot: "A keeper guards the last light on a stormy coast.",
		posterUrl: "https://img.example.test/lantern-keeper.jpg",
		imdbId: "tt9000001",
		runtime: "98 min",
	});

/** OMDb details for the series the episodes belong to. */
const showOmdb = () =>
	makeOmdb({
		title: "Show",
		director: "Ivy Stone",
		actors: "Sam Hale, Rita Moss",
		plot: "Neighbors share a lighthouse.",
		posterUrl: "https://img.example.test/show.jpg",
		imdbId: "tt9000002",
		runtime: "22 min",
	});

const ep1 = makeEpisode(1, 1, "Pilot");
const ep2 = makeEpisode(1, 2, "Second");
const ep3 = makeEpisode(1, 3, "Third");
/** The first episode again, from another provider. */
const ep1Mirror = makeEpisode(1, 1, "Pilot", {
	id: "s1e1-b",
	url: "http://mirror.example.test/show/s1e1.mkv",
});
/** The series card in the channel list. Its id groups the episodes' downloads. */
const seriesCard = makeChannel({
	id: "series-show",
	name: "Show",
	contentType: "series",
	seriesTitle: "Show",
});

/** A resume point as the backend returns it. */
const saved = (
	contentKey: string,
	positionSeconds: number,
	durationSeconds: number
): PlaybackPosition => ({ contentKey, positionSeconds, durationSeconds, updatedAt: 0 });

/** Makes the backend remember these resume points and no others. */
const remember = (...points: PlaybackPosition[]) =>
	tauri.getPlaybackPosition.mockImplementation(
		async (key) => points.find((p) => p.contentKey === key) ?? null
	);

/** What mpv reports while `url` plays. */
const playing = (currentUrl: string, position: number, duration: number) => ({
	currentUrl,
	position,
	duration,
	isPlaying: true,
	isPaused: false,
	reachedEnd: false,
});

/** What mpv reports once `url` is paused before its end. */
const paused = (currentUrl: string, position: number, duration: number) => ({
	currentUrl,
	position,
	duration,
	isPlaying: false,
	isPaused: true,
	reachedEnd: false,
});

/** What mpv reports once `url` plays to its end and holds the last frame. */
const ended = (currentUrl: string, duration: number) => ({
	...paused(currentUrl, duration, duration),
	reachedEnd: true,
});

/** The addresses mpv was asked to play, in order. */
const loadedUrls = () => fakeMpv.actions.load.mock.calls.map(([url]) => url);

/** Records each time the player turns full screen on or off. */
const fullscreenSpy = vi.fn<(on: boolean) => void>();

/** Full screen state the way the app holds it, with every change recorded. */
const FullscreenHarness = ({ initial, children }: { initial: boolean; children: ReactNode }) => {
	const [isFullscreen, setIsFullscreen] = useState(initial);
	const setFullscreen = useCallback((on: boolean) => {
		fullscreenSpy(on);
		setIsFullscreen(on);
	}, []);
	const value = useMemo(() => ({ isFullscreen, setFullscreen }), [isFullscreen, setFullscreen]);
	return <FullscreenContext.Provider value={value}>{children}</FullscreenContext.Provider>;
};

/** Lets a test move around the app the way its links do. */
const nav: { current: NavigateFunction | null } = { current: null };

/** Hands the router's navigate function to `nav`. */
const NavHandle = () => {
	const navigate = useNavigate();
	useEffect(() => {
		nav.current = navigate;
	}, [navigate]);
	return null;
};

/**
 * Runs in the commit that opens another page, after that page's layout
 * effects and before its passive ones.
 */
const pageOpens: { run: (() => void) | null } = { run: null };

/** Runs `pageOpens.run` each time another page opens. */
const PageOpens = () => {
	const { pathname } = useLocation();
	useLayoutEffect(() => pageOpens.run?.(), [pathname]);
	return null;
};

type NavState = {
	url?: string;
	channelName?: string;
	channel?: Channel;
	seriesEpisodes?: Channel[];
	resume?: boolean;
} | null;

interface RenderOptions {
	/** The page the player was opened from, or null when it was the first page. */
	from?: string | null;
	fullscreen?: boolean;
}

/** Opens the player page with `state`, as a link from another page would. */
const renderPlayer = (state: NavState, { from = "/", fullscreen = false }: RenderOptions = {}) => {
	const player = { pathname: "/player", state };
	const entries = from === null ? [player] : [from, player];
	return render(
		<FullscreenHarness initial={fullscreen}>
			<MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
				<NavHandle />
				<Routes>
					<Route path="/" element={<p>Channel list</p>} />
					<Route path="/playlists" element={<p>Playlists</p>} />
					<Route path="/player" element={<PlayerView />} />
				</Routes>
				<PageOpens />
			</MemoryRouter>
		</FullscreenHarness>,
		{ wrapper: wrapperFor() }
	);
};

/** Lets pending lookups and loads settle. */
const flush = () =>
	act(async () => {
		for (let i = 0; i < 30; i++) await Promise.resolve();
	});

/** Opens `channel` in the player from the channel list and waits for it to start. */
const openItem = async (
	channel: Channel,
	{
		episodes,
		url,
		resume,
		...options
	}: RenderOptions & { episodes?: Channel[]; url?: string; resume?: boolean } = {}
) => {
	const view = renderPlayer(
		{ url: url ?? channel.url, channel, seriesEpisodes: episodes, resume },
		options
	);
	await flush();
	return view;
};

/** Opens something else while the player is already showing. */
const goTo = async (state: NavState) => {
	act(() => {
		void nav.current?.("/player", { state });
	});
	await flush();
};

/** Leaves the player for another page of the app. */
const goToPage = async (path: string) => {
	act(() => {
		void nav.current?.(path);
	});
	await flush();
};

/** Presses a key wherever focus is. Returns false when the page claimed the key. */
const press = async (key: string, init: KeyboardEventInit = {}) => {
	const unclaimed = fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });
	await flush();
	return unclaimed;
};

/** Reports a new mpv state, as the next poll would. */
const setMpv = (patch: Parameters<typeof fakeMpv.set>[0]) =>
	act(async () => {
		fakeMpv.set(patch);
	});

/** Sets how many touch points the screen reports. */
const setTouchPoints = (points: number) =>
	Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: points });

/** Sets up an iPad or a phone, which has a touch screen. */
const setUpTouchScreen = (layoutMode: LayoutMode = "tablet") => {
	env.os = "ios";
	env.layoutMode = layoutMode;
	setTouchPoints(5);
};

/** Hides or shows the page, as switching apps or locking the phone does. */
const setVisibility = (state: DocumentVisibilityState) =>
	act(() => {
		Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
		document.dispatchEvent(new Event("visibilitychange"));
	});

/** The player itself, which takes the keyboard and the mouse. */
const playerArea = () => document.querySelector(".player-container") as HTMLElement;

/** The layer over the video that takes taps on a touch screen. */
const tapLayer = () => document.querySelector(".touch-manipulation") as HTMLElement;

/** The bar along the bottom with the playback buttons. */
const controlBar = () =>
	screen.getByRole("button", { name: "Stop" }).closest(".transition-opacity");

/** The TV's controls over the video, which stay on the page while they're hidden. */
const tvBar = () => screen.queryByTestId("tv-controls") as HTMLElement;

/** The TV's row of round buttons, which Up or Down shows. */
const tvRow = () => screen.getByRole("toolbar", { name: "Player" });

/** A button in that row. */
const tvButton = (name: string) => within(tvRow()).getByRole("button", { name });

/** Whether that row has this button. */
const hasTvButton = (name: string) => within(tvRow()).queryByRole("button", { name }) !== null;

/** The TV's tray of options, which a second Down shows under the row. */
const tvTray = () => screen.getByRole("toolbar", { name: "More" });

/** An option in the tray, named by its label and then its value. */
const tvTile = (label: string) =>
	within(tvTray()).getByRole("button", { name: new RegExp(`^${label}`) });

/** Whether the tray has this option. */
const hasTvTile = (label: string) =>
	within(tvTray()).queryByRole("button", { name: new RegExp(`^${label}`) }) !== null;

/** Shows the row of buttons from the video, as Down does. */
const openTvRow = () => press("ArrowDown");

/** Shows the tray from the video, as Down twice does. */
const openTvTray = async () => {
	await press("ArrowDown");
	await press("ArrowDown");
};

/** Runs the clock ahead by `ms`, with fake timers on. */
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

/** The positioned box around a subtitle line. */
const subtitleBox = (text: string) =>
	screen.getByText(text).parentElement?.parentElement as HTMLElement;

/** A layout box `width` by `height` at the left edge, `top` down the window. */
const box = (width: number, height: number, top = 0): DOMRect => ({
	x: 0,
	y: top,
	width,
	height,
	top,
	left: 0,
	right: width,
	bottom: top + height,
	toJSON: () => ({}),
});

/** A finger tap on the video at `clientX`. */
const tap = (clientX = 0) => {
	fireEvent.pointerDown(tapLayer(), { clientX, clientY: 300, pointerType: "touch" });
	fireEvent.pointerUp(tapLayer(), { clientX, clientY: 300, pointerType: "touch" });
};

/** The resume prompt, if it shows. */
const resumePrompt = () =>
	screen.queryByRole("button", { name: /^Resume from/ })?.closest('[role="dialog"]') ?? null;

/** The keyboard shortcut list, if it shows. */
const shortcutList = () => screen.queryByRole("dialog", { name: "Keyboard shortcuts" });

/** Opens the source menu and plays source `n`, counting from 1. */
const pickSource = (n: number) => {
	fireEvent.click(screen.getByRole("button", { name: "Source" }));
	fireEvent.click(screen.getByRole("menuitemradio", { name: new RegExp(`^Source ${n}`) }));
};

/** Opens the subtitle picker and picks the English subtitles it offers. */
const pickEnglishSubtitles = () => {
	fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
	fireEvent.click(screen.getByRole("button", { name: "Pick English" }));
};

installPointerEvent();

beforeEach(() => {
	vi.resetAllMocks();
	localStorage.clear();
	sessionStorage.clear();
	fakeMpv.reset();
	fakeAirPlay.reset();
	fakeCast.reset();
	// The player sends the next item to the TV that plays through the store.
	vi.spyOn(nowPlaying, "send").mockResolvedValue({ ok: true });
	fakeRemote.set(null);
	fakeAirPlay.enabled = [];
	fakeAirPlay.macs = [];
	env.channels = [];
	env.downloads = [];
	env.layoutMode = "desktop";
	env.os = "macos";
	setZapList([]);
	nav.current = null;
	pageOpens.run = null;
	local.destination = null;
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	Reflect.deleteProperty(navigator, "maxTouchPoints");
	Reflect.deleteProperty(document, "visibilityState");
});

describe("opening something to watch", () => {
	it("starts a live channel from the beginning without looking up a resume point or details", async () => {
		await openItem(makeNewsChannel());
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(NEWS_URL, undefined);
		expect(tauri.getPlaybackPosition).not.toHaveBeenCalled();
		expect(tauri.fetchOmdbData).not.toHaveBeenCalled();
		expect(tauri.recordPlayStart).toHaveBeenCalledWith("ch1", "News 24", null, "live");
		expect(screen.getByText("News 24")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Download" })).not.toBeInTheDocument();
	});

	it("plays a finished download instead of the stream and saves progress under the movie", async () => {
		tauri.resolveLocalDownload.mockResolvedValue(DOWNLOADED_MOVIE);
		await openItem(lanternKeeper());
		expect(tauri.resolveLocalDownload).toHaveBeenCalledWith("mv1");
		expect(loadedUrls()).toEqual([DOWNLOADED_MOVIE]);
		await setMpv({ state: paused(DOWNLOADED_MOVIE, 700, 3600) });
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY, 700, 3600);
	});

	it("plays the stream when looking for a download fails", async () => {
		tauri.resolveLocalDownload.mockRejectedValue(new Error("database locked"));
		await openItem(lanternKeeper());
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(MOVIE_URL, undefined);
	});

	it("plays the source picked in the channel list and marks it in the source menu", async () => {
		await openItem(lanternKeeper(), { url: MIRROR_URL });
		expect(loadedUrls()).toEqual([MIRROR_URL]);
		fireEvent.click(screen.getByRole("button", { name: "Source" }));
		expect(screen.getByRole("menuitemradio", { name: /^Source 2/ })).toHaveAttribute(
			"aria-checked",
			"true"
		);
		expect(screen.getByRole("menuitemradio", { name: /^Source 1/ })).toHaveAttribute(
			"aria-checked",
			"false"
		);
	});

	it("plays a bare stream address under the name it came with", async () => {
		const radio = "http://live.example.test/harbor-radio.ts";
		renderPlayer({ url: radio, channelName: "Harbor Radio" });
		await flush();
		expect(fakeMpv.actions.load.mock.calls).toEqual([[radio]]);
		expect(screen.getByText("Harbor Radio")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Channel info" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Download" })).not.toBeInTheDocument();
		expect(tauri.recordPlayStart).not.toHaveBeenCalled();
	});

	it("picks up the movie still playing when the player is opened again from the sidebar", async () => {
		sessionStorage.setItem("mvp_lastChannel", JSON.stringify(lanternKeeper()));
		sessionStorage.setItem("mvp_lastLoadedUrl", MOVIE_URL);
		renderPlayer(null);
		await flush();
		expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
		expect(fakeMpv.actions.load).not.toHaveBeenCalled();
		await setMpv({ state: paused(MOVIE_URL, 1500, 3600) });
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY, 1500, 3600);
	});

	it("keeps the episode list when the player is opened again from the sidebar", async () => {
		sessionStorage.setItem("mvp_lastChannel", JSON.stringify(ep1));
		sessionStorage.setItem("mvp_lastSeriesEpisodes", JSON.stringify([ep1, ep2]));
		renderPlayer(null);
		await flush();
		fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
		await flush();
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(ep2.url, undefined);
	});

	it("shows the empty player when what it remembers can't be read", async () => {
		sessionStorage.setItem("mvp_lastChannel", "{not json");
		sessionStorage.setItem("mvp_lastSeriesEpisodes", "[not json");
		renderPlayer(null);
		await flush();
		expect(screen.getByText("Select a channel to start watching")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Next episode" })).not.toBeInTheDocument();
	});

	it("saves how far the last movie got while it played in the background", async () => {
		sessionStorage.setItem("mvp_lastChannel", JSON.stringify(lanternKeeper()));
		sessionStorage.setItem("mvp_lastLoadedUrl", MOVIE_URL);
		tauri.mpvGetState.mockResolvedValue({
			...idleState(),
			...playing(MOVIE_URL, 1234, 3600),
		});
		await openItem(harborLights());
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY, 1234, 3600);
		expect(tauri.getPlaybackPosition).toHaveBeenCalledWith("movie:harbor lights");
		expect(loadedUrls()).toEqual([harborLights().url]);
	});

	it("doesn't save a background position that belongs to another stream", async () => {
		sessionStorage.setItem("mvp_lastChannel", JSON.stringify(lanternKeeper()));
		tauri.mpvGetState.mockResolvedValue({
			...idleState(),
			...playing("http://elsewhere.example.test/other.mkv", 1234, 3600),
		});
		await openItem(harborLights());
		expect(tauri.savePlaybackPosition).not.toHaveBeenCalled();
		expect(loadedUrls()).toEqual([harborLights().url]);
	});

	it("still opens the new movie when mpv can't say what it plays", async () => {
		sessionStorage.setItem("mvp_lastChannel", JSON.stringify(lanternKeeper()));
		tauri.mpvGetState.mockRejectedValue(new Error("mpv is not running"));
		await openItem(harborLights());
		expect(loadedUrls()).toEqual([harborLights().url]);
	});

	it("doesn't start a movie when the player page closed while its resume point was looked up", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 900, 3600) });
		await goToPage("/");
		const lookup = deferred<PlaybackPosition | null>();
		tauri.getPlaybackPosition.mockReturnValue(lookup.promise);
		await goTo({ url: harborLights().url, channel: harborLights() });
		await goToPage("/");
		await act(async () => lookup.resolve(null));
		await flush();
		expect(loadedUrls()).toEqual([MOVIE_URL]);
		expect(tauri.recordPlayStart).toHaveBeenCalledTimes(1);

		await goToPage("/player");
		expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
	});

	it("doesn't start a channel when the player page closed while it checked what played", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 900, 3600) });
		await goToPage("/");
		const polled = deferred<PolledMpvState>();
		tauri.mpvGetState.mockReturnValue(polled.promise);
		await goTo({ url: NEWS_URL, channel: makeNewsChannel() });
		await goToPage("/");
		await act(async () => polled.resolve({ ...idleState(), ...playing(MOVIE_URL, 905, 3600) }));
		await flush();
		expect(loadedUrls()).toEqual([MOVIE_URL]);

		await goToPage("/player");
		expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
	});

	it("has the app save what plays when the player page closed while it checked what played", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 900, 3600) });
		await goToPage("/");
		const polled = deferred<PolledMpvState>();
		tauri.mpvGetState.mockReturnValue(polled.promise);
		await goTo({ url: NEWS_URL, channel: makeNewsChannel() });
		await goToPage("/");
		expect(tauri.handOffProgress).toHaveBeenLastCalledWith(null);
		await act(async () => polled.resolve({ ...idleState(), ...playing(MOVIE_URL, 905, 3600) }));
		await flush();
		expect(tauri.handOffProgress).toHaveBeenLastCalledWith({
			key: MOVIE_KEY,
			url: MOVIE_URL,
			pendingStart: null,
		});
	});

	it("keeps the episode list of what plays when the page closed before another episode started", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 300, 1300) });
		await goToPage("/");
		const lookup = deferred<PlaybackPosition | null>();
		tauri.getPlaybackPosition.mockReturnValue(lookup.promise);
		await goTo({ url: ep3.url, channel: ep3, seriesEpisodes: [ep3] });
		await goToPage("/");
		await act(async () => lookup.resolve(null));
		await flush();

		await goToPage("/player");
		expect(screen.getByText("Show S01E01 Pilot")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
		await flush();
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
	});

	it("keeps a place exactly at the shortest one worth resuming", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: paused(MOVIE_URL, 30, 3600) });
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY, 30, 3600);
		expect(tauri.deletePlaybackPosition).not.toHaveBeenCalled();
	});

	it("saves its place for a history transfer and says what it has open", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 900, 3600) });
		tauri.savePlaybackPosition.mockClear();
		const flush = vi.spyOn(nowPlaying, "flush");
		await expect(saveProgressNow()).resolves.toBe("mv1");
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY, 900, 3600);
		// A TV's too, which goes on with the page closed.
		expect(flush).toHaveBeenCalled();
	});

	it("opening another movie from inside the player saves the first and records its end", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 900, 3600) });
		await goTo({ url: harborLights().url, channel: harborLights() });
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY, 900, 3600);
		expect(tauri.recordPlayEnd).toHaveBeenCalledWith("mv1", expect.any(Number));
		expect(loadedUrls()).toEqual([MOVIE_URL, harborLights().url]);
		expect(screen.getByText("Harbor Lights")).toBeInTheDocument();
	});

	it("starts from the beginning when the resume point can't be read", async () => {
		tauri.getPlaybackPosition.mockRejectedValue(new Error("database locked"));
		await openItem(lanternKeeper());
		expect(resumePrompt()).not.toBeInTheDocument();
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(MOVIE_URL, undefined);
	});

	it("shows a spinner while the stream opens and offers to try again when it takes too long", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		await openItem(lanternKeeper());
		await setMpv({ opening: true, loadId: 1 });
		expect(screen.getByText("Opening stream")).toBeInTheDocument();
		expect(screen.queryByText("Select a channel to start watching")).not.toBeInTheDocument();
		act(() => vi.advanceTimersByTime(15_000));
		expect(screen.getByText("Some servers take a while to respond.")).toBeInTheDocument();
		act(() => vi.advanceTimersByTime(30_000));
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(fakeMpv.actions.reload).toHaveBeenCalledTimes(1);
	});

	it("asks for a channel while nothing plays", async () => {
		renderPlayer(null);
		await flush();
		expect(screen.getByText("Select a channel to start watching")).toBeInTheDocument();
		await setMpv({ state: playing(NEWS_URL, 5, 0) });
		expect(screen.queryByText("Select a channel to start watching")).not.toBeInTheDocument();
	});

	it("keeps the page black until the first frame shows, then lets the video through", async () => {
		const { unmount } = renderPlayer(null);
		expect(document.body.style.backgroundColor).toBe("black");
		expect(document.documentElement.style.backgroundColor).toBe("black");
		await setMpv({ firstFrameReady: true });
		expect(document.body.style.backgroundColor).toBe("transparent");
		unmount();
		expect(document.body.style.backgroundColor).toBe("");
		expect(document.documentElement.style.backgroundColor).toBe("");
	});

	it("tells the renderer where the video sits, and again when a stream loads", async () => {
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(box(800, 450, 40));
		renderPlayer(null);
		await flush();
		expect(tauri.mpvSetBounds.mock.calls).toEqual([[0, 40, 800, 450]]);
		await setMpv({ state: playing(NEWS_URL, 5, 0) });
		expect(tauri.mpvSetBounds).toHaveBeenCalledTimes(2);
	});

	it("shows the movie without details when the details lookup fails", async () => {
		tauri.fetchOmdbData.mockRejectedValue(new Error("no OMDb key"));
		await openItem(lanternKeeper());
		expect(tauri.fetchOmdbData).toHaveBeenCalledWith("mv1", "The Lantern Keeper", "movie");
		fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
		expect(screen.getByText("Details none, guide none")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Subtitles" })).not.toBeInTheDocument();
	});

	it("drops details that arrive after the viewer moved on to another movie", async () => {
		const late = deferred<ReturnType<typeof lanternOmdb> | null>();
		tauri.fetchOmdbData.mockImplementation((id) =>
			id === "mv1" ? late.promise : Promise.resolve(null)
		);
		await openItem(lanternKeeper());
		await goTo({ url: harborLights().url, channel: harborLights() });
		await act(async () => late.resolve(lanternOmdb()));
		expect(tauri.fetchWhatsonData).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: "Subtitles" })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
		expect(screen.getByText("Details none, guide none")).toBeInTheDocument();
	});

	it("drops guide details that arrive after the viewer moved on to another movie", async () => {
		const late = deferred<{ imdbId: string; tagline: string } | null>();
		tauri.fetchOmdbData.mockImplementation(async (id) => (id === "mv1" ? lanternOmdb() : null));
		tauri.fetchWhatsonData.mockReturnValue(late.promise);
		await openItem(lanternKeeper());
		expect(tauri.fetchWhatsonData).toHaveBeenCalledWith("tt9000001", "movie");
		await goTo({ url: harborLights().url, channel: harborLights() });
		await act(async () =>
			late.resolve({ imdbId: "tt9000001", tagline: "Keep the light burning." })
		);
		fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
		expect(screen.getByText("Details none, guide none")).toBeInTheDocument();
	});
});

describe("resuming", () => {
	it("offers to resume a movie stopped part way and resumes where it stopped", async () => {
		remember(saved(MOVIE_KEY, 1800, 3600));
		await openItem(lanternKeeper());
		expect(resumePrompt()).toBeInTheDocument();
		// Something is picked, so it doesn't ask to pick something.
		expect(screen.queryByText("Select a channel to start watching")).not.toBeInTheDocument();
		expect(fakeMpv.actions.load).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Resume from 30:00" }));
		await flush();
		expect(resumePrompt()).not.toBeInTheDocument();
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(MOVIE_URL, 1800);
		// mpv reports the start of the file before the seek lands.
		await setMpv({ state: paused(MOVIE_URL, 2, 3600) });
		expect(tauri.savePlaybackPosition).not.toHaveBeenCalled();
		expect(tauri.deletePlaybackPosition).not.toHaveBeenCalled();
		await setMpv({ state: paused(MOVIE_URL, 1801, 3600) });
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY, 1801, 3600);
	});

	it("resumes without asking when the viewer already chose to", async () => {
		remember(saved(MOVIE_KEY, 1800, 3600));
		await openItem(lanternKeeper(), { resume: true });
		expect(resumePrompt()).not.toBeInTheDocument();
		expect(fakeMpv.actions.load).toHaveBeenCalledExactlyOnceWith(MOVIE_URL, 1800);
	});

	it("forgets the saved spot and plays from the beginning on start over", async () => {
		remember(saved(MOVIE_KEY, 1800, 3600));
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Start over" }));
		await flush();
		expect(tauri.deletePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY);
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(MOVIE_URL, undefined);
	});

	it("goes back to where the movie was opened from when the viewer cancels", async () => {
		remember(saved(MOVIE_KEY, 1800, 3600));
		await openItem(lanternKeeper(), { from: "/playlists" });
		await press("Escape");
		expect(screen.getByText("Playlists")).toBeInTheDocument();
		expect(fakeMpv.actions.load).not.toHaveBeenCalled();
		expect(fakeMpv.actions.play).not.toHaveBeenCalled();
	});

	it("cancels on Escape wherever focus is", async () => {
		remember(saved(MOVIE_KEY, 1800, 3600));
		await openItem(lanternKeeper(), { from: "/playlists" });
		act(() => playerArea().focus());
		await press("Escape");
		expect(screen.getByText("Playlists")).toBeInTheDocument();
	});

	it.each([
		["too little was watched", 20],
		["the movie was nearly over", 3500],
	])("doesn't offer to resume when %s", async (_, position) => {
		remember(saved(MOVIE_KEY, position, 3600));
		await openItem(lanternKeeper());
		expect(resumePrompt()).not.toBeInTheDocument();
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(MOVIE_URL, undefined);
	});

	it("pauses the episode playing while it asks, and plays it again on cancel", async () => {
		remember(saved("series:show:s1e2", 600, 1300));
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 300, 1300) });
		fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
		await flush();
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith("series:show:s1e1", 300, 1300);
		expect(fakeMpv.actions.pause).toHaveBeenCalledTimes(1);
		expect(resumePrompt()).toBeInTheDocument();
		await press("Escape");
		expect(resumePrompt()).not.toBeInTheDocument();
		expect(fakeMpv.actions.play).toHaveBeenCalledTimes(1);
		expect(screen.getByText("Show S01E01 Pilot")).toBeInTheDocument();
		expect(loadedUrls()).toEqual([ep1.url]);
	});

	it("plays the episode again when the prompt for the next one is cancelled near its end", async () => {
		remember(saved("series:show:s1e2", 600, 1300));
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 1297, 1300) });
		await press("n");
		// The prompt pauses episode one in its last seconds.
		await setMpv({ state: paused(ep1.url, 1297, 1300) });
		expect(screen.getAllByRole("dialog")).toHaveLength(1);
		await press("Escape");
		expect(resumePrompt()).not.toBeInTheDocument();
		expect(fakeMpv.actions.play).toHaveBeenCalledTimes(1);
		expect(loadedUrls()).toEqual([ep1.url]);
	});

	it("resumes the next episode where it was stopped", async () => {
		remember(saved("series:show:s1e2", 600, 1300));
		await openItem(ep1, { episodes: [ep1, ep2] });
		await press("n");
		fireEvent.click(screen.getByRole("button", { name: "Resume from 10:00" }));
		await flush();
		expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(ep2.url, 600);
		expect(screen.getByText("Show S01E02 Second")).toBeInTheDocument();
	});

	it("takes the episode list that came with an episode it resumes", async () => {
		remember(saved("series:show:s1e1", 600, 1300));
		await openItem(ep1, { episodes: [ep1, ep2] });
		fireEvent.click(screen.getByRole("button", { name: "Resume from 10:00" }));
		await flush();
		fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
		await flush();
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
	});

	it("keeps the episode list of what plays when the prompt for another episode is cancelled", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 300, 1300) });
		await goToPage("/");
		remember(saved("series:show:s1e3", 600, 1300));
		await goTo({ url: ep3.url, channel: ep3, seriesEpisodes: [ep3] });
		await press("Escape");
		expect(resumePrompt()).not.toBeInTheDocument();

		await goToPage("/player");
		expect(screen.getByText("Show S01E01 Pilot")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
		await flush();
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
	});

	it("ignores the player's keys while the prompt is up", async () => {
		remember(saved(MOVIE_KEY, 1800, 3600));
		await openItem(lanternKeeper());
		await press("k");
		await press("f");
		expect(fakeMpv.actions.play).not.toHaveBeenCalled();
		expect(fullscreenSpy).not.toHaveBeenCalled();
		expect(resumePrompt()).toBeInTheDocument();
	});

	it("doesn't pause what plays when the page closed before the prompt could show", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 900, 3600) });
		await goToPage("/");
		const lookup = deferred<PlaybackPosition | null>();
		tauri.getPlaybackPosition.mockReturnValue(lookup.promise);
		await goTo({ url: harborLights().url, channel: harborLights() });
		await goToPage("/");
		await act(async () => lookup.resolve(saved("movie:harbor lights", 1800, 3600)));
		await flush();
		expect(fakeMpv.actions.pause).not.toHaveBeenCalled();
		expect(loadedUrls()).toEqual([MOVIE_URL]);
	});

	it("plays what was picked last when lookups finish out of order", async () => {
		const slow = deferred<PlaybackPosition | null>();
		tauri.getPlaybackPosition.mockImplementation(async (key) =>
			key === "series:show:s1e3" ? slow.promise : null
		);
		await openItem(ep2, { episodes: [ep1, ep2, ep3] });
		await press("n");
		await press("p");
		await act(async () => slow.resolve(null));
		await flush();
		expect(loadedUrls()).toEqual([ep2.url, ep1.url]);
		expect(screen.getByText("Show S01E01 Pilot")).toBeInTheDocument();
	});
});

describe("Play with nothing loaded", () => {
	/** Plays `channel` for `seconds` of `duration`, then stops it as a link to
	 *  another device does, and ends the link. */
	const stopForAnother = async (channel: Channel, seconds: number, duration: number) => {
		await openItem(channel);
		await setMpv({ state: playing(channel.url, seconds, duration) });
		const link = {
			id: 1,
			phase: { phase: "connected" },
			destination: createCinetteDestination("dev1", "Den Mac", async () => undefined),
		} as unknown as Link;
		act(() => fakeRemote.set(link));
		await flush();
		expect(fakeMpv.actions.stop).toHaveBeenCalled();
		await setMpv({ state: idleState() });
		act(() => fakeRemote.set(null));
		await flush();
		fakeMpv.actions.load.mockClear();
	};

	const pressPlay = async () => {
		fireEvent.click(screen.getByRole("button", { name: "Play" }));
		await flush();
	};

	it.each([
		["a movie from where it stopped", () => lanternKeeper(), 900, 5400, 900],
		["a movie stopped right after it started", () => lanternKeeper(), 12, 5400, 12],
		["a movie that was over from the beginning", () => lanternKeeper(), 5390, 5400, undefined],
		["a channel live", () => makeNewsChannel(), 340, 0, undefined],
	])("starts %s", async (_, channel, seconds, duration, at) => {
		await stopForAnother(channel(), seconds, duration);
		await pressPlay();
		expect(fakeMpv.actions.load.mock.calls).toStrictEqual([[channel().url, at]]);
		expect(fakeMpv.actions.play).not.toHaveBeenCalled();
		expect(resumePrompt()).toBeNull();
	});

	it("starts what played last from its saved place on a page opened since", async () => {
		sessionStorage.setItem("mvp_lastChannel", JSON.stringify(lanternKeeper()));
		remember(saved(MOVIE_KEY, 1800, 3600));
		renderPlayer(null);
		await flush();
		await pressPlay();
		expect(fakeMpv.actions.load.mock.calls).toStrictEqual([[MOVIE_URL, 1800]]);
	});

	it("takes Space and a device controlling this one too", async () => {
		await stopForAnother(lanternKeeper(), 900, 5400);
		await press(" ");
		expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(MOVIE_URL, 900);
		await act(() => getMountedPlayer()!.play());
		expect(fakeMpv.actions.load).toHaveBeenCalledTimes(2);
	});

	it("only plays on while a stream is loaded or opening, or with no item", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: paused(MOVIE_URL, 900, 5400) });
		await pressPlay();
		expect(fakeMpv.actions.play).toHaveBeenCalledTimes(1);
		await setMpv({ state: idleState(), opening: true });
		await press(" ");
		expect(fakeMpv.actions.play).toHaveBeenCalledTimes(2);
		expect(loadedUrls()).toEqual([MOVIE_URL]);
		cleanup();
		sessionStorage.clear();
		await setMpv({ opening: false });
		renderPlayer(null);
		await flush();
		await press(" ");
		expect(fakeMpv.actions.play).toHaveBeenCalledTimes(3);
		expect(loadedUrls()).toEqual([MOVIE_URL]);
	});

	it("gives way to a newer start, or to the page closing, while it looks up the place", async () => {
		sessionStorage.setItem("mvp_lastChannel", JSON.stringify(lanternKeeper()));
		const lookups = [deferred<PlaybackPosition | null>(), deferred<PlaybackPosition | null>()];
		tauri.getPlaybackPosition
			.mockReturnValueOnce(lookups[0].promise)
			.mockResolvedValueOnce(null)
			.mockReturnValueOnce(lookups[1].promise);
		renderPlayer(null);
		await flush();
		await pressPlay();
		await goTo({ url: harborLights().url, channel: harborLights() });
		await act(async () => lookups[0].resolve(null));
		await flush();
		expect(loadedUrls()).toEqual([harborLights().url]);
		await pressPlay();
		await goToPage("/");
		await act(async () => lookups[1].resolve(null));
		await flush();
		expect(loadedUrls()).toEqual([harborLights().url]);
	});

	it("replaces a start still looking up its place, and later starts still work", async () => {
		sessionStorage.setItem("mvp_lastChannel", JSON.stringify(lanternKeeper()));
		const slow = deferred<PlaybackPosition | null>();
		tauri.getPlaybackPosition.mockImplementation(async (key) =>
			key === MOVIE_KEY ? null : slow.promise
		);
		renderPlayer(null);
		await flush();
		await goTo({ url: harborLights().url, channel: harborLights() });
		await pressPlay();
		await goTo({ url: NEWS_URL, channel: makeNewsChannel() });
		await act(async () => slow.resolve(null));
		await flush();
		expect(loadedUrls()).toEqual([MOVIE_URL, NEWS_URL]);
	});

	it("leaves a stream that won't open to the player's own error", async () => {
		await stopForAnother(lanternKeeper(), 900, 5400);
		fakeMpv.actions.load.mockRejectedValueOnce(new Error("can't open it"));
		await pressPlay();
		expect(loadedUrls()).toEqual([MOVIE_URL]);
	});
});

/** The player's destination, once the player has rendered. */
const destination = () => {
	if (!local.destination) throw new Error("The player hasn't rendered");
	return local.destination;
};

/** Plays `channel` through the player's destination and lets it settle. */
const loadThrough = async (channel: Channel, startAt?: number, episodes?: Channel[]) => {
	await act(() => destination().load({ kind: "local", channel, episodes }, { startAt }));
	await flush();
};

describe("loading through the destination", () => {
	it("starts where it's asked to, without offering to resume", async () => {
		remember(saved(MOVIE_KEY, 1800, 3600));
		await openItem(harborLights());
		await loadThrough(lanternKeeper(), 120);
		expect(resumePrompt()).not.toBeInTheDocument();
		expect(loadedUrls()).toEqual([harborLights().url, MOVIE_URL]);
		expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(MOVIE_URL, 120);
		expect(tauri.recordPlayStart).toHaveBeenLastCalledWith(
			"mv1",
			"The Lantern Keeper",
			null,
			"movie"
		);
	});

	it("takes over from a resume prompt on screen", async () => {
		remember(saved(MOVIE_KEY, 1800, 3600));
		await openItem(lanternKeeper());
		expect(resumePrompt()).toBeInTheDocument();
		await loadThrough(harborLights(), 30);
		expect(resumePrompt()).not.toBeInTheDocument();
		expect(loadedUrls()).toEqual([harborLights().url]);
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(harborLights().url, 30);
	});

	it("saves where the last item got to first", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 700, 3600) });
		expect(tauri.savePlaybackPosition).not.toHaveBeenCalled();
		await loadThrough(harborLights());
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY, 700, 3600);
	});

	it("wins over a start still looking up its resume point, and later starts still work", async () => {
		const slow = deferred<PlaybackPosition | null>();
		tauri.getPlaybackPosition.mockImplementation(async (key) =>
			key === MOVIE_KEY ? slow.promise : null
		);
		await openItem(harborLights());
		await goTo({ url: MOVIE_URL, channel: lanternKeeper() });
		await loadThrough(makeNewsChannel());
		await goTo({ url: harborLights().url, channel: harborLights() });
		await act(async () => slow.resolve(saved(MOVIE_KEY, 1800, 3600)));
		await flush();
		expect(resumePrompt()).not.toBeInTheDocument();
		expect(loadedUrls()).toEqual([harborLights().url, NEWS_URL, harborLights().url]);
	});

	it("lists the episodes of the series that came with an episode", async () => {
		await openItem(harborLights());
		await loadThrough(ep2);
		expect(screen.queryByRole("button", { name: "Previous episode" })).not.toBeInTheDocument();
		await loadThrough(ep2, undefined, [ep1, ep2, ep3]);
		expect(screen.getByRole("button", { name: "Previous episode" })).toBeInTheDocument();
		await press("n");
		expect(loadedUrls()).toEqual([harborLights().url, ep2.url, ep2.url, ep3.url]);
	});

	it("waits for mpv to open the item, and passes on a failure", async () => {
		await openItem(harborLights());
		const opening = deferred();
		fakeMpv.actions.load.mockReturnValueOnce(opening.promise);
		let done = false;
		let loading: Promise<void> = Promise.resolve();
		act(() => {
			loading = destination()
				.load({ kind: "local", channel: lanternKeeper() })
				.then(() => {
					done = true;
				});
		});
		await flush();
		expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(MOVIE_URL, undefined);
		expect(done).toBe(false);
		await act(async () => {
			opening.resolve();
			await loading;
		});
		expect(done).toBe(true);
		fakeMpv.actions.load.mockRejectedValueOnce(new Error("can't open it"));
		await act(() =>
			expect(destination().load({ kind: "local", channel: harborLights() })).rejects.toThrow(
				"can't open it"
			)
		);
	});
});

describe("saving progress", () => {
	it("saves every few seconds while playing", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = new Date("2026-03-01T20:00:00Z").getTime();
		vi.setSystemTime(start);
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
		vi.setSystemTime(start + 4000);
		await setMpv({ state: playing(MOVIE_URL, 104, 3600) });
		expect(tauri.savePlaybackPosition).not.toHaveBeenCalled();
		vi.setSystemTime(start + 5000);
		await setMpv({ state: playing(MOVIE_URL, 105, 3600) });
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY, 105, 3600);
		vi.setSystemTime(start + 6000);
		await setMpv({ state: playing(MOVIE_URL, 106, 3600) });
		expect(tauri.savePlaybackPosition).toHaveBeenCalledTimes(1);
	});

	it("saves as soon as the viewer pauses", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
		expect(tauri.savePlaybackPosition).not.toHaveBeenCalled();
		await setMpv({ state: paused(MOVIE_URL, 100, 3600) });
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY, 100, 3600);
	});

	it("forgets the spot of a movie stopped in the first seconds", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: paused(MOVIE_URL, 20, 3600) });
		expect(tauri.deletePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY);
		expect(tauri.savePlaybackPosition).not.toHaveBeenCalled();
		expect(tauri.markPositionFinished).not.toHaveBeenCalled();
	});

	it("keeps a movie stopped at the end as finished, so it isn't offered to resume", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: paused(MOVIE_URL, 3590, 3600) });
		expect(tauri.markPositionFinished).toHaveBeenCalledWith(MOVIE_KEY, 3600);
		expect(tauri.deletePlaybackPosition).not.toHaveBeenCalled();
		expect(tauri.savePlaybackPosition).not.toHaveBeenCalled();
	});

	it("ignores what mpv reports about another stream", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: paused("http://elsewhere.example.test/other.mkv", 700, 3600) });
		expect(tauri.savePlaybackPosition).not.toHaveBeenCalled();
	});

	it("saves once, records the end of play and goes to the channel list on stop", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 700, 3600) });
		fireEvent.click(screen.getByRole("button", { name: "Stop" }));
		await flush();
		expect(fakeMpv.actions.stop).toHaveBeenCalledTimes(1);
		expect(screen.getByText("Channel list")).toBeInTheDocument();
		expect(tauri.savePlaybackPosition.mock.calls).toEqual([[MOVIE_KEY, 700, 3600]]);
		expect(tauri.recordPlayEnd).toHaveBeenCalledTimes(1);
		expect(tauri.recordPlayEnd).toHaveBeenCalledWith("mv1", expect.any(Number));
	});

	it("saves and records the end of play when the viewer leaves for another page", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 700, 3600) });
		await goToPage("/playlists");
		expect(screen.getByText("Playlists")).toBeInTheDocument();
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY, 700, 3600);
		expect(tauri.recordPlayEnd).toHaveBeenCalledWith("mv1", expect.any(Number));
		expect(tauri.handOffProgress).toHaveBeenLastCalledWith({
			key: MOVIE_KEY,
			url: MOVIE_URL,
			pendingStart: null,
		});
		expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
	});

	it("hands saving to the app while the page is hidden and takes it back when shown", async () => {
		await openItem(lanternKeeper());
		expect(tauri.handOffProgress).toHaveBeenLastCalledWith(null);
		await setMpv({ state: playing(MOVIE_URL, 700, 3600) });
		await setVisibility("hidden");
		expect(tauri.handOffProgress).toHaveBeenLastCalledWith({
			key: MOVIE_KEY,
			url: MOVIE_URL,
			pendingStart: null,
		});
		await setVisibility("visible");
		expect(tauri.handOffProgress).toHaveBeenLastCalledWith(null);
		// The position held from before is stale, so leaving doesn't save it over the newer one.
		await goToPage("/playlists");
		expect(tauri.savePlaybackPosition).not.toHaveBeenCalled();
	});

	it("clears the channel list search after a minute of watching", async () => {
		saveBrowseSearch("lantern");
		await openItem(lanternKeeper());
		for (let position = 0; position <= 60; position += 4) {
			await setMpv({ state: playing(MOVIE_URL, position, 3600) });
		}
		expect(consumeBrowseState().search).toBe("");
	});

	it.each([
		["seeking", (position: number) => playing(MOVIE_URL, position * 8, 3600)],
		["paused", (position: number) => paused(MOVIE_URL, position, 3600)],
	])("keeps the channel list search when the time was spent %s", async (_, report) => {
		saveBrowseSearch("lantern");
		await openItem(lanternKeeper());
		for (let position = 0; position <= 80; position += 4) {
			await setMpv({ state: report(position) });
		}
		expect(consumeBrowseState().search).toBe("lantern");
	});
});

describe("episodes", () => {
	it("steps through the episodes in order with the keys and the buttons", async () => {
		await openItem(ep1, { episodes: [ep3, ep1, ep2] });
		expect(screen.queryByRole("button", { name: "Previous episode" })).not.toBeInTheDocument();
		await press("n");
		await press("n");
		expect(screen.queryByRole("button", { name: "Next episode" })).not.toBeInTheDocument();
		await press("n");
		await press("p");
		fireEvent.click(screen.getByRole("button", { name: "Previous episode" }));
		await flush();
		expect(loadedUrls()).toEqual([ep1.url, ep2.url, ep3.url, ep2.url, ep1.url]);
		expect(screen.getByText("Show S01E01 Pilot")).toBeInTheDocument();
	});

	it("skips another copy of the same episode and offers it as a second source", async () => {
		await openItem(ep1, { episodes: [ep1, ep1Mirror, ep2] });
		fireEvent.click(screen.getByRole("button", { name: "Source" }));
		expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
		fireEvent.click(screen.getByRole("menuitemradio", { name: /^Source 2/ }));
		expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(ep1Mirror.url, undefined, true);
		await press("n");
		expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(ep2.url, undefined);
	});

	it("finds the episodes in the channel list when none came with the episode", async () => {
		env.channels = [ep2, ep1];
		await openItem(ep1);
		fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
		await flush();
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
	});

	it("knows which episode plays when it was opened from a list with other ids", async () => {
		const recent = makeEpisode(1, 2, "Second", { id: "recent-s1e2" });
		await openItem(recent, { episodes: [ep1, ep2, ep3] });
		expect(screen.getByRole("button", { name: "Previous episode" })).toBeInTheDocument();
		await press("n");
		expect(loadedUrls()).toEqual([ep2.url, ep3.url]);
	});

	it("plays the next episode when one ends", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 1296, 1300) });
		await setMpv({ state: ended(ep1.url, 1300) });
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
		expect(screen.getByText("Show S01E02 Second")).toBeInTheDocument();
	});

	it("stays on the last frame when autoplay is off", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		fireEvent.click(screen.getByRole("button", { name: "Autoplay on" }));
		expect(screen.getByRole("button", { name: "Autoplay off" })).toBeInTheDocument();
		await setMpv({ state: playing(ep1.url, 1296, 1300) });
		await setMpv({ state: ended(ep1.url, 1300) });
		expect(loadedUrls()).toEqual([ep1.url]);
		expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
	});

	it("keeps autoplay off for the next show too", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		fireEvent.click(screen.getByRole("button", { name: "Autoplay on" }));
		cleanup();
		await openItem(ep1, { episodes: [ep1, ep2] });
		expect(screen.getByRole("button", { name: "Autoplay off" })).toBeInTheDocument();
	});

	it("starts a movie over when Play is pressed at its end", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: ended(MOVIE_URL, 3600) });
		await press(" ");
		expect(fakeMpv.actions.seek).toHaveBeenCalledWith(0);
		expect(fakeMpv.actions.play).toHaveBeenCalledTimes(1);
	});

	it("starts an address without details over at its end", async () => {
		renderPlayer({ url: "http://vod.example.test/clip.mp4", channelName: "Clip" });
		await flush();
		await setMpv({ state: ended("http://vod.example.test/clip.mp4", 60) });
		await press(" ");
		expect(fakeMpv.actions.seek).toHaveBeenCalledWith(0);
	});

	it.each([
		["a movie paused before its end", lanternKeeper, () => paused(MOVIE_URL, 60, 3600)],
		["a channel", makeNewsChannel, () => ended(NEWS_URL, 3600)],
	])("only plays on from %s", async (_what, item, state) => {
		await openItem(item());
		await setMpv({ state: state() });
		await press(" ");
		expect(fakeMpv.actions.seek).not.toHaveBeenCalled();
		expect(fakeMpv.actions.play).toHaveBeenCalledTimes(1);
	});

	describe("on a TV, when a video ends", () => {
		beforeEach(() => {
			env.os = "android";
			window.__CINETTE_TV__ = true;
		});

		afterEach(() => {
			delete window.__CINETTE_TV__;
		});

		const finish = async (url: string) => {
			await setMpv({ state: playing(url, 1296, 1300) });
			await setMpv({ state: ended(url, 1300) });
		};

		const expectLeft = () => {
			expect(fakeMpv.actions.stop).toHaveBeenCalledTimes(1);
			expect(screen.getByText("Channel list")).toBeInTheDocument();
		};

		it("goes back to where a movie was opened from", async () => {
			await openItem(lanternKeeper());
			await finish(MOVIE_URL);
			expectLeft();
		});

		it("goes back after the last episode", async () => {
			await openItem(ep2, { episodes: [ep1, ep2] });
			await finish(ep2.url);
			expectLeft();
		});

		it("goes back when autoplay is off, with an episode to go on to", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			await openTvTray();
			fireEvent.click(tvTile("Autoplay"));
			await finish(ep1.url);
			expect(loadedUrls()).toEqual([ep1.url]);
			expectLeft();
		});

		it("stays to play the next episode", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			await finish(ep1.url);
			expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
			expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
		});

		it("stays for a device controlling it, which chooses what's next", async () => {
			tauri.remoteSessions.mockResolvedValue([
				{
					sessionId: "s1",
					deviceId: "d1",
					name: "Phone",
					deviceType: "iphone",
					connected: true,
				},
			]);
			await openItem(lanternKeeper());
			await finish(MOVIE_URL);
			expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
			expect(screen.queryByText("Channel list")).not.toBeInTheDocument();
		});

		it("stays when it comes back to a video that ended on another page", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: ended(MOVIE_URL, 1300) });
			expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
		});
	});

	it("doesn't go on to the next episode when the viewer pauses part way", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 600, 1300) });
		await setMpv({ state: paused(ep1.url, 600, 1300) });
		expect(loadedUrls()).toEqual([ep1.url]);
	});

	it("doesn't go on to the next episode when the viewer pauses near the end", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 1297, 1300) });
		await setMpv({ state: paused(ep1.url, 1297, 1300) });
		expect(loadedUrls()).toEqual([ep1.url]);
	});

	it("doesn't skip a second episode when next is pressed close to the end", async () => {
		await openItem(ep1, { episodes: [ep1, ep2, ep3] });
		await setMpv({ state: playing(ep1.url, 1299, 1300) });
		await press("n");
		// A poll sent before the load reports the end of episode one.
		await setMpv({ state: ended(ep1.url, 1300) });
		// Loading episode two stops episode one.
		await setMpv({
			state: {
				isPlaying: false,
				isPaused: false,
				currentUrl: ep2.url,
				position: 0,
				duration: 0,
				reachedEnd: false,
			},
		});
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
	});

	it("doesn't take being near the end of one episode for being near the end of the next", async () => {
		await openItem(ep1, { episodes: [ep1, ep2, ep3] });
		await setMpv({ state: playing(ep1.url, 1299, 1300) });
		await press("n");
		// The first report about episode two already says it ended.
		await setMpv({ state: ended(ep2.url, 1300) });
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
	});

	it("doesn't go on to the next episode for an end reached while the viewer was on another page", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 1290, 1300) });
		await goToPage("/playlists");
		// The episode ends while the viewer is away. Back on the player, the
		// state starts out empty and the first poll reports the end.
		await setMpv({ state: idleState() });
		await goToPage("/player");
		await setMpv({ state: ended(ep1.url, 1300) });
		expect(screen.getByText("Show S01E01 Pilot")).toBeInTheDocument();
		expect(loadedUrls()).toEqual([ep1.url]);
		// Seeking back and playing to the end again does go on.
		await setMpv({ state: playing(ep1.url, 1296, 1300) });
		await setMpv({ state: ended(ep1.url, 1300) });
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
	});

	it("doesn't go on to the next episode for an end reached while the app was in the background", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 600, 1300) });
		// iOS sends no polls while the app is in the background, though the
		// answer to one sent just before can land after the page is hidden.
		// The first poll after the app comes back reports the end.
		await setVisibility("hidden");
		await setMpv({ state: playing(ep1.url, 601, 1300) });
		await setVisibility("visible");
		await setMpv({ state: ended(ep1.url, 1300) });
		expect(loadedUrls()).toEqual([ep1.url]);
	});

	it("goes on to the next episode when the app comes back before the end", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 600, 1300) });
		await setVisibility("hidden");
		await setVisibility("visible");
		await setMpv({ state: playing(ep1.url, 1296, 1300) });
		await setMpv({ state: ended(ep1.url, 1300) });
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
	});

	it("goes on to the next episode for an end reached in a hidden window that still polls", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 600, 1300) });
		await setVisibility("hidden");
		await setMpv({ state: playing(ep1.url, 1296, 1300) });
		await setMpv({ state: ended(ep1.url, 1300) });
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
	});

	it.each([
		["10 seconds", 1290, [ep1.url, ep2.url]],
		["11 seconds", 1289, [ep1.url]],
	])("counts an end as seen coming from a poll %s before it", async (_, position, urls) => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, position, 1300) });
		await setMpv({ state: ended(ep1.url, 1300) });
		expect(loadedUrls()).toEqual(urls);
	});

	it("doesn't go on to the next episode for an end seen coming before a seek back", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 1296, 1300) });
		await setMpv({ state: playing(ep1.url, 600, 1300) });
		// It plays on to the end in the background, where iOS sends no polls.
		await setVisibility("hidden");
		await setVisibility("visible");
		await setMpv({ state: ended(ep1.url, 1300) });
		expect(loadedUrls()).toEqual([ep1.url]);
	});

	it("doesn't go on to the next episode when the length isn't known", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 0, 0) });
		await setMpv({ state: ended(ep1.url, 0) });
		expect(loadedUrls()).toEqual([ep1.url]);
	});

	it.each([
		["goes on", 30_000, [ep1.url, ep2.url]],
		["doesn't go on", 30_001, [ep1.url]],
	])(
		"%s to the next episode when the app was in the background for %i ms of its last seconds",
		async (_, away, urls) => {
			vi.useFakeTimers({ toFake: ["Date"] });
			const start = new Date("2026-03-01T20:00:00Z").getTime();
			vi.setSystemTime(start);
			await openItem(ep1, { episodes: [ep1, ep2] });
			await setMpv({ state: playing(ep1.url, 1292, 1300) });
			await setVisibility("hidden");
			vi.setSystemTime(start + away);
			await setVisibility("visible");
			await setMpv({ state: ended(ep1.url, 1300) });
			expect(loadedUrls()).toEqual(urls);
		}
	);

	it("goes on to the next episode after a long pause in its last seconds", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = new Date("2026-03-01T20:00:00Z").getTime();
		vi.setSystemTime(start);
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: paused(ep1.url, 1295, 1300) });
		// Polls keep coming once a second while it's paused.
		vi.setSystemTime(start + 60_000);
		await setMpv({ state: paused(ep1.url, 1295, 1300) });
		vi.setSystemTime(start + 61_000);
		await setMpv({ state: playing(ep1.url, 1296, 1300) });
		vi.setSystemTime(start + 65_000);
		await setMpv({ state: ended(ep1.url, 1300) });
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
	});

	it("asks about the next episode once when its resume prompt is cancelled", async () => {
		remember(saved("series:show:s1e2", 600, 1300));
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 1296, 1300) });
		await setMpv({ state: ended(ep1.url, 1300) });
		expect(resumePrompt()).toBeInTheDocument();
		await press("Escape");
		// Episode one still sits at its end, and each poll says so.
		await setMpv({ state: ended(ep1.url, 1300) });
		await setMpv({ state: ended(ep1.url, 1300) });
		expect(resumePrompt()).not.toBeInTheDocument();
		expect(
			tauri.getPlaybackPosition.mock.calls.filter(([key]) => key === "series:show:s1e2")
		).toHaveLength(1);
	});
});

describe("switching sources", () => {
	it("keeps the position and saves progress under the same movie", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 880, 3600) });
		fakeMpv.actions.getLastKnownPosition.mockReturnValue(900);
		pickSource(2);
		await flush();
		expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(MIRROR_URL, 900, true);
		expect(tauri.savePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY, 880, 3600);
		expect(tauri.savePlaybackPosition.mock.invocationCallOrder[0]).toBeLessThan(
			fakeMpv.actions.load.mock.invocationCallOrder[1]
		);
		await setMpv({ state: paused(MIRROR_URL, 950, 3600) });
		expect(tauri.savePlaybackPosition).toHaveBeenLastCalledWith(MOVIE_KEY, 950, 3600);
		fireEvent.click(screen.getByRole("button", { name: "Source" }));
		expect(screen.getByRole("menuitemradio", { name: /^Source 2/ })).toHaveAttribute(
			"aria-checked",
			"true"
		);
	});

	it("does nothing when the source already playing is picked", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 880, 3600) });
		pickSource(1);
		await flush();
		expect(loadedUrls()).toEqual([MOVIE_URL]);
		expect(tauri.savePlaybackPosition).not.toHaveBeenCalled();
	});

	it("starts a live channel's backup stream from now", async () => {
		const backup = "http://backup.example.test/news24.ts";
		await openItem(makeNewsChannel({ sources: [backup] }));
		pickSource(2);
		expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(backup, undefined, true);
		expect(fakeMpv.actions.getLastKnownPosition).not.toHaveBeenCalled();
	});

	it("isn't undone by a download lookup that finishes afterwards", async () => {
		const lookup = deferred<string | null>();
		tauri.resolveLocalDownload.mockReturnValue(lookup.promise);
		await openItem(lanternKeeper());
		pickSource(2);
		await act(async () => lookup.resolve(DOWNLOADED_MOVIE));
		await flush();
		// Nothing of this movie loaded before, so mpv drops what it kept.
		expect(fakeMpv.actions.load.mock.calls).toEqual([[MIRROR_URL, undefined, false]]);
	});
});

/** Opens the movie with an intro from 60 to 120 seconds. */
const openWithIntro = async () => {
	tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
	tauri.getSkipSegments.mockResolvedValue([makeSegment()]);
	await openItem(lanternKeeper());
};

/** Plays the movie through these positions, one poll each. */
const playThrough = async (positions: number[], url = MOVIE_URL, duration = 3600) => {
	for (const position of positions) await setMpv({ state: playing(url, position, duration) });
};

describe("skipping intros and credits", () => {
	it("offers a Skip intro button during the intro", async () => {
		await openWithIntro();
		await playThrough([30]);
		expect(tauri.getSkipSegments).toHaveBeenCalledWith("tt9000001", null, null, 3600);
		expect(screen.queryByRole("button", { name: "Skip intro" })).not.toBeInTheDocument();
		await playThrough([61]);
		fireEvent.click(screen.getByRole("button", { name: "Skip intro" }));
		expect(fakeMpv.actions.seek).toHaveBeenCalledWith(120);
	});

	it("gives the keys back to the player when the focused skip button goes away", async () => {
		await openWithIntro();
		await playThrough([61]);
		act(() => screen.getByRole("button", { name: "Skip intro" }).focus());
		await playThrough([121]);
		expect(screen.queryByRole("button", { name: "Skip intro" })).not.toBeInTheDocument();
		expect(playerArea()).toHaveFocus();
		await press("k");
		expect(fakeMpv.actions.pause).toHaveBeenCalledTimes(1);
	});

	it("takes Enter for the skip only while the button shows", async () => {
		await openWithIntro();
		await playThrough([30]);
		expect(await press("Enter")).toBe(true);
		expect(fakeMpv.actions.seek).not.toHaveBeenCalled();
		await playThrough([61]);
		expect(await press("Enter")).toBe(false);
		expect(fakeMpv.actions.seek).toHaveBeenCalledWith(120);
	});

	it("skips the intro on its own when set to, and can undo it", async () => {
		writeSkipSegmentMode("opening", "auto");
		await openWithIntro();
		await playThrough([50, 53, 56, 59, 62]);
		expect(fakeMpv.actions.seek).toHaveBeenCalledWith(118);
		expect(screen.getByText("Skipped intro", { selector: "span" })).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Undo" }));
		expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(62);
	});

	it("doesn't look up skip times when skipping is off", async () => {
		writeSkipSegmentMode("opening", "off");
		writeSkipSegmentMode("ending", "off");
		await openWithIntro();
		await playThrough([30, 61]);
		expect(tauri.getSkipSegments).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: "Skip intro" })).not.toBeInTheDocument();
	});

	it("waits to skip on its own while the info drawer is open", async () => {
		writeSkipSegmentMode("opening", "auto");
		await openWithIntro();
		await playThrough([50, 53, 56, 59]);
		await press("i");
		await playThrough([62, 63]);
		expect(fakeMpv.actions.seek).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Close details" }));
		await flush();
		expect(fakeMpv.actions.seek).toHaveBeenCalledWith(118);
	});

	describe("at the credits", () => {
		/** Plays episode one into its credits, which run to the end. */
		const reachCredits = async () => {
			writeSkipSegmentMode("ending", "auto");
			tauri.fetchOmdbData.mockResolvedValue(showOmdb());
			const credits: SkipSegment = makeSegment({
				kind: "credits",
				start: 1240,
				end: 1300,
				autoFrom: 1242,
				autoTo: null,
			});
			tauri.getSkipSegments.mockResolvedValue([credits]);
			await openItem(ep1, { episodes: [ep1, ep2] });
			await playThrough([1230, 1233, 1236, 1239, 1242], ep1.url, 1300);
			expect(tauri.getSkipSegments).toHaveBeenCalledWith("tt9000002", 1, 1, 1300);
		};

		it("counts down to the next episode and plays it", async () => {
			await reachCredits();
			fireEvent.animationEnd(screen.getByTestId("countdown-fill"));
			await flush();
			expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
		});

		it("stays on the credits when the viewer wants to watch them", async () => {
			await reachCredits();
			fireEvent.click(screen.getByRole("button", { name: "Watch credits" }));
			await flush();
			expect(screen.queryByTestId("countdown-fill")).not.toBeInTheDocument();
			expect(loadedUrls()).toEqual([ep1.url]);
		});

		it("goes to the next episode at once on Enter", async () => {
			await reachCredits();
			expect(await press("Enter")).toBe(false);
			expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
		});
	});
});

describe("keyboard shortcuts", () => {
	it("plays with Space and pauses with K", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: paused(MOVIE_URL, 10, 3600) });
		await press(" ");
		expect(fakeMpv.actions.play).toHaveBeenCalledTimes(1);
		await setMpv({ state: playing(MOVIE_URL, 10, 3600) });
		await press("k");
		expect(fakeMpv.actions.pause).toHaveBeenCalledTimes(1);
	});

	it("plays and pauses with the media keys", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 10, 3600) });
		expect(await press("MediaPlay")).toBe(false);
		expect(fakeMpv.actions.play).toHaveBeenCalledTimes(1);
		expect(await press("MediaPause")).toBe(false);
		expect(fakeMpv.actions.pause).toHaveBeenCalledTimes(1);
	});

	it("seeks with the arrows on a desktop even while a control has keyboard focus", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
		screen.getByRole("button", { name: "Skip forward 10 seconds" }).focus();
		expect(await press("ArrowRight")).toBe(false);
		expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(110);
	});

	describe("on a TV", () => {
		beforeEach(() => {
			env.os = "android";
			window.__CINETTE_TV__ = true;
		});

		afterEach(() => {
			delete window.__CINETTE_TV__;
		});

		it("plays and pauses with the center button when there's nothing to skip", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: paused(MOVIE_URL, 10, 3600) });
			expect(await press("Enter")).toBe(false);
			expect(fakeMpv.actions.play).toHaveBeenCalledTimes(1);
			await setMpv({ state: playing(MOVIE_URL, 10, 3600) });
			expect(await press("Enter")).toBe(false);
			expect(fakeMpv.actions.pause).toHaveBeenCalledTimes(1);
			// Held down, it doesn't flip back and forth.
			expect(await press("Enter", { repeat: true })).toBe(true);
			expect(fakeMpv.actions.pause).toHaveBeenCalledTimes(1);
		});

		it("takes no notice of the center button while the stream opens", async () => {
			await openItem(lanternKeeper());
			await setMpv({ opening: true });
			expect(await press("Enter")).toBe(true);
			expect(fakeMpv.actions.play).not.toHaveBeenCalled();
			expect(fakeMpv.actions.pause).not.toHaveBeenCalled();
		});

		it("opens the buttons with Down on the video, since the TV has its own volume", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			expect(await press("ArrowDown")).toBe(false);
			expect(tvButton("Pause")).toHaveFocus();
			expect(fakeMpv.actions.setVolume).not.toHaveBeenCalled();
		});

		it("shows the buttons under what plays with Up, since the TV has its own volume", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			expect(await press("ArrowUp")).toBe(false);
			expect(screen.getByRole("heading", { name: "The Lantern Keeper" })).toBeInTheDocument();
			expect(tvButton("Pause")).toHaveFocus();
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
			expect(fakeMpv.actions.setVolume).not.toHaveBeenCalled();
		});

		it("goes back to the video alone with Down from there", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			await press("ArrowUp");
			expect(await press("ArrowDown")).toBe(false);
			expect(screen.queryByRole("heading")).not.toBeInTheDocument();
			expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
			expect(playerArea()).toHaveFocus();
		});

		it("shows the tray of options with Down from the buttons, and goes back up with Up", async () => {
			await openItem(lanternKeeper());
			await openTvRow();
			expect(screen.queryByRole("toolbar", { name: "More" })).not.toBeInTheDocument();
			await press("ArrowDown");
			expect(tvTile("Source")).toHaveFocus();
			expect(tvRow()).toBeInTheDocument();
			await press("ArrowUp");
			expect(screen.queryByRole("toolbar", { name: "More" })).not.toBeInTheDocument();
			expect(tvButton("Play")).toHaveFocus();
		});

		it("still seeks with Left and Right, and says how far", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			expect(await press("ArrowRight")).toBe(false);
			expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(110);
			expect(screen.getByText("+10s")).toBeInTheDocument();
		});

		it("leaves the arrows to move between the buttons once one has focus", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			await press("ArrowDown");
			expect(await press("ArrowRight")).toBe(true);
			expect(fakeMpv.actions.seek).not.toHaveBeenCalled();
		});

		describe("as the controls show and hide", () => {
			beforeEach(() => {
				vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
			});

			it("hides them after six seconds, shows them on any key, and each key keeps them up", async () => {
				await openItem(lanternKeeper());
				await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
				wait(5999);
				expect(tvBar()).not.toHaveClass("invisible");
				wait(1);
				expect(tvBar()).toHaveClass("invisible");

				await press("q");
				expect(tvBar()).not.toHaveClass("invisible");
				wait(3000);
				await press("ArrowDown");
				wait(3000);
				await press("ArrowRight");
				wait(5999);
				expect(tvBar()).not.toHaveClass("invisible");
				wait(1);
				expect(tvBar()).toHaveClass("invisible");
			});

			it("gives the player focus back as they hide, so Left and Right seek again", async () => {
				await openItem(lanternKeeper());
				await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
				await press("ArrowDown");
				expect(tvButton("Pause")).toHaveFocus();
				wait(6000);
				expect(tvBar()).toHaveClass("invisible");
				expect(playerArea()).toHaveFocus();
				expect(await press("ArrowRight")).toBe(false);
				expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(110);
			});
		});
	});

	it("goes full screen with F or a double click", async () => {
		renderPlayer(null);
		await flush();
		await press("f");
		expect(fullscreenSpy).toHaveBeenLastCalledWith(true);
		expect(playerArea()).toHaveClass("fixed");
		fireEvent.doubleClick(screen.getByText("Select a channel to start watching"));
		expect(fullscreenSpy).toHaveBeenLastCalledWith(false);
	});

	it("mutes and unmutes with M and says which", async () => {
		await openItem(lanternKeeper());
		await press("m");
		expect(fakeMpv.actions.toggleMute).toHaveBeenCalledTimes(1);
		expect(screen.getByText("Muted")).toBeInTheDocument();
		await setMpv({ state: { volume: 0 } });
		await press("m");
		expect(screen.getByText("Unmuted")).toBeInTheDocument();
	});

	it("seeks with the arrows and adds up presses in a row", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
		await press("ArrowRight");
		expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(110);
		expect(screen.getByText("+10s")).toBeInTheDocument();
		await press("ArrowRight");
		expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(120);
		expect(screen.getByText("+20s")).toBeInTheDocument();
		await press("ArrowLeft");
		expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(90);
		expect(screen.getByText("−10s")).toBeInTheDocument();
	});

	it("skips as far as Settings says, and follows a change", async () => {
		writeSkipInterval("back", 5);
		writeSkipInterval("forward", 30);
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
		expect(screen.getByRole("button", { name: "Skip forward 30 seconds" })).toBeInTheDocument();
		await press("j");
		expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(95);
		act(() => writeSkipInterval("forward", 15));
		expect(screen.getByRole("button", { name: "Skip forward 15 seconds" })).toBeInTheDocument();
		await press("L", { shiftKey: true });
		expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(130);
	});

	it("jumps to a tenth of the way with the digits and to the start with Home", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
		await press("5");
		expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(1800);
		expect(screen.getByText("30:00")).toBeInTheDocument();
		await press("Home");
		expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(0);
		expect(screen.getByText("0:00")).toBeInTheDocument();
	});

	it("doesn't jump in a live channel, which has no length", async () => {
		await openItem(makeNewsChannel());
		await setMpv({ state: playing(NEWS_URL, 100, 0) });
		await press("5");
		expect(fakeMpv.actions.seek).not.toHaveBeenCalled();
	});

	it("keeps the volume between silent and 150 percent", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: { volume: 148 } });
		await press("ArrowUp");
		expect(fakeMpv.actions.setVolume).toHaveBeenLastCalledWith(150);
		expect(screen.getByText("Volume 150%")).toBeInTheDocument();
		await setMpv({ state: { volume: 3 } });
		await press("ArrowDown");
		expect(fakeMpv.actions.setVolume).toHaveBeenLastCalledWith(0);
		expect(screen.getByText("Volume 0%")).toBeInTheDocument();
	});

	it("keeps seeking while an arrow is held but toggles only once for a held key", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
		await press("ArrowRight", { repeat: true });
		expect(fakeMpv.actions.seek).toHaveBeenCalledTimes(1);
		await press("k", { repeat: true });
		await press("f", { repeat: true });
		expect(fakeMpv.actions.pause).not.toHaveBeenCalled();
		expect(fullscreenSpy).not.toHaveBeenCalled();
	});

	it("leaves shortcuts with Cmd or Ctrl to the system", async () => {
		await openItem(lanternKeeper());
		expect(await press("f", { metaKey: true })).toBe(true);
		expect(await press("k", { ctrlKey: true })).toBe(true);
		expect(fullscreenSpy).not.toHaveBeenCalled();
		expect(fakeMpv.actions.play).not.toHaveBeenCalled();
	});

	it("lets the viewer type in a text field", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		act(() => screen.getByRole("textbox", { name: "Search subtitles" }).focus());
		await press("k");
		await press("f");
		expect(fakeMpv.actions.play).not.toHaveBeenCalled();
		expect(fullscreenSpy).not.toHaveBeenCalled();
	});

	it("leaves Space to a button reached with Tab", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
		act(() => screen.getByRole("button", { name: "Stop" }).focus());
		expect(await press(" ")).toBe(true);
		expect(fakeMpv.actions.pause).not.toHaveBeenCalled();
	});

	it("moves the subtitles with the arrows while they're being adjusted, without seeking", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Adjust subtitles" }));
		expect(subtitleBox("Sample subtitle text").style.left).toBe("50%");
		await press("ArrowRight");
		expect(subtitleBox("Sample subtitle text").style.left).toBe("52%");
		expect(fakeMpv.actions.seek).not.toHaveBeenCalled();
	});

	it("opens and closes the shortcut list with the question mark and Escape", async () => {
		await openItem(lanternKeeper());
		await press("?");
		expect(shortcutList()).toBeInTheDocument();
		await press("k");
		expect(fakeMpv.actions.play).not.toHaveBeenCalled();
		await press("?");
		expect(shortcutList()).not.toBeInTheDocument();
		await press("?");
		await press("Escape");
		expect(shortcutList()).not.toBeInTheDocument();
		expect(screen.queryByText("Channel list")).not.toBeInTheDocument();
	});

	it("opens the shortcut list from its button and closes it with Close or a click outside", async () => {
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
		const list = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
		fireEvent.click(within(list).getByRole("button", { name: "Close" }));
		expect(shortcutList()).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Keyboard shortcuts" }));
		fireEvent.click(
			screen.getByRole("dialog", { name: "Keyboard shortcuts" }).parentElement as HTMLElement
		);
		expect(shortcutList()).not.toBeInTheDocument();
	});

	it("closes one thing at a time with Escape, then leaves the player", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		await press("f");
		await press("i");
		await press("s");
		await press("?");
		await press("Escape");
		expect(shortcutList()).not.toBeInTheDocument();
		expect(fullscreenSpy).toHaveBeenLastCalledWith(true);
		await press("Escape");
		expect(fullscreenSpy).toHaveBeenLastCalledWith(false);
		expect(
			screen.getByRole("dialog", { name: "About The Lantern Keeper" })
		).toBeInTheDocument();
		await press("Escape");
		expect(
			screen.queryByRole("dialog", { name: "About The Lantern Keeper" })
		).not.toBeInTheDocument();
		expect(screen.getByRole("dialog", { name: "Subtitle picker" })).toBeInTheDocument();
		await press("Escape");
		expect(screen.queryByRole("dialog", { name: "Subtitle picker" })).not.toBeInTheDocument();
		expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
		await press("Escape");
		expect(fakeMpv.actions.stop).toHaveBeenCalledTimes(1);
		expect(screen.getByText("Channel list")).toBeInTheDocument();
	});

	it("leaves the keys to a download confirm opened from the controls", async () => {
		env.downloads = [makeDownload({ id: "dl-7", channelId: "mv1", status: "downloading" })];
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Downloading" }));
		const confirm = screen.getByRole("dialog", { name: "Stop download?" });
		fireEvent.keyDown(confirm, { key: "k" });
		await press("k");
		expect(fakeMpv.actions.play).not.toHaveBeenCalled();
		await press("Escape");
		expect(screen.queryByRole("dialog", { name: "Stop download?" })).not.toBeInTheDocument();
		expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
		expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
		expect(tauri.stopDownload).not.toHaveBeenCalled();
	});
});

describe("showing and hiding the controls", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	});

	it("hides them after a few seconds and brings them back when the mouse moves", async () => {
		await openItem(lanternKeeper());
		act(() => vi.advanceTimersByTime(3999));
		expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
		act(() => vi.advanceTimersByTime(1));
		expect(screen.queryByText("The Lantern Keeper")).not.toBeInTheDocument();
		expect(controlBar()).toHaveClass("opacity-0");
		fireEvent.mouseMove(playerArea());
		expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
		expect(controlBar()).toHaveClass("opacity-100");
	});

	it("keeps them up for longer after a click", async () => {
		await openItem(lanternKeeper());
		act(() => vi.advanceTimersByTime(3000));
		fireEvent.click(playerArea());
		act(() => vi.advanceTimersByTime(3000));
		expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
		act(() => vi.advanceTimersByTime(1000));
		expect(screen.queryByText("The Lantern Keeper")).not.toBeInTheDocument();
	});

	it("skips back with the button on the bar and says how far for a moment", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
		fireEvent.click(screen.getByRole("button", { name: "Skip back 10 seconds" }));
		expect(fakeMpv.actions.seek).toHaveBeenCalledWith(90);
		expect(screen.getByText("\u221210s")).toBeInTheDocument();
		act(() => vi.advanceTimersByTime(900));
		expect(screen.queryByText("\u221210s")).not.toBeInTheDocument();
	});

	it("brings them back on a shortcut", async () => {
		await openItem(lanternKeeper());
		act(() => vi.advanceTimersByTime(4000));
		await press("ArrowUp");
		expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
	});

	it("stays hidden on a desktop for a key that isn't a shortcut", async () => {
		await openItem(lanternKeeper());
		act(() => vi.advanceTimersByTime(4000));
		await press("x");
		expect(controlBar()).toHaveClass("opacity-0");
	});

	it("leaves keyboard focus on a control as they hide on a desktop", async () => {
		await openItem(lanternKeeper());
		const stop = screen.getByRole("button", { name: "Stop" });
		stop.focus();
		act(() => vi.advanceTimersByTime(4000));
		expect(controlBar()).toHaveClass("opacity-0");
		expect(document.activeElement).toBe(stop);
	});

	it("keeps them up while the mouse moves over the video, and then hides them", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		await openItem(lanternKeeper());
		for (let at = 0; at < 9000; at += 100) {
			act(() => vi.advanceTimersByTime(100));
			expect(controlBar()).toHaveClass("opacity-100");
			fireEvent.mouseMove(playerArea());
		}
		act(() => vi.advanceTimersByTime(4000));
		expect(controlBar()).toHaveClass("opacity-0");
	});

	/** The seek bar's track, 1000px wide, so clientX 500 is the middle. */
	const seekTrack = () => {
		const root = screen.getByRole("slider", { name: "Seek" }).parentElement!.parentElement!;
		vi.spyOn(root, "getBoundingClientRect").mockReturnValue(box(1000, 16));
		return root.firstElementChild!;
	};

	describe("while the mouse moves over the seek bar", () => {
		beforeEach(() => {
			vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		});

		/** Moves the mouse along the bar for `ms`, up to the last move at the end of it. */
		const moveOver = (ms: number) => {
			const track = seekTrack();
			// Found once, since looking it up for each move takes most of the test.
			const bar = controlBar();
			const move = (clientX: number) => {
				fireEvent.pointerMove(track, { pointerType: "mouse", clientX });
				fireEvent.mouseMove(track, { clientX });
			};
			move(100);
			for (let at = 20; at <= ms; at += 20) {
				act(() => vi.advanceTimersByTime(20));
				// Before the next move, which would bring hidden controls back.
				expect(bar).toHaveClass("opacity-100");
				move(100 + at / 20);
			}
		};

		it("keeps them up, and hides them a few seconds after it rests there", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			act(() => vi.advanceTimersByTime(3000));
			moveOver(9000);
			act(() => vi.advanceTimersByTime(3999));
			expect(controlBar()).toHaveClass("opacity-100");
			act(() => vi.advanceTimersByTime(1));
			expect(controlBar()).toHaveClass("opacity-0");
		});

		it("hides them a few seconds after it leaves the bar", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			act(() => vi.advanceTimersByTime(3000));
			moveOver(6000);
			fireEvent.mouseMove(playerArea());
			act(() => vi.advanceTimersByTime(3999));
			expect(controlBar()).toHaveClass("opacity-100");
			act(() => vi.advanceTimersByTime(1));
			expect(controlBar()).toHaveClass("opacity-0");
		});

		it("doesn't render the player for each move", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			act(() => vi.advanceTimersByTime(3000));
			moveOver(480);
			// Only the first move of those counted.
			act(() => vi.advanceTimersByTime(3519));
			expect(controlBar()).toHaveClass("opacity-100");
			act(() => vi.advanceTimersByTime(1));
			expect(controlBar()).toHaveClass("opacity-0");
		});
	});

	describe("while the seek bar is pressed", () => {
		// jsdom has no pointer capture, which the seek bar takes on a press.
		const captured = new Set<number>();
		const saved = {
			setPointerCapture: Element.prototype.setPointerCapture,
			hasPointerCapture: Element.prototype.hasPointerCapture,
			releasePointerCapture: Element.prototype.releasePointerCapture,
		};
		beforeEach(() => {
			Element.prototype.setPointerCapture = (id: number) => void captured.add(id);
			Element.prototype.hasPointerCapture = (id: number) => captured.has(id);
			Element.prototype.releasePointerCapture = (id: number) => void captured.delete(id);
		});
		afterEach(() => {
			captured.clear();
			Object.assign(Element.prototype, saved);
		});

		it("keeps them up through a long drag and hides them a few seconds after release", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			const track = seekTrack();
			act(() => vi.advanceTimersByTime(3000));
			fireEvent.pointerDown(track, { button: 0, clientX: 500 });
			fireEvent.pointerMove(track, { clientX: 600 });
			act(() => vi.advanceTimersByTime(3000));
			fireEvent.pointerMove(track, { clientX: 750 });
			// Held still before letting go.
			act(() => vi.advanceTimersByTime(10_000));
			expect(controlBar()).toHaveClass("opacity-100");
			expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();

			fireEvent.pointerUp(track, { clientX: 750 });
			expect(fakeMpv.actions.seek).toHaveBeenCalledWith(2700);
			act(() => vi.advanceTimersByTime(3999));
			expect(controlBar()).toHaveClass("opacity-100");
			act(() => vi.advanceTimersByTime(1));
			expect(controlBar()).toHaveClass("opacity-0");
		});

		it("keeps them up while a finger holds the bar on a touch screen", async () => {
			setUpTouchScreen();
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			const track = seekTrack();
			const finger = { pointerType: "touch" };
			fireEvent.pointerDown(track, { ...finger, button: 0, clientX: 500 });
			act(() => vi.advanceTimersByTime(3000));
			fireEvent.pointerMove(track, { ...finger, clientX: 250 });
			act(() => vi.advanceTimersByTime(3000));
			expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();

			fireEvent.pointerUp(track, { ...finger, clientX: 250 });
			expect(fakeMpv.actions.seek).toHaveBeenCalledWith(900);
			act(() => vi.advanceTimersByTime(3999));
			expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
			act(() => vi.advanceTimersByTime(1));
			expect(screen.queryByText("The Lantern Keeper")).not.toBeInTheDocument();
		});

		it("hides them a few seconds after the bar goes away under the press", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			fireEvent.pointerDown(seekTrack(), { button: 0, clientX: 500 });
			act(() => vi.advanceTimersByTime(5000));
			// A stream that loses its duration takes the bar away, so no release comes.
			await setMpv({ state: playing(MOVIE_URL, 0, 0) });
			act(() => vi.advanceTimersByTime(3999));
			expect(controlBar()).toHaveClass("opacity-100");
			act(() => vi.advanceTimersByTime(1));
			expect(controlBar()).toHaveClass("opacity-0");
		});
	});

	it("keeps them up while the arrows skip, and hides them a few seconds after the last", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
		for (let i = 0; i < 3; i++) {
			act(() => vi.advanceTimersByTime(3000));
			await press("ArrowRight");
		}
		expect(fakeMpv.actions.seek).toHaveBeenCalledTimes(3);
		act(() => vi.advanceTimersByTime(3999));
		expect(controlBar()).toHaveClass("opacity-100");
		act(() => vi.advanceTimersByTime(1));
		expect(controlBar()).toHaveClass("opacity-0");
	});

	it("keeps them up while an arrow is held on a seek bar reached with Tab", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
		const thumb = screen.getByRole("slider", { name: "Seek" });
		act(() => {
			fireEvent.keyDown(document.activeElement ?? document.body, { key: "Tab" });
			thumb.focus();
			fireEvent.keyUp(thumb, { key: "Tab" });
		});
		for (let held = 0; held < 6000; held += 50) {
			fireEvent.keyDown(thumb, { key: "ArrowRight", repeat: held > 0 });
			act(() => vi.advanceTimersByTime(50));
		}
		expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(101);
		// The last key went 50ms ago.
		act(() => vi.advanceTimersByTime(3949));
		expect(controlBar()).toHaveClass("opacity-100");
		act(() => vi.advanceTimersByTime(1));
		expect(controlBar()).toHaveClass("opacity-0");
	});

	describe("on a touch screen", () => {
		beforeEach(() => setUpTouchScreen());

		it("shows and hides them with a tap in the middle", async () => {
			await openItem(lanternKeeper());
			tap();
			expect(screen.queryByText("The Lantern Keeper")).not.toBeInTheDocument();
			tap();
			expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
		});

		it("ignores the mouse moves a tap sends but shows them for a real mouse", async () => {
			await openItem(lanternKeeper());
			tap();
			fireEvent.mouseMove(playerArea());
			fireEvent.pointerMove(playerArea(), { pointerType: "touch" });
			expect(screen.queryByText("The Lantern Keeper")).not.toBeInTheDocument();
			fireEvent.pointerMove(playerArea(), { pointerType: "mouse" });
			expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
		});

		it("skips forward on a double tap at the right side without hiding them", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			vi.spyOn(tapLayer(), "getBoundingClientRect").mockReturnValue(box(1000, 600));
			tap(900);
			tap(900);
			expect(fakeMpv.actions.seek).toHaveBeenCalledWith(110);
			expect(screen.getByText("+10s")).toBeInTheDocument();
			act(() => vi.advanceTimersByTime(300));
			expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
		});
	});
});

describe("the mouse cursor in full screen", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	});

	it("hides with the controls and comes back when the mouse moves", async () => {
		await openItem(lanternKeeper(), { fullscreen: true });
		act(() => vi.advanceTimersByTime(3999));
		expect(playerArea()).not.toHaveClass("cursor-none");
		act(() => vi.advanceTimersByTime(1));
		expect(playerArea()).toHaveClass("cursor-none", "**:cursor-none");
		fireEvent.mouseMove(playerArea());
		expect(playerArea()).not.toHaveClass("cursor-none");
	});

	it("stays hidden when a key brings the controls back", async () => {
		await openItem(lanternKeeper(), { fullscreen: true });
		act(() => vi.advanceTimersByTime(4000));
		await press("ArrowUp");
		expect(controlBar()).toHaveClass("opacity-100");
		expect(playerArea()).toHaveClass("cursor-none");
	});

	it("stays on screen in a window", async () => {
		await openItem(lanternKeeper());
		act(() => vi.advanceTimersByTime(4000));
		expect(controlBar()).toHaveClass("opacity-0");
		expect(playerArea()).not.toHaveClass("cursor-none");
	});

	it("stays on screen while the video plays in mpv's own window", async () => {
		await openItem(lanternKeeper(), { fullscreen: true });
		await setMpv({ fallbackActive: true });
		act(() => vi.advanceTimersByTime(4000));
		expect(playerArea()).not.toHaveClass("cursor-none");
	});
});

describe("picture in picture", () => {
	afterEach(() => fakePip.reset());
	const setPip = (active: boolean) => act(async () => fakePip.set({ available: true, active }));
	const button = (name: string) => screen.getByRole("button", { name });
	const MESSAGE = "Playing in picture in picture";

	it("is there once the video shows, on a device that has it", async () => {
		await openItem(lanternKeeper());
		const none = () =>
			expect(screen.queryByRole("button", { name: "Picture in picture" })).toBeNull();
		await setMpv({ firstFrameReady: true });
		none();
		await setMpv({ firstFrameReady: false });
		await setPip(false);
		none();
		await setMpv({ firstFrameReady: true });
		fireEvent.click(button("Picture in picture"));
		expect(tauri.pipStart).toHaveBeenCalledTimes(1);
		expect(fullscreenSpy).not.toHaveBeenCalled();
	});

	it("says where the video went, and brings it back", async () => {
		await openItem(lanternKeeper());
		await setMpv({ firstFrameReady: true });
		expect(screen.queryByText(MESSAGE)).toBeNull();
		expect(document.body.style.backgroundColor).toBe("transparent");
		await setPip(true);
		expect(screen.getByText(MESSAGE)).toBeInTheDocument();
		// Nothing shows through from behind the page.
		expect(document.body.style.backgroundColor).toBe("black");
		expect(document.documentElement.style.backgroundColor).toBe("black");
		fireEvent.click(button("Show it here"));
		fireEvent.click(button("Exit picture in picture"));
		expect(tauri.pipStop).toHaveBeenCalledTimes(2);
		expect(tauri.pipStart).not.toHaveBeenCalled();
		await setPip(false);
		expect(screen.queryByText(MESSAGE)).toBeNull();
		expect(document.body.style.backgroundColor).toBe("transparent");
	});

	it("leaves the middle to the spinner and to an error", async () => {
		await openItem(lanternKeeper());
		await setPip(true);
		await setMpv({ opening: true });
		expect(screen.queryByText(MESSAGE)).toBeNull();
		await setMpv({ opening: false, error: "No stream" });
		expect(screen.queryByText(MESSAGE)).toBeNull();
	});

	it("keeps the page as it is on Android, which hides it", async () => {
		env.os = "android";
		await openItem(lanternKeeper());
		await setMpv({ firstFrameReady: true });
		await setPip(true);
		expect(screen.queryByText(MESSAGE)).toBeNull();
		expect(document.body.style.backgroundColor).toBe("transparent");
	});

	it("leaves full screen first, but not on the way back", async () => {
		await openItem(lanternKeeper(), { fullscreen: true });
		await setMpv({ firstFrameReady: true });
		await setPip(true);
		fireEvent.click(button("Show it here"));
		expect(fullscreenSpy).not.toHaveBeenCalled();
		await setPip(false);
		fireEvent.click(button("Picture in picture"));
		expect(fullscreenSpy.mock.calls).toEqual([[false]]);
	});

	it("says so when it can't start", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const error = new Error("no window");
		tauri.pipStart.mockRejectedValueOnce(error);
		await openItem(lanternKeeper());
		await setMpv({ firstFrameReady: true });
		await setPip(false);
		fireEvent.click(button("Picture in picture"));
		await flush();
		expect(screen.getByRole("alert")).toHaveTextContent("Couldn't start picture in picture.");
		expect(warn).toHaveBeenCalledWith("[PlayerView] picture in picture failed:", error);
	});

	it("leaves the subtitles to mpv", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		pickEnglishSubtitles();
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
		await setPip(true);
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
	});
});

describe("full screen and leaving", () => {
	it("goes in and out of full screen with the button", async () => {
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
		expect(fullscreenSpy).toHaveBeenLastCalledWith(true);
		fireEvent.click(screen.getByRole("button", { name: "Exit fullscreen" }));
		expect(fullscreenSpy).toHaveBeenLastCalledWith(false);
	});

	it("leaves full screen begun in the player when the viewer stops", async () => {
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
		fireEvent.click(screen.getByRole("button", { name: "Stop" }));
		await flush();
		expect(screen.getByText("Channel list")).toBeInTheDocument();
		expect(fullscreenSpy.mock.calls).toEqual([[true], [false]]);
	});

	it("keeps a window that was full screen before the player opened", async () => {
		await openItem(lanternKeeper(), { fullscreen: true });
		fireEvent.click(screen.getByRole("button", { name: "Stop" }));
		await flush();
		expect(screen.getByText("Channel list")).toBeInTheDocument();
		expect(fullscreenSpy).not.toHaveBeenCalled();
	});

	it("goes back to the page it came from with Back in the phone layout", async () => {
		env.layoutMode = "mobile";
		await openItem(lanternKeeper(), { from: "/playlists" });
		fireEvent.click(screen.getByRole("button", { name: "Back" }));
		await flush();
		expect(screen.getByText("Playlists")).toBeInTheDocument();
	});

	it("goes to the channel list with Back when the player was the first page", async () => {
		env.layoutMode = "mobile";
		await openItem(lanternKeeper(), { from: null });
		fireEvent.click(screen.getByRole("button", { name: "Back" }));
		await flush();
		expect(screen.getByText("Channel list")).toBeInTheDocument();
	});

	it("leaves full screen in a phone layout, which has no full screen button", async () => {
		setUpTouchScreen("mobile");
		await openItem(lanternKeeper(), { fullscreen: true });
		expect(fullscreenSpy).toHaveBeenCalledWith(false);
		expect(screen.queryByRole("button", { name: "Fullscreen" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Exit fullscreen" })).not.toBeInTheDocument();
	});
});

describe("subtitles", () => {
	it("offers subtitles once the movie's details arrive", async () => {
		const details = deferred<ReturnType<typeof lanternOmdb> | null>();
		tauri.fetchOmdbData.mockReturnValue(details.promise);
		await openItem(lanternKeeper());
		expect(screen.queryByRole("button", { name: "Subtitles" })).not.toBeInTheDocument();
		await act(async () => details.resolve(lanternOmdb()));
		expect(screen.getByRole("button", { name: "Subtitles" })).toBeInTheDocument();
		expect(tauri.fetchWhatsonData).toHaveBeenCalledWith("tt9000001", "movie");
	});

	it("shows the picked subtitles in time with the video", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		expect(
			screen.getByText("Looking up tt9000001 season none episode none")
		).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Pick English" }));
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Subtitles" })).toHaveClass("text-blue-400");
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		expect(screen.queryByRole("dialog", { name: "Subtitle picker" })).not.toBeInTheDocument();
		await setMpv({ state: playing(MOVIE_URL, 5, 3600) });
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
	});

	it("shows the subtitles later for a delay and tells mpv", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 5, 3600) });
		pickEnglishSubtitles();
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Delay subtitles" }));
		// A cue from 1 s to 4 s now shows from 2.5 s to 5.5 s, as it does in mpv.
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
		expect(tauri.mpvSetSubDelay).toHaveBeenCalledWith(1.5);
	});

	describe("volume leveling", () => {
		it("goes to each new mpv as it was chosen, and changes while it plays", async () => {
			localStorage.setItem("mvp_leveling", "same");
			await openItem(lanternKeeper());
			expect(tauri.mpvSetLeveling).toHaveBeenLastCalledWith("same");
			await setMpv({ state: playing(MOVIE_URL, 5, 3600) });

			fireEvent.click(screen.getByRole("button", { name: "Volume leveling" }));
			expect(screen.getByRole("menuitemradio", { name: /^Same volume/ })).toBeChecked();
			fireEvent.click(screen.getByRole("menuitemradio", { name: /^Clear speech/ }));
			expect(localStorage.getItem("mvp_leveling")).toBe("speech");
			expect(tauri.mpvSetLeveling).toHaveBeenLastCalledWith("speech");

			tauri.mpvSetLeveling.mockClear();
			await setMpv({ loadId: 1 });
			expect(tauri.mpvSetLeveling).toHaveBeenCalledExactlyOnceWith("speech");
		});

		it("plays on when mpv can't do it", async () => {
			tauri.mpvSetLeveling.mockRejectedValue("no such filter");
			await openItem(lanternKeeper());
			expect(screen.getByRole("button", { name: "Volume leveling" })).toBeInTheDocument();
		});

		it("isn't offered on an iPhone", async () => {
			env.os = "ios";
			await openItem(lanternKeeper());
			expect(tauri.mpvSetLeveling).not.toHaveBeenCalled();
			expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
			expect(
				screen.queryByRole("button", { name: "Volume leveling" })
			).not.toBeInTheDocument();
		});
	});

	it("leaves the subtitles mpv draws at mpv's own place off a TV", async () => {
		await openItem(lanternKeeper());
		expect(tauri.mpvSetSubPos).not.toHaveBeenCalled();
	});

	it("starts a cue on time between the positions mpv reports", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 0.5, 3600) });
		pickEnglishSubtitles();
		act(() => vi.advanceTimersByTime(498));
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
		act(() => vi.advanceTimersByTime(4));
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
	});

	it("doesn't count on while the video is paused", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		await setMpv({ state: paused(MOVIE_URL, 0.5, 3600) });
		pickEnglishSubtitles();
		act(() => vi.advanceTimersByTime(1000));
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
	});

	it("doesn't count on while the stream stalls", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 0.5, 3600), buffering: true });
		pickEnglishSubtitles();
		act(() => vi.advanceTimersByTime(1000));
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
	});

	it("doesn't count on while mpv waits for more of the stream", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		await setMpv({ state: { ...playing(MOVIE_URL, 0.5, 3600), waiting: true } });
		pickEnglishSubtitles();
		act(() => vi.advanceTimersByTime(1000));
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
	});

	it("loads the same language for the next episode", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["nl", "en"],
			entries: [
				{ fileId: 201, languageCode: "nl", format: "srt" },
				{ fileId: 202, languageCode: "en", format: "srt" },
				{ fileId: 203, languageCode: "en", format: "srt" },
				{ fileId: 204, languageCode: "en", format: "srt" },
			],
		});
		tauri.readSubtitleFile.mockResolvedValue(
			"1\n00:00:01,000 --> 00:00:04,000\nThe tide is turning\n"
		);
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		await flush();
		expect(tauri.searchSubtitles).toHaveBeenLastCalledWith("tt9000002", 1, 2);
		expect(tauri.downloadSubtitle).toHaveBeenCalledWith(203);
		expect(tauri.downloadSubtitle).not.toHaveBeenCalledWith(202);
		// The overlay draws the subtitles, so mpv doesn't. The new track takes
		// the place of the old one.
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith(
			"/subtitles/chosen.srt",
			true,
			ep2.url
		);
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
		await setMpv({ state: playing(ep2.url, 2, 1300) });
		expect(screen.getByText("The tide is turning")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Subtitles" })).toHaveClass("text-blue-400");
	});

	it("lets mpv draw the next episode's subtitles when the overlay can't read them", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["en"],
			entries: [{ fileId: 202, languageCode: "en", format: "ass" }],
		});
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: The tide\n");
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		await flush();
		expect(tauri.downloadSubtitle).toHaveBeenCalledWith(202);
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith(
			"/subtitles/chosen.srt",
			false,
			ep2.url
		);
	});

	it("drops the next episode's subtitles when the viewer moves on before they arrive", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		// Episode two has English subtitles and episode three only Dutch ones.
		tauri.searchSubtitles.mockImplementation(async (_imdbId, _season, episode) => ({
			languages: ["en", "nl"],
			entries: [
				episode === 2
					? { fileId: 302, languageCode: "en", format: "srt" }
					: { fileId: 303, languageCode: "nl", format: "srt" },
			],
		}));
		const file = deferred<string>();
		tauri.readSubtitleFile.mockReturnValue(file.promise);
		await openItem(ep1, { episodes: [ep1, ep2, ep3] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		expect(tauri.readSubtitleFile).toHaveBeenCalledTimes(1);
		await press("n");
		expect(tauri.searchSubtitles).toHaveBeenLastCalledWith("tt9000002", 1, 3);
		await act(async () =>
			file.resolve("1\n00:00:01,000 --> 00:00:04,000\nThe tide is turning\n")
		);
		await setMpv({ state: playing(ep3.url, 2, 1300) });
		expect(screen.queryByText("The tide is turning")).not.toBeInTheDocument();
		expect(tauri.downloadSubtitle.mock.calls).toEqual([[302]]);
		// mpv plays episode three now, so it doesn't get episode two's file,
		// and keeps its own subtitles.
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
		expect(tauri.mpvSubAdd).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "Subtitles" })).not.toHaveClass("text-blue-400");
	});

	it("drops the next episode's subtitles when mpv adds them after the viewer moves on", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		// Episode two has English subtitles and episode three only Dutch ones.
		tauri.searchSubtitles.mockImplementation(async (_imdbId, _season, episode) => ({
			languages: ["en", "nl"],
			entries: [
				episode === 2
					? { fileId: 302, languageCode: "en", format: "ass" }
					: { fileId: 303, languageCode: "nl", format: "srt" },
			],
		}));
		// The overlay can't read the file, so only mpv can show it.
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: The tide\n");
		const added = deferred<void>();
		tauri.mpvSubAdd.mockReturnValue(added.promise);
		await openItem(ep1, { episodes: [ep1, ep2, ep3] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		await flush();
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith(
			"/subtitles/chosen.srt",
			false,
			ep2.url
		);
		await press("n");
		expect(tauri.searchSubtitles).toHaveBeenLastCalledWith("tt9000002", 1, 3);
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
		await act(async () => added.resolve());
		await flush();
		expect(screen.getByRole("button", { name: "Subtitles" })).not.toHaveClass("text-blue-400");
		// The viewer moved on, so the track mpv added comes out again.
		expect(tauri.mpvSubRemove).toHaveBeenCalledExactlyOnceWith(-1, ep2.url);
	});

	it("leaves the track in use when mpv can't add the next episode's subtitles after the viewer moves on", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		// Episode two has English subtitles and episode three only Dutch ones.
		tauri.searchSubtitles.mockImplementation(async (_imdbId, _season, episode) => ({
			languages: ["en", "nl"],
			entries: [
				episode === 2
					? { fileId: 302, languageCode: "en", format: "ass" }
					: { fileId: 303, languageCode: "nl", format: "srt" },
			],
		}));
		// The overlay can't read the file, so only mpv can show it.
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: The tide\n");
		const added = deferred<void>();
		tauri.mpvSubAdd.mockReturnValue(added.promise);
		await openItem(ep1, { episodes: [ep1, ep2, ep3] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		await flush();
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith(
			"/subtitles/chosen.srt",
			false,
			ep2.url
		);
		await press("n");
		expect(tauri.searchSubtitles).toHaveBeenLastCalledWith("tt9000002", 1, 3);
		await act(async () => added.reject(new Error("unsupported")));
		await flush();
		expect(screen.getByRole("button", { name: "Subtitles" })).not.toHaveClass("text-blue-400");
		// mpv added nothing, so a remove would only take out the track in use.
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
	});

	it("keeps the viewer's pick when the next episode's subtitles arrive after it", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["en"],
			entries: [{ fileId: 202, languageCode: "en", format: "srt" }],
		});
		const file = deferred<string>();
		tauri.readSubtitleFile.mockReturnValue(file.promise);
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		expect(tauri.readSubtitleFile).toHaveBeenCalledTimes(1);
		pickEnglishSubtitles();
		await act(async () =>
			file.resolve("1\n00:00:01,000 --> 00:00:04,000\nThe tide is turning\n")
		);
		await setMpv({ state: playing(ep2.url, 2, 1300) });
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
		expect(screen.queryByText("The tide is turning")).not.toBeInTheDocument();
		expect(tauri.mpvSubAdd).not.toHaveBeenCalled();
	});

	it("keeps the viewer's pick when mpv adds the next episode's subtitles after it", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["en"],
			entries: [{ fileId: 202, languageCode: "en", format: "ass" }],
		});
		// The overlay can't read the file, so only mpv can show it.
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: The tide\n");
		const added = deferred<void>();
		tauri.mpvSubAdd.mockReturnValue(added.promise);
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		await flush();
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith(
			"/subtitles/chosen.srt",
			false,
			ep2.url
		);
		pickEnglishSubtitles();
		await act(async () => added.resolve());
		await flush();
		await setMpv({ state: playing(ep2.url, 2, 1300) });
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
		// The track the viewer picked takes the place of mpv's, so nothing
		// takes that one out.
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
	});

	it("drops the next episode's subtitles when another episode starts from elsewhere before they arrive", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		// Episode two has English subtitles and episode three only Dutch ones.
		tauri.searchSubtitles.mockImplementation(async (_imdbId, _season, episode) => ({
			languages: ["en", "nl"],
			entries: [
				episode === 2
					? { fileId: 302, languageCode: "en", format: "srt" }
					: { fileId: 303, languageCode: "nl", format: "srt" },
			],
		}));
		const file = deferred<string>();
		tauri.readSubtitleFile.mockReturnValue(file.promise);
		await openItem(ep1, { episodes: [ep1, ep2, ep3] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		expect(tauri.readSubtitleFile).toHaveBeenCalledTimes(1);
		await goTo({ url: ep3.url, channel: ep3, seriesEpisodes: [ep1, ep2, ep3] });
		expect(loadedUrls()).toEqual([ep1.url, ep2.url, ep3.url]);
		await act(async () =>
			file.resolve("1\n00:00:01,000 --> 00:00:04,000\nThe tide is turning\n")
		);
		await setMpv({ state: playing(ep3.url, 2, 1300) });
		expect(screen.queryByText("The tide is turning")).not.toBeInTheDocument();
		expect(tauri.mpvSubAdd).not.toHaveBeenCalled();
	});

	it("adds the next episode's subtitles to its download once the player finds it", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["en"],
			entries: [{ fileId: 202, languageCode: "en", format: "srt" }],
		});
		tauri.readSubtitleFile.mockResolvedValue(
			"1\n00:00:01,000 --> 00:00:04,000\nThe tide is turning\n"
		);
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		const local = deferred<string | null>();
		tauri.resolveLocalDownload.mockReturnValue(local.promise);
		await press("n");
		expect(tauri.searchSubtitles).not.toHaveBeenCalled();
		await act(async () => local.resolve("/downloads/second.mkv"));
		await flush();
		expect(loadedUrls()).toEqual([ep1.url, "/downloads/second.mkv"]);
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith(
			"/subtitles/chosen.srt",
			true,
			"/downloads/second.mkv"
		);
	});

	it("doesn't load the next episode's subtitles again when that episode restarts", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["en"],
			entries: [{ fileId: 202, languageCode: "en", format: "srt" }],
		});
		tauri.readSubtitleFile.mockResolvedValue(
			"1\n00:00:01,000 --> 00:00:04,000\nThe tide is turning\n"
		);
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		await flush();
		expect(tauri.downloadSubtitle).toHaveBeenCalledOnce();
		// The player looks for a download of the episode before it loads it.
		const local = deferred<string | null>();
		tauri.resolveLocalDownload.mockReturnValue(local.promise);
		await goTo({ url: ep2.url, channel: ep2, seriesEpisodes: [ep1, ep2] });
		await act(async () => local.resolve(null));
		await flush();
		expect(loadedUrls()).toEqual([ep1.url, ep2.url, ep2.url]);
		expect(tauri.downloadSubtitle).toHaveBeenCalledOnce();
		expect(tauri.mpvSubAdd).toHaveBeenCalledOnce();
	});

	it("doesn't load subtitles over the viewer's pick when an episode that started without any restarts", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		await openItem(ep1, { episodes: [ep1, ep2] });
		await press("n");
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		// The player looks for a download of the episode before it loads it.
		const local = deferred<string | null>();
		tauri.resolveLocalDownload.mockReturnValue(local.promise);
		await goTo({ url: ep2.url, channel: ep2, seriesEpisodes: [ep1, ep2] });
		await act(async () => local.resolve(null));
		await flush();
		expect(loadedUrls()).toEqual([ep1.url, ep2.url, ep2.url]);
		expect(tauri.searchSubtitles).not.toHaveBeenCalled();
	});

	it("leaves the next episode's subtitles unpicked when mpv can't add a file the overlay can't read", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["en"],
			entries: [{ fileId: 202, languageCode: "en", format: "ass" }],
		});
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: The tide\n");
		tauri.mpvSubAdd.mockRejectedValue(new Error("unsupported"));
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		await flush();
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith(
			"/subtitles/chosen.srt",
			false,
			ep2.url
		);
		expect(screen.getByRole("button", { name: "Subtitles" })).not.toHaveClass("text-blue-400");
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
	});

	it("lets mpv draw the next episode's subtitles when the file isn't UTF-8", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["en"],
			entries: [{ fileId: 202, languageCode: "en", format: "srt" }],
		});
		tauri.readSubtitleFile.mockRejectedValue(new Error("stream did not contain valid UTF-8"));
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		await flush();
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith(
			"/subtitles/chosen.srt",
			false,
			ep2.url
		);
		expect(screen.getByRole("button", { name: "Subtitles" })).toHaveClass("text-blue-400");
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
	});

	it("shows the next movie's subtitles in the size and font last picked", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Bigger subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Serif subtitles" }));
		cleanup();
		sessionStorage.clear();

		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.getByText("Mind the lantern").parentElement).toHaveStyle({
			fontSize: "26px",
			fontFamily: "Georgia, serif",
		});
	});

	it("shows the subtitles as they were when the player is opened again from the sidebar", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Adjust subtitles" }));
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(box(1000, 500));
		fireEvent.pointerDown(subtitleBox("Sample subtitle text"), { clientX: 500, clientY: 440 });
		fireEvent.pointerMove(document, { clientX: 600, clientY: 390 });
		fireEvent.pointerUp(document);
		fireEvent.click(screen.getByRole("button", { name: "Delay subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Bigger subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Serif subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await goToPage("/");
		expect(screen.getByText("Channel list")).toBeInTheDocument();

		await goToPage("/player");
		// The delay of 1.5 seconds shows the line from 1 to 4 seconds at 5.
		await setMpv({ state: playing(MOVIE_URL, 5, 3600) });
		expect(screen.getByText("Mind the lantern").parentElement).toHaveStyle({
			fontSize: "26px",
			fontFamily: "Georgia, serif",
		});
		expect(subtitleBox("Mind the lantern").style.left).toBe("60%");
		expect(subtitleBox("Mind the lantern").style.top).toBe("78%");
		expect(screen.getByRole("button", { name: "Subtitles" })).toHaveClass("text-blue-400");
	});

	it("keeps the language for the next episode when the player is opened again", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["en"],
			entries: [{ fileId: 202, languageCode: "en", format: "srt" }],
		});
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await goToPage("/");
		await goToPage("/player");
		await press("n");
		await flush();
		expect(tauri.downloadSubtitle).toHaveBeenCalledExactlyOnceWith(202);
	});

	it.each([
		["the Stop button", () => fireEvent.click(screen.getByRole("button", { name: "Stop" }))],
		["Escape", () => press("Escape")],
	])("forgets the subtitles once %s stops playback", async (_how, stop) => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await stop();
		await flush();
		expect(screen.getByText("Channel list")).toBeInTheDocument();

		await goToPage("/player");
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Subtitles" })).not.toHaveClass("text-blue-400");
	});

	it("starts with no subtitles when the same movie is opened again from a list", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await goToPage("/");
		await goTo({ url: MOVIE_URL, channel: lanternKeeper() });
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Subtitles" })).not.toHaveClass("text-blue-400");
	});

	it("keeps the subtitles when the resume prompt for another item is cancelled", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await goToPage("/");
		remember(saved("movie:harbor lights", 1800, 3600));
		await goTo({ url: harborLights().url, channel: harborLights() });
		expect(resumePrompt()).toBeInTheDocument();
		await press("Escape");
		expect(screen.getByText("Channel list")).toBeInTheDocument();

		await goToPage("/player");
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
		expect(loadedUrls()).toEqual([MOVIE_URL]);
	});

	it("keeps the subtitles when the page closed before another item could start", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await goToPage("/");
		const lookup = deferred<PlaybackPosition | null>();
		tauri.getPlaybackPosition.mockReturnValue(lookup.promise);
		await goTo({ url: harborLights().url, channel: harborLights() });
		await goToPage("/");
		await act(async () => lookup.resolve(null));
		await flush();
		expect(loadedUrls()).toEqual([MOVIE_URL]);

		await goToPage("/player");
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
	});

	it("loads the next episode's subtitles again when the page closed while they loaded", async () => {
		const srt = "1\n00:00:01,000 --> 00:00:04,000\nThe tide is turning\n";
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["en"],
			entries: [{ fileId: 202, languageCode: "en", format: "srt" }],
		});
		const file = deferred<string>();
		tauri.readSubtitleFile.mockReturnValueOnce(file.promise).mockResolvedValue(srt);
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		expect(tauri.readSubtitleFile).toHaveBeenCalledTimes(1);
		await goToPage("/");
		await act(async () => file.resolve(srt));
		expect(tauri.mpvSubAdd).not.toHaveBeenCalled();

		await goToPage("/player");
		await flush();
		await setMpv({ state: playing(ep2.url, 2, 1300) });
		expect(screen.getByText("The tide is turning")).toBeInTheDocument();
		expect(tauri.downloadSubtitle.mock.calls).toEqual([[202], [202]]);
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith(
			"/subtitles/chosen.srt",
			true,
			ep2.url
		);
	});

	it("loads the next episode's subtitles again when the page closed while it looked for a download", async () => {
		const srt = "1\n00:00:01,000 --> 00:00:04,000\nThe tide is turning\n";
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["en"],
			entries: [{ fileId: 202, languageCode: "en", format: "srt" }],
		});
		tauri.readSubtitleFile.mockResolvedValue(srt);
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		const local = deferred<string | null>();
		tauri.resolveLocalDownload.mockReturnValue(local.promise);
		await press("n");
		await goToPage("/");
		await act(async () => local.resolve("/downloads/second.mkv"));
		await flush();
		expect(loadedUrls()).toEqual([ep1.url, "/downloads/second.mkv"]);
		expect(tauri.downloadSubtitle).not.toHaveBeenCalled();

		await goToPage("/player");
		await flush();
		await setMpv({ state: playing("/downloads/second.mkv", 2, 1300) });
		expect(screen.getByText("The tide is turning")).toBeInTheDocument();
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith(
			"/subtitles/chosen.srt",
			true,
			"/downloads/second.mkv"
		);
	});

	it("keeps a subtitle mpv adds after the page closed for when it opens again", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["nl"],
			entries: [
				{ fileId: 303, languageCode: "nl", format: "ass" },
				{ fileId: 304, languageCode: "nl", format: "ass" },
			],
		});
		tauri.readSubtitleFile.mockRejectedValue(new Error("stream did not contain valid UTF-8"));
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		await goToPage("/");
		// mpv draws the new track, which took the English one's place.
		const dutch = { fileId: 304, languageCode: "nl", format: "ass" };
		expect(picker.pick?.keep(ep1.url, dutch, 1)).toBe(true);

		await goToPage("/player");
		await setMpv({ state: playing(ep1.url, 2, 1300) });
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Subtitles" })).toHaveClass("text-blue-400");
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		expect(screen.getByText("Current subtitle 304")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		// The next episode gets the second Dutch subtitle too.
		await press("n");
		await flush();
		expect(tauri.downloadSubtitle).toHaveBeenCalledExactlyOnceWith(304);
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith(
			"/subtitles/chosen.srt",
			false,
			ep2.url
		);
	});

	it("doesn't load the next episode's subtitles over a pick kept after the page closed", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		const search = deferred<SubtitleSearchResult | null>();
		tauri.searchSubtitles.mockReturnValue(search.promise);
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		expect(tauri.searchSubtitles).toHaveBeenCalledOnce();
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		await goToPage("/");
		expect(
			picker.pick?.keep(ep2.url, { fileId: 304, languageCode: "nl", format: "ass" }, 0)
		).toBe(true);
		await act(async () =>
			search.resolve({
				languages: ["en", "nl"],
				entries: [
					{ fileId: 202, languageCode: "en", format: "srt" },
					{ fileId: 304, languageCode: "nl", format: "ass" },
				],
			})
		);

		await goToPage("/player");
		await flush();
		await setMpv({ state: playing(ep2.url, 2, 1300) });
		expect(screen.getByRole("button", { name: "Subtitles" })).toHaveClass("text-blue-400");
		expect(tauri.downloadSubtitle).not.toHaveBeenCalled();
	});

	it("keeps no subtitle mpv adds after the page closed once it has opened again", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		await goToPage("/");
		await goToPage("/player");
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
		// The page that opened again already shows the subtitles it read, so
		// the track goes.
		const dutch = { fileId: 304, languageCode: "nl", format: "ass" };
		expect(picker.pick?.keep(MOVIE_URL, dutch, 0)).toBe(false);
		// Nor once it has closed too, since it saved the subtitles it showed.
		await goToPage("/");
		expect(picker.pick?.keep(MOVIE_URL, dutch, 0)).toBe(false);
		await goToPage("/player");
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
	});

	it("keeps a subtitle mpv adds as the page closes", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		const dutch = { fileId: 304, languageCode: "nl", format: "ass" };
		let kept: boolean | undefined;
		pageOpens.run = () => {
			kept = picker.pick?.keep(MOVIE_URL, dutch, 0);
		};
		await goToPage("/");
		expect(kept).toBe(true);
	});

	it("keeps a subtitle mpv adds as the page opens again", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		await goToPage("/");
		const pick = picker.pick;
		const dutch = { fileId: 304, languageCode: "nl", format: "ass" };
		let kept: boolean | undefined;
		// The page that opens reads the saved subtitles after this.
		pageOpens.run = () => {
			kept = pick?.keep(MOVIE_URL, dutch, 0);
		};
		await goToPage("/player");
		expect(kept).toBe(true);
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		expect(screen.getByText("Current subtitle 304")).toBeInTheDocument();
	});

	it("keeps a subtitle mpv adds after a page that opened again closed", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await goToPage("/");
		await goToPage("/player");
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		await goToPage("/");
		const dutch = { fileId: 304, languageCode: "nl", format: "ass" };
		expect(picker.pick?.keep(MOVIE_URL, dutch, 0)).toBe(true);

		await goToPage("/player");
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		expect(screen.getByText("Current subtitle 304")).toBeInTheDocument();
	});

	it("keeps a subtitle mpv adds after a page opened with a new item closed", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		await goToPage("/");
		// This page reads the subtitles the first one saved.
		await goToPage("/player");
		await goToPage("/");
		await goTo({ url: harborLights().url, channel: harborLights() });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		await goToPage("/");
		const dutch = { fileId: 304, languageCode: "nl", format: "ass" };
		expect(picker.pick?.keep(harborLights().url, dutch, 0)).toBe(true);
	});

	it("keeps a subtitle mpv adds while a resume prompt for another item shows", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		await goToPage("/");
		const pick = picker.pick;
		remember(saved("movie:harbor lights", 1800, 3600));
		await goTo({ url: harborLights().url, channel: harborLights() });
		expect(resumePrompt()).toBeInTheDocument();
		// The page opened with another item, so it hasn't read the saved
		// subtitles yet.
		const dutch = { fileId: 304, languageCode: "nl", format: "ass" };
		expect(pick?.keep(MOVIE_URL, dutch, 0)).toBe(true);

		await goToPage("/player");
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		expect(screen.getByText("Current subtitle 304")).toBeInTheDocument();
	});

	it("keeps no subtitle for a page that's open or has moved on to another stream", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		const dutch = { fileId: 304, languageCode: "nl", format: "ass" };
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await goToPage("/");
		await goToPage("/player");
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		expect(picker.pick?.keep(MOVIE_URL, dutch, 0)).toBe(false);
		await goToPage("/");
		expect(picker.pick?.keep(DOWNLOADED_MOVIE, dutch, 0)).toBe(false);

		await goToPage("/player");
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
	});

	it("tells the subtitle picker once the player moves on to another episode", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		await openItem(ep1, { episodes: [ep1, ep2] });
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		expect(picker.pick?.stream()).toBe(ep1.url);
		fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
		await flush();
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
		expect(picker.pick?.stream()).toBeNull();
		expect(picker.pick?.latest()).toBe(true);
	});

	it("tells the subtitle picker once the player page closes", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		expect(picker.pick?.stream()).toBe(MOVIE_URL);
		await goToPage("/");
		expect(picker.pick?.stream()).toBeNull();
	});

	it("tells the subtitle picker once the viewer picks again", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		fireEvent.click(screen.getByRole("button", { name: "Pick none" }));
		expect(picker.pick?.latest()).toBe(false);
		expect(picker.pick?.stream()).toBeNull();
	});

	it("gives the subtitle picker no stream before the item's stream is known", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		const local = deferred<string | null>();
		tauri.resolveLocalDownload.mockReturnValue(local.promise);
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		expect(picker.pick?.stream()).toBeNull();
		await act(async () => local.resolve(null));
		await flush();
		expect(picker.pick?.stream()).toBe(MOVIE_URL);
	});

	it("keeps the subtitles when the sidebar's Player link is clicked over a resume prompt for another item", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await goToPage("/");
		remember(saved("movie:harbor lights", 1800, 3600));
		await goTo({ url: harborLights().url, channel: harborLights() });
		expect(resumePrompt()).toBeInTheDocument();

		await goToPage("/player");
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
		expect(loadedUrls()).toEqual([MOVIE_URL]);
	});

	it("doesn't load the next episode's subtitles again over ones picked while they loaded", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["en"],
			entries: [{ fileId: 202, languageCode: "en", format: "srt" }],
		});
		tauri.readSubtitleFile.mockReturnValue(new Promise(() => {}));
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		expect(tauri.readSubtitleFile).toHaveBeenCalledTimes(1);
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await goToPage("/");

		await goToPage("/player");
		await setMpv({ state: playing(ep2.url, 2, 1300) });
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
		expect(tauri.downloadSubtitle).toHaveBeenCalledExactlyOnceWith(202);
	});

	it("doesn't look again for next-episode subtitles it didn't find", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		tauri.searchSubtitles.mockResolvedValue({
			languages: ["fr"],
			entries: [{ fileId: 203, languageCode: "fr", format: "srt" }],
		});
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		await flush();
		expect(tauri.searchSubtitles).toHaveBeenCalledTimes(1);
		await goToPage("/");

		await goToPage("/player");
		await flush();
		await setMpv({ state: playing(ep2.url, 2, 1300) });
		expect(screen.getByText(ep2.name)).toBeInTheDocument();
		expect(tauri.searchSubtitles).toHaveBeenCalledTimes(1);
	});

	it("doesn't look again for subtitles it didn't find when an earlier search answers late", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		const late = deferred<SubtitleSearchResult>();
		tauri.searchSubtitles.mockImplementation(async (_imdbId, _season, episode) =>
			episode === 2
				? late.promise
				: {
						languages: ["fr"],
						entries: [{ fileId: 303, languageCode: "fr", format: "srt" }],
					}
		);
		await openItem(ep1, { episodes: [ep1, ep2, ep3] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		await press("n");
		expect(tauri.searchSubtitles).toHaveBeenLastCalledWith("tt9000002", 1, 3);
		// Episode two's search answers after episode three's found nothing.
		await act(async () =>
			late.resolve({
				languages: ["en"],
				entries: [{ fileId: 302, languageCode: "en", format: "srt" }],
			})
		);
		await goToPage("/");

		await goToPage("/player");
		await flush();
		await setMpv({ state: playing(ep3.url, 2, 1300) });
		expect(screen.getByText(ep3.name)).toBeInTheDocument();
		expect(tauri.searchSubtitles).toHaveBeenCalledTimes(2);
		expect(tauri.downloadSubtitle).not.toHaveBeenCalled();
	});

	describe("kept from when the player page was last open", () => {
		/**
		 * Saves subtitles for `channelId` while mpv plays `url`, as the player
		 * does when its page closes.
		 */
		const keepSubtitles = (channelId: string, url: string) =>
			sessionStorage.setItem(
				"mvp_lastSubtitles",
				JSON.stringify({
					channelId,
					url,
					fileId: 301,
					entry: { fileId: 301, languageCode: "en", format: "srt" },
					cues: [{ start: 1, end: 4, text: "Kept from before" }],
					delay: 0,
					position: { x: 50, y: 88 },
					fontSize: 18,
					fontFamily: "system-ui, sans-serif",
					preference: null,
					autoLoad: false,
				})
			);

		/** Has the sidebar's Player link reopen `channel`, playing `url`. */
		const playedOn = (channel: Channel, url = channel.url) => {
			sessionStorage.setItem("mvp_lastChannel", JSON.stringify(channel));
			sessionStorage.setItem("mvp_lastLoadedUrl", url);
		};

		it("shows them over the item that played on", async () => {
			tauri.fetchOmdbData.mockResolvedValue(showOmdb());
			playedOn(ep1);
			sessionStorage.setItem("mvp_lastSeriesEpisodes", JSON.stringify([ep1, ep2]));
			keepSubtitles(ep1.id, ep1.url);
			renderPlayer(null);
			await flush();
			await setMpv({ state: playing(ep1.url, 2, 1300) });
			expect(screen.getByText("Kept from before")).toBeInTheDocument();
		});

		it("shows them only once, not when the viewer comes back to the episode", async () => {
			tauri.fetchOmdbData.mockResolvedValue(showOmdb());
			playedOn(ep1);
			sessionStorage.setItem("mvp_lastSeriesEpisodes", JSON.stringify([ep1, ep2]));
			keepSubtitles(ep1.id, ep1.url);
			renderPlayer(null);
			await flush();
			await press("n");
			await press("p");
			await setMpv({ state: playing(ep1.url, 2, 1300) });
			expect(loadedUrls()).toEqual([ep2.url, ep1.url]);
			expect(screen.queryByText("Kept from before")).not.toBeInTheDocument();
		});

		it("leaves them out over another item", async () => {
			tauri.fetchOmdbData.mockResolvedValue(showOmdb());
			playedOn(ep2);
			keepSubtitles(ep1.id, ep1.url);
			renderPlayer(null);
			await flush();
			await setMpv({ state: playing(ep2.url, 2, 1300) });
			expect(screen.getByText(ep2.name)).toBeInTheDocument();
			expect(screen.queryByText("Kept from before")).not.toBeInTheDocument();
		});

		it("leaves them out over another item that plays the same URL", async () => {
			tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
			// The same movie, listed again under another id.
			playedOn(lanternKeeper({ id: "mv-copy" }));
			keepSubtitles(lanternKeeper().id, MOVIE_URL);
			renderPlayer(null);
			await flush();
			await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
			expect(screen.getByText("The Lantern Keeper")).toBeInTheDocument();
			expect(screen.queryByText("Kept from before")).not.toBeInTheDocument();
		});

		it("leaves them out once mpv plays something else for the item", async () => {
			tauri.fetchOmdbData.mockResolvedValue(showOmdb());
			playedOn(ep1, ep1Mirror.url);
			keepSubtitles(ep1.id, ep1.url);
			renderPlayer(null);
			await flush();
			await setMpv({ state: playing(ep1Mirror.url, 2, 1300) });
			expect(screen.getByText(ep1.name)).toBeInTheDocument();
			expect(screen.queryByText("Kept from before")).not.toBeInTheDocument();
		});
	});

	it("moves the subtitles where they're dragged while they're being adjusted", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Adjust subtitles" }));
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(box(1000, 500));
		fireEvent.pointerDown(subtitleBox("Sample subtitle text"), { clientX: 500, clientY: 440 });
		fireEvent.pointerMove(document, { clientX: 600, clientY: 390 });
		expect(subtitleBox("Sample subtitle text").style.left).toBe("60%");
		expect(subtitleBox("Sample subtitle text").style.top).toBe("78%");
		fireEvent.pointerUp(document);
		fireEvent.pointerMove(document, { clientX: 900, clientY: 390 });
		expect(subtitleBox("Sample subtitle text").style.left).toBe("60%");
	});

	it("loads none for the next episode after the viewer turned them off", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		await openItem(ep1, { episodes: [ep1, ep2] });
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Pick none" }));
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await press("n");
		await flush();
		expect(loadedUrls()).toEqual([ep1.url, ep2.url]);
		expect(tauri.searchSubtitles).not.toHaveBeenCalled();
	});

	it("reads the season and episode from the name when the provider leaves them out", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		const episode = makeChannel({
			id: "ht-205",
			name: "Harbor Tales S02E05 Storm",
			url: "https://cdn.example.test/harbor-tales/s2e5.mkv",
			contentType: "series",
		});
		await openItem(episode);
		expect(tauri.fetchOmdbData).toHaveBeenCalledWith("ht-205", "Harbor Tales", "series");
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		expect(screen.getByText("Looking up tt9000002 season 2 episode 5")).toBeInTheDocument();
	});

	it("clears the subtitles when something else is opened", async () => {
		tauri.fetchOmdbData.mockImplementation(async (id) => (id === "mv1" ? lanternOmdb() : null));
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
		await goTo({ url: harborLights().url, channel: harborLights() });
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
		expect(screen.queryByRole("dialog", { name: "Subtitle picker" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Subtitles" })).not.toBeInTheDocument();
	});

	it("has none for a live channel, so S opens nothing for Escape to close", async () => {
		await openItem(makeNewsChannel());
		await press("s");
		expect(screen.queryByRole("dialog", { name: "Subtitle picker" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Subtitles" })).not.toBeInTheDocument();
		await press("Escape");
		expect(screen.getByText("Channel list")).toBeInTheDocument();
	});
});

describe("info drawers", () => {
	it("shows a live channel's info from the I key or the button", async () => {
		await openItem(makeNewsChannel());
		await press("i");
		expect(screen.getByRole("dialog", { name: "About News 24" })).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Close details" }));
		expect(screen.queryByRole("dialog", { name: "About News 24" })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Channel info" }));
		expect(screen.getByRole("dialog", { name: "About News 24" })).toBeInTheDocument();
		expect(tauri.fetchOmdbData).not.toHaveBeenCalled();
	});

	it("passes a movie's details to its drawer so it doesn't look them up again", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		tauri.fetchWhatsonData.mockResolvedValue({
			imdbId: "tt9000001",
			tagline: "Keep the light burning.",
		});
		await openItem(lanternKeeper());
		await press("i");
		expect(screen.getByText("Details tt9000001, guide found")).toBeInTheDocument();
	});

	it("switches to another source of the same movie from its drawer", async () => {
		await openItem(lanternKeeper());
		fakeMpv.actions.getLastKnownPosition.mockReturnValue(900);
		await press("i");
		fireEvent.click(screen.getByRole("button", { name: "Play the second source" }));
		await flush();
		expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(MIRROR_URL, 900, true);
		expect(
			screen.queryByRole("dialog", { name: "About The Lantern Keeper" })
		).not.toBeInTheDocument();
	});

	it("opens another movie from the drawer", async () => {
		await openItem(lanternKeeper());
		await press("i");
		fireEvent.click(screen.getByRole("button", { name: "Play another movie" }));
		await flush();
		expect(tauri.getPlaybackPosition).toHaveBeenLastCalledWith("movie:harbor lights");
		expect(loadedUrls()).toEqual([MOVIE_URL, harborLights().url]);
	});

	it("lists a series' episodes and plays another source or another episode from it", async () => {
		tauri.fetchOmdbData.mockResolvedValue(showOmdb());
		env.channels = [seriesCard];
		await openItem(ep1, { episodes: [ep1, ep1Mirror, ep2] });
		expect(tauri.fetchWhatsonData).toHaveBeenCalledWith("tt9000002", "show");
		await press("i");
		expect(screen.getByRole("dialog", { name: "Episodes of Show" })).toBeInTheDocument();
		expect(screen.getByText("Series card series-show")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Close episodes" }));
		expect(screen.queryByRole("dialog", { name: "Episodes of Show" })).not.toBeInTheDocument();
		await press("i");
		fireEvent.click(screen.getByRole("button", { name: "Play s1e1-b" }));
		await flush();
		expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(ep1Mirror.url, undefined, true);
		expect(screen.queryByRole("dialog", { name: "Episodes of Show" })).not.toBeInTheDocument();
		await press("i");
		fireEvent.click(screen.getByRole("button", { name: "Play s1e2" }));
		await flush();
		expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(ep2.url, undefined);
		expect(screen.queryByRole("dialog", { name: "Episodes of Show" })).not.toBeInTheDocument();
	});

	it("keeps playing when the episode already playing is picked from the series drawer", async () => {
		await openItem(ep1, { episodes: [ep1, ep2] });
		await setMpv({ state: playing(ep1.url, 300, 1300) });
		await press("i");
		fireEvent.click(screen.getByRole("button", { name: "Play s1e1" }));
		await flush();
		expect(screen.queryByRole("dialog", { name: "Episodes of Show" })).not.toBeInTheDocument();
		expect(loadedUrls()).toEqual([ep1.url]);
		expect(tauri.savePlaybackPosition).not.toHaveBeenCalled();
	});

	it("has no info or download for a recording, so I opens nothing for Escape to close", async () => {
		const recording = makeChannel({
			id: "rec-1",
			name: "City News",
			url: "/recordings/city-news.ts",
			contentType: "recording",
		});
		await openItem(recording);
		await press("i");
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Channel info" })).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Download" })).not.toBeInTheDocument();
		expect(tauri.fetchOmdbData).not.toHaveBeenCalled();
		await press("Escape");
		expect(screen.getByText("Channel list")).toBeInTheDocument();
	});
});

describe("downloading from the player", () => {
	it("downloads the movie playing", async () => {
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Download" }));
		expect(tauri.enqueueMovieDownload).toHaveBeenCalledWith("mv1", null);
	});

	it("downloads the episode playing under its series", async () => {
		env.channels = [seriesCard];
		await openItem(ep1, { episodes: [ep1, ep2] });
		fireEvent.click(screen.getByRole("button", { name: "Download" }));
		expect(tauri.enqueueEpisodeDownload).toHaveBeenCalledWith(
			expect.objectContaining({ id: "s1e1" }),
			"series-show",
			"Show",
			null
		);
	});

	it("stops a download in progress after asking", async () => {
		env.downloads = [makeDownload({ id: "dl-7", channelId: "mv1", status: "downloading" })];
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Downloading" }));
		const confirm = screen.getByRole("dialog", { name: "Stop download?" });
		fireEvent.click(within(confirm).getByRole("button", { name: "Stop" }));
		expect(tauri.stopDownload).toHaveBeenCalledWith("dl-7");
		expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
	});

	it("removes a finished download after asking", async () => {
		env.downloads = [makeDownload({ id: "dl-7", channelId: "mv1", status: "completed" })];
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Downloaded" }));
		const confirm = screen.getByRole("dialog", { name: "Remove download?" });
		fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));
		await flush();
		expect(tauri.removeDownload).toHaveBeenCalledWith("dl-7");
	});
});

describe("connection and errors", () => {
	it("says the player is reconnecting and which attempt it's on", async () => {
		await openItem(makeNewsChannel());
		await setMpv({ reconnecting: true, reconnectAttempt: 3 });
		expect(screen.getByText("Connection lost")).toBeInTheDocument();
		expect(screen.getByText("Reconnecting to stream (attempt #3)…")).toBeInTheDocument();
	});

	it("offers a retry when the stream can't be loaded, in place of the play button", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: paused(MOVIE_URL, 600, 3600), loadFailed: true });
		expect(screen.getByText("Stream unavailable")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Play" })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(fakeMpv.actions.reload).toHaveBeenCalledTimes(1);
	});

	it("doesn't call it a connection problem while the stream is still opening", async () => {
		await openItem(makeNewsChannel());
		await setMpv({ buffering: true, opening: true });
		expect(screen.queryByText("Connection issues")).not.toBeInTheDocument();
		await setMpv({ opening: false });
		expect(screen.getByText("Connection issues")).toBeInTheDocument();
	});

	it("says when the connection is back", async () => {
		await openItem(makeNewsChannel());
		await setMpv({ recentlyRecovered: true });
		expect(screen.getByText("Connection restored")).toBeInTheDocument();
	});

	it("shows an error with setup help on the desktop", async () => {
		renderPlayer(null);
		await setMpv({ error: "Could not start mpv" });
		expect(screen.getByText("Could not start mpv")).toBeInTheDocument();
		expect(screen.getByText(/Check that libmpv is installed/)).toBeInTheDocument();
		expect(screen.queryByText("Select a channel to start watching")).not.toBeInTheDocument();
	});

	it("shows the error without setup help on a phone", async () => {
		env.os = "android";
		renderPlayer(null);
		await setMpv({ error: "Could not start mpv" });
		expect(screen.getByText("Could not start mpv")).toBeInTheDocument();
		expect(screen.queryByText(/Check that libmpv is installed/)).not.toBeInTheDocument();
	});

	it("explains the separate window and leaves out its own controls and skipping", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		tauri.getSkipSegments.mockResolvedValue([makeSegment()]);
		await openItem(lanternKeeper());
		await setMpv({ fallbackActive: true, state: playing(MOVIE_URL, 61, 3600) });
		expect(screen.getByText(/plays in a window of its own/)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
		expect(tauri.getSkipSegments).not.toHaveBeenCalled();
	});

	it("leaves the subtitles to mpv's window", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		pickEnglishSubtitles();
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();
		await setMpv({ fallbackActive: true });
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
	});

	it("stops and goes to the channel list when mpv's window closes", async () => {
		await openItem(lanternKeeper());
		await setMpv({ fallbackActive: true, state: playing(MOVIE_URL, 700, 3600) });
		await setMpv({ windowClosedId: 1 });
		await flush();
		expect(fakeMpv.actions.stop).toHaveBeenCalledTimes(1);
		expect(screen.getByText("Channel list")).toBeInTheDocument();
		expect(tauri.savePlaybackPosition.mock.calls).toEqual([[MOVIE_KEY, 700, 3600]]);
		expect(tauri.recordPlayEnd).toHaveBeenCalledWith("mv1", expect.any(Number));
	});
});

describe("when the app's backend fails", () => {
	it("keeps playing and leaves normally when saving and reporting fail", async () => {
		const down = new Error("backend unavailable");
		tauri.mpvSetBounds.mockRejectedValue(down);
		tauri.recordPlayStart.mockRejectedValue(down);
		tauri.recordPlayEnd.mockRejectedValue(down);
		tauri.savePlaybackPosition.mockRejectedValue(down);
		tauri.deletePlaybackPosition.mockRejectedValue(down);
		tauri.markPositionFinished.mockRejectedValue(down);
		tauri.handOffProgress.mockRejectedValue(down);
		tauri.fetchWhatsonData.mockRejectedValue(down);
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		fakeMpv.actions.load.mockRejectedValue(down);
		const radio = "http://live.example.test/harbor-radio.ts";
		await openItem(lanternKeeper());
		await setMpv({ state: paused(MOVIE_URL, 700, 3600) });
		await setMpv({ state: paused(MOVIE_URL, 20, 3600) });
		await setMpv({ state: paused(MOVIE_URL, 3590, 3600) });
		await setVisibility("hidden");
		await setVisibility("visible");
		pickSource(2);
		await goTo({ url: harborLights().url, channel: harborLights() });
		expect(tauri.recordPlayEnd).toHaveBeenCalledWith("mv1", expect.any(Number));
		await goTo({ url: radio, channelName: "Harbor Radio" });
		expect(screen.getByText("Harbor Radio")).toBeInTheDocument();
		// Leaving with a channel open records the end of it on the way out.
		await goTo({ url: harborLights().url, channel: harborLights() });
		await goToPage("/playlists");
		expect(screen.getByText("Playlists")).toBeInTheDocument();
		expect(loadedUrls()).toEqual([
			MOVIE_URL,
			MIRROR_URL,
			harborLights().url,
			radio,
			harborLights().url,
		]);
		expect(tauri.recordPlayEnd).toHaveBeenLastCalledWith("mv2", expect.any(Number));
	});

	it("starts over, retries and stops normally when forgetting, reloading and reporting fail", async () => {
		const down = new Error("backend unavailable");
		tauri.deletePlaybackPosition.mockRejectedValue(down);
		tauri.recordPlayEnd.mockRejectedValue(down);
		fakeMpv.actions.reload.mockRejectedValue(down);
		remember(saved(MOVIE_KEY, 1800, 3600));
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Start over" }));
		await flush();
		expect(tauri.deletePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY);
		await setMpv({ state: paused(MOVIE_URL, 600, 3600), loadFailed: true });
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		await flush();
		expect(fakeMpv.actions.reload).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole("button", { name: "Stop" }));
		await flush();
		expect(tauri.recordPlayEnd).toHaveBeenCalledWith("mv1", expect.any(Number));
		expect(screen.getByText("Channel list")).toBeInTheDocument();
	});
});

describe("the audio track", () => {
	const track = (id: number, lang: string, channels: number, selected: boolean): MpvTrack => ({
		id,
		type: "audio",
		title: null,
		lang,
		codec: "ac3",
		default: false,
		selected,
		external: false,
		channels,
	});

	it("can be picked on a computer", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: { tracks: [track(1, "en", 6, true)] } });
		expect(screen.queryByRole("button", { name: "Audio" })).not.toBeInTheDocument();

		await setMpv({ state: { tracks: [track(1, "en", 6, true), track(2, "fr", 2, false)] } });
		fireEvent.click(screen.getByRole("button", { name: "Audio" }));
		const menu = within(screen.getByRole("menu"));
		expect(menu.getByRole("menuitemradio", { checked: true })).toHaveTextContent(
			"English 5.1AC3"
		);
		fireEvent.click(menu.getByRole("menuitemradio", { name: /^French Stereo/ }));
		expect(fakeMpv.actions.selectAudio).toHaveBeenCalledExactlyOnceWith(2);
	});

	it("goes with a download without asking the provider for the tracks", async () => {
		await openItem(lanternKeeper());
		const ask = async () => {
			download.requests.length = 0;
			fireEvent.click(screen.getByRole("button", { name: "Download" }));
			await flush();
			return download.requests[0].tracks?.map((t) => t.language);
		};
		// mpv lists none while the stream opens.
		expect(await ask()).toBeUndefined();
		await setMpv({ state: { tracks: [track(1, "en", 6, true), track(2, "fr", 2, false)] } });
		expect(await ask()).toEqual(["en", "fr"]);
	});
});

describe("phones, tablets and TV boxes", () => {
	it("tells the lock screen what plays on a phone", async () => {
		env.os = "ios";
		const logo = "https://img.example.test/news24.png";
		await openItem(makeNewsChannel({ logoUrl: logo }));
		expect(tauri.mpvSetMediaInfo).toHaveBeenLastCalledWith("News 24", true, logo);
	});

	it("tells mpv on the desktop that a channel is live", async () => {
		await openItem(makeNewsChannel());
		expect(tauri.mpvSetMediaInfo).toHaveBeenLastCalledWith("News 24", true, null);
	});

	it("leaves out the volume slider and the shortcut list on an iPad", async () => {
		setUpTouchScreen();
		await openItem(lanternKeeper());
		expect(screen.queryByRole("slider", { name: "Volume" })).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Keyboard shortcuts" })
		).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Fullscreen" })).toBeInTheDocument();
	});
});

describe("the TV player", () => {
	const sports = makeNewsChannel({
		id: "ch2",
		name: "Sports",
		url: "http://live.example.test/sports.ts",
	});
	const music = makeNewsChannel({
		id: "ch3",
		name: "Music",
		url: "http://live.example.test/music.ts",
	});

	/** The name of what's on, in the details that Up and the channel keys show. */
	const tvTitle = () => within(tvBar()).getByRole("heading", { level: 2 });

	/** A time on a half hour, so the clock reads the same in every test. */
	const NOW_MS = 1_800_000_000_000;

	/** The row the cursor is on in a panel's list. */
	const cursor = () => screen.getByRole("option", { selected: true });

	/** A dialog with this name, if it shows. */
	const dialog = (name: string) => screen.queryByRole("dialog", { name });

	/** Turns on the clock the bar's timer runs on. */
	const fakeTimers = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

	/** Opens the movie with details to look up subtitles with, 2 seconds in. */
	const openWithSubtitles = async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
	};

	/** Opens the subtitle panel and picks the English subtitles it offers. */
	const pickSubtitles = async () => {
		await openTvRow();
		fireEvent.click(tvButton("Subtitles"));
		fireEvent.click(screen.getByRole("button", { name: "Pick English" }));
		await flush();
	};

	const closeSubtitles = () =>
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));

	beforeEach(() => {
		env.os = "android";
		window.__CINETTE_TV__ = true;
	});

	afterEach(() => {
		delete window.__CINETTE_TV__;
	});

	describe("what it shows", () => {
		it("leaves out the desktop's controls, since it has its own bar for the remote", async () => {
			setTouchPoints(0);
			await openItem(lanternKeeper());
			expect(screen.queryByRole("slider", { name: "Volume" })).not.toBeInTheDocument();
			expect(
				screen.queryByRole("button", { name: "Keyboard shortcuts" })
			).not.toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Fullscreen" })).not.toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
			expect(tvBar()).not.toHaveClass("invisible");
		});

		it("has no back button or empty message, even in a phone's layout", async () => {
			env.layoutMode = "mobile";
			renderPlayer(null);
			await flush();
			expect(screen.queryByRole("button", { name: "Back" })).not.toBeInTheDocument();
			expect(
				screen.queryByText("Select a channel to start watching")
			).not.toBeInTheDocument();
			await press("ArrowUp");
			expect(tvTitle()).toBeEmptyDOMElement();
		});

		it("shows the name once, in the details Up shows", async () => {
			await openItem(makeNewsChannel());
			expect(screen.queryByText("News 24")).not.toBeInTheDocument();
			await press("ArrowUp");
			expect(screen.getAllByText("News 24")).toHaveLength(1);
			expect(tvTitle()).toHaveTextContent("News 24");
		});

		it("names a bare stream address as it came, with no info to show", async () => {
			renderPlayer({ url: "http://live.example.test/radio.ts", channelName: "Harbor Radio" });
			await flush();
			await press("ArrowUp");
			expect(tvTitle()).toHaveTextContent("Harbor Radio");
			expect(hasTvButton("Info")).toBe(false);
		});

		it("shows a movie's own details with Up, over the video's scrim", async () => {
			tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
			await openItem(lanternKeeper());
			await press("ArrowUp");
			expect(screen.getByText(lanternOmdb().plot!)).toBeInTheDocument();
			expect(
				screen.queryByText("No schedule information for this channel")
			).not.toBeInTheDocument();
			expect(tvBar().style.background).toContain("rgba(0, 0, 0, 0.84) 40%");
		});

		it("leaves the bar out while mpv draws in a window of its own", async () => {
			await openItem(lanternKeeper());
			expect(tvBar()).toBeInTheDocument();
			await setMpv({ fallbackActive: true });
			expect(tvBar()).not.toBeInTheDocument();
		});

		it("shows how far a movie got, and what OK does", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: { ...playing(MOVIE_URL, 900, 3600), buffered: [0, 1800] } });
			const bar = screen.getByRole("progressbar", { name: "Position" });
			expect(bar).toHaveAttribute("aria-valuenow", "25");
			expect(bar).toHaveAttribute("aria-valuetext", "15:00 of 1:00:00");
			expect(screen.getByTestId("buffered").style.width).toBe("50%");
			expect(
				screen.getByText("Left and Right skip. Up or Down shows the controls. OK pauses.")
			).toBeInTheDocument();
			await setMpv({ state: paused(MOVIE_URL, 900, 3600) });
			expect(
				screen.getByText("Left and Right skip. Up or Down shows the controls. OK plays.")
			).toBeInTheDocument();
		});

		it("shows when the movie ends", async () => {
			vi.spyOn(Date, "now").mockReturnValue(NOW_MS);
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 0, 3600) });
			await openTvRow();
			expect(
				screen.getByText(`Ends at ${formatHHMM(NOW_MS / 1000 + 3600)}`)
			).toBeInTheDocument();
		});

		it("shows a live channel against the broadcast, with the guide in its details", async () => {
			await openItem(makeNewsChannel());
			expect(screen.getByRole("progressbar", { name: "Position" })).toHaveAttribute(
				"aria-valuetext",
				"Live"
			);
			expect(
				screen.getByText("Up or Down shows the controls. OK plays.")
			).toBeInTheDocument();
			expect(
				screen.queryByText("No schedule information for this channel")
			).not.toBeInTheDocument();
			await press("ArrowUp");
			expect(
				screen.getByText("No schedule information for this channel")
			).toBeInTheDocument();
		});

		it("offers no retry buttons over a live channel, since OK retries", async () => {
			fakeTimers();
			await openItem(makeNewsChannel());
			await setMpv({ opening: true });
			wait(45_000);
			expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
			await setMpv({ opening: false, loadFailed: true });
			expect(screen.getByText("Stream unavailable")).toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
		});

		it("starts its subtitles larger, to read from across the room", async () => {
			await openWithSubtitles();
			await openTvRow();
			fireEvent.click(tvButton("Subtitles"));
			expect(
				screen.getByText("Text 26 in system-ui, sans-serif, delay 0, at 50 88")
			).toBeInTheDocument();
		});
	});

	describe("when the bar shows", () => {
		it.each([
			["a paused video", { state: paused(MOVIE_URL, 100, 3600) }],
			["a stream that failed to load", { loadFailed: true }],
			["a stream that failed to open", { openFailed: true }],
		])("keeps it up for %s", async (_, patch) => {
			fakeTimers();
			await openItem(lanternKeeper());
			await setMpv(patch);
			wait(6000);
			expect(tvBar()).not.toHaveClass("invisible");
		});

		it("hides it behind the source panel, and gives the panel the focus", async () => {
			await openItem(lanternKeeper());
			expect(tvBar()).not.toHaveClass("invisible");
			await openTvTray();
			fireEvent.click(tvTile("Source"));
			await flush();
			expect(tvBar()).toHaveClass("invisible");
			expect(cursor()).toHaveFocus();
		});

		it("hides it behind the guide, and gives the guide the focus", async () => {
			env.channels = [makeNewsChannel()];
			await openItem(makeNewsChannel());
			await press("ContextMenu");
			expect(tvBar()).toHaveClass("invisible");
			expect(cursor()).toHaveFocus();
		});

		it("hides it behind the info", async () => {
			await openItem(lanternKeeper());
			await openTvRow();
			fireEvent.click(tvButton("Info"));
			expect(tvBar()).toHaveClass("invisible");
		});

		it("hides it behind the subtitle panel", async () => {
			await openWithSubtitles();
			await openTvRow();
			fireEvent.click(tvButton("Subtitles"));
			expect(tvBar()).toHaveClass("invisible");
		});

		it("comes back on the video alone once a panel closes", async () => {
			await openItem(lanternKeeper());
			await openTvTray();
			fireEvent.click(tvTile("Source"));
			await flush();
			await press("Escape");
			await flush();
			expect(tvBar()).not.toHaveClass("invisible");
			expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
		});

		it("leaves the focus with a dialog from elsewhere as it hides", async () => {
			fakeTimers();
			await openItem(lanternKeeper());
			render(
				<Dialog label="Elsewhere" onClose={() => {}}>
					<button type="button">Stay</button>
				</Dialog>
			);
			await flush();
			expect(screen.getByRole("button", { name: "Stay" })).toHaveFocus();
			wait(6000);
			expect(tvBar()).toHaveClass("invisible");
			expect(screen.getByRole("button", { name: "Stay" })).toHaveFocus();
		});

		it("leaves the focus with a dialog from elsewhere as the buttons hide", async () => {
			fakeTimers();
			await openItem(lanternKeeper());
			await openTvRow();
			render(
				<Dialog label="Elsewhere" onClose={() => {}}>
					<button type="button">Stay</button>
				</Dialog>
			);
			await flush();
			expect(screen.getByRole("button", { name: "Stay" })).toHaveFocus();
			wait(6000);
			expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Stay" })).toHaveFocus();
		});

		it("closes the buttons as it hides, so a key brings back only the bar", async () => {
			fakeTimers();
			await openItem(makeNewsChannel());
			await openTvRow();
			expect(tvRow()).toBeInTheDocument();
			wait(6000);
			await press("q");
			expect(tvBar()).not.toHaveClass("invisible");
			expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
		});
	});

	describe("the keys on the remote", () => {
		it("leaves a panel's keys to the panel", async () => {
			await openItem(lanternKeeper());
			await openTvTray();
			fireEvent.click(tvTile("Source"));
			await flush();
			await press("MediaStop");
			await press("Info");
			expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
			expect(dialog("Info on The Lantern Keeper")).not.toBeInTheDocument();
		});

		it("saves the place and ends the play record before the stop key stops", async () => {
			await openItem(lanternKeeper());
			await playThrough([690, 700]);
			await press("MediaStop");
			const stopped = fakeMpv.actions.stop.mock.invocationCallOrder[0];
			const saves = tauri.savePlaybackPosition.mock;
			const lastSave = saves.calls.findIndex(([, position]) => position === 700);
			expect(lastSave).toBeGreaterThan(-1);
			expect(saves.invocationCallOrder[lastSave]).toBeLessThan(stopped);
			expect(tauri.recordPlayEnd.mock.invocationCallOrder[0]).toBeLessThan(stopped);
		});

		it("stops and goes to the channels with the stop key, even from a button", async () => {
			await openItem(lanternKeeper());
			await openTvRow();
			expect(tvRow()).toContainElement(document.activeElement as HTMLElement);
			await press("MediaStop");
			expect(fakeMpv.actions.stop).toHaveBeenCalledTimes(1);
			expect(screen.getByText("Channel list")).toBeInTheDocument();
		});

		it.each([
			["load", { loadFailed: true }],
			["open", { openFailed: true }],
		])("tries again with OK when a live channel fails to %s", async (_, failure) => {
			await openItem(makeNewsChannel());
			await setMpv(failure);
			expect(screen.getByText("OK tries again. Menu shows the guide.")).toBeInTheDocument();
			expect(await press("Enter")).toBe(false);
			expect(fakeMpv.actions.reload).toHaveBeenCalledTimes(1);
			expect(dialog("Guide")).not.toBeInTheDocument();
		});

		it("tries again with OK on a failed movie, and doesn't play it", async () => {
			await openItem(lanternKeeper());
			await setMpv({ loadFailed: true });
			expect(screen.getByText("OK tries again.")).toBeInTheDocument();
			expect(await press("Enter")).toBe(false);
			expect(fakeMpv.actions.reload).toHaveBeenCalledTimes(1);
			expect(fakeMpv.actions.play).not.toHaveBeenCalled();
		});

		it("pauses a healthy live channel with OK", async () => {
			await openItem(makeNewsChannel());
			await setMpv({ state: playing(NEWS_URL, 100, 0) });
			expect(await press("Enter")).toBe(false);
			expect(fakeMpv.actions.pause).toHaveBeenCalledTimes(1);
			expect(fakeMpv.actions.reload).not.toHaveBeenCalled();
			expect(dialog("Guide")).not.toBeInTheDocument();
		});

		it.each(["ContextMenu", "Guide"])(
			"opens the guide with %s on a live channel, and goes on playing",
			async (key) => {
				await openItem(makeNewsChannel());
				await setMpv({ state: playing(NEWS_URL, 100, 0) });
				expect(await press(key)).toBe(false);
				expect(dialog("Guide")).toBeInTheDocument();
				expect(fakeMpv.actions.pause).not.toHaveBeenCalled();
			}
		);

		it("steps through the channels with the channel keys, and loads the one it stops on", async () => {
			fakeTimers();
			env.channels = [makeNewsChannel(), sports, music];
			await openItem(makeNewsChannel());
			await press("ChannelDown");
			expect(tvTitle()).toHaveTextContent("Sports");
			expect(within(tvBar()).getByText("S")).toBeInTheDocument();
			wait(349);
			expect(loadedUrls()).toEqual([NEWS_URL]);
			await press("ChannelDown");
			expect(tvTitle()).toHaveTextContent("Music");
			wait(350);
			await flush();
			expect(loadedUrls()).toEqual([NEWS_URL, music.url]);
			expect(tvTitle()).toHaveTextContent("Music");
			await press("ChannelUp");
			expect(tvTitle()).toHaveTextContent("Sports");
		});

		it("stays on the channel with the D-pad's Up and Down", async () => {
			fakeTimers();
			env.channels = [makeNewsChannel(), sports];
			await openItem(makeNewsChannel());
			await press("ArrowDown");
			expect(tvRow()).toBeInTheDocument();
			await press("Escape");
			await press("ArrowUp");
			wait(350);
			await flush();
			expect(loadedUrls()).toEqual([NEWS_URL]);
			expect(tvTitle()).toHaveTextContent("News");
		});

		it("offers the guide with the Menu key on a failed one, and doesn't try it again", async () => {
			env.channels = [makeNewsChannel(), sports];
			await openItem(makeNewsChannel());
			await setMpv({ loadFailed: true });
			await press("ContextMenu");
			expect(dialog("Guide")).toBeInTheDocument();
			expect(fakeMpv.actions.reload).not.toHaveBeenCalled();
		});

		it("steps to another channel with a channel key on a failed one, and doesn't try it again", async () => {
			env.channels = [makeNewsChannel(), sports];
			await openItem(makeNewsChannel());
			await setMpv({ loadFailed: true });
			await press("ChannelUp");
			expect(tvTitle()).toHaveTextContent("Sports");
			expect(fakeMpv.actions.reload).not.toHaveBeenCalled();
		});

		it.each([
			["ChannelUp", ep1],
			["PageUp", ep1],
			["ChannelDown", ep3],
			["PageDown", ep3],
		])("plays the episode next to this one with %s", async (key, episode) => {
			await openItem(ep2, { episodes: [ep1, ep2, ep3] });
			expect(await press(key)).toBe(false);
			expect(loadedUrls()).toEqual([ep2.url, episode.url]);
		});

		it.each([
			["ChannelUp", ep1],
			["ChannelDown", ep2],
		])("takes %s without an error when there's no episode that way", async (key, episode) => {
			const errors = vi.fn((e: ErrorEvent) => e.preventDefault());
			window.addEventListener("error", errors);
			await openItem(episode, { episodes: [ep1, ep2] });
			await press(key);
			window.removeEventListener("error", errors);
			expect(errors).not.toHaveBeenCalled();
			expect(loadedUrls()).toEqual([episode.url]);
		});

		it.each(["Info", "ContextMenu"])("opens a movie's info with %s", async (key) => {
			await openItem(lanternKeeper());
			await press(key);
			expect(dialog("Info on The Lantern Keeper")).toBeInTheDocument();
		});

		it("has no info for a recording, from the key or a button", async () => {
			await openItem(
				makeChannel({
					id: "rec1",
					name: "City News recording",
					url: "/recordings/city-news.ts",
					contentType: "recording",
				})
			);
			await openTvRow();
			expect(hasTvButton("Info")).toBe(false);
			await press("Info");
			expect(dialog("Info on City News recording")).not.toBeInTheDocument();
			await press("ArrowUp");
			expect(dialog("Info on City News recording")).not.toBeInTheDocument();
		});

		it("goes back to the video with Back on a button, and stays in the player", async () => {
			await openItem(makeNewsChannel());
			await openTvRow();
			expect(tvRow()).toContainElement(document.activeElement as HTMLElement);
			expect(await press("Escape")).toBe(false);
			expect(playerArea()).toHaveFocus();
			expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
			expect(tvBar()).toHaveClass("invisible");
			expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
			expect(screen.queryByText("Channel list")).not.toBeInTheDocument();
		});

		it("leaves only the bar up with Back while paused", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: paused(MOVIE_URL, 100, 3600) });
			await openTvRow();
			await press("Escape");
			expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
			expect(tvBar()).not.toHaveClass("invisible");
			expect(
				screen.getByText("Left and Right skip. Up or Down shows the controls. OK plays.")
			).toBeInTheDocument();
		});
	});

	describe("its buttons", () => {
		it.each([
			["the stream hasn't started", { isPlaying: false, isPaused: false }, "Play"],
			["mpv holds a paused stream", { isPlaying: true, isPaused: true }, "Play"],
			["it's playing", { isPlaying: true, isPaused: false }, "Pause"],
		])("presses play or pause when %s", async (_, state, label) => {
			await openItem(lanternKeeper());
			await setMpv({ state: { currentUrl: MOVIE_URL, ...state } });
			await openTvRow();
			fireEvent.click(tvButton(label));
			const { play, pause } = fakeMpv.actions;
			expect(play).toHaveBeenCalledTimes(label === "Play" ? 1 : 0);
			expect(pause).toHaveBeenCalledTimes(label === "Pause" ? 1 : 0);
		});

		it.each([
			["Back 10 s", 90],
			["Forward 10 s", 110],
		])("skips a movie with %s", async (label, to) => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 100, 3600) });
			await openTvRow();
			fireEvent.click(tvButton(label));
			expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(to);
		});

		it.each([
			["still opens", { opening: true }],
			["failed to load", { loadFailed: true }],
			["failed to open", { openFailed: true }],
		])("offers to try again when the stream %s", async (_, patch) => {
			await openItem(lanternKeeper());
			await setMpv(patch);
			await openTvRow();
			expect(hasTvButton("Play")).toBe(false);
			fireEvent.click(tvButton("Try again"));
			expect(fakeMpv.actions.reload).toHaveBeenCalledTimes(1);
		});

		it("opens the guide from its button", async () => {
			await openItem(makeNewsChannel());
			await openTvRow();
			fireEvent.click(tvButton("Guide"));
			await flush();
			expect(dialog("Guide")).toBeInTheDocument();
		});

		it("offers the guide only on live TV", async () => {
			await openItem(lanternKeeper());
			await openTvRow();
			expect(hasTvButton("Guide")).toBe(false);
		});

		it.each([
			["Previous episode", ep1],
			["Next episode", ep3],
		])("plays the episode next to this one with %s", async (label, episode) => {
			await openItem(ep2, { episodes: [ep1, ep2, ep3] });
			await openTvRow();
			fireEvent.click(tvButton(label));
			await flush();
			expect(loadedUrls()).toEqual([ep2.url, episode.url]);
		});

		it("marks the subtitles button while subtitles show", async () => {
			await openWithSubtitles();
			await openTvRow();
			expect(within(tvButton("Subtitles")).queryByTestId("dot")).not.toBeInTheDocument();
			fireEvent.click(tvButton("Subtitles"));
			fireEvent.click(screen.getByRole("button", { name: "Pick English" }));
			await flush();
			closeSubtitles();
			await openTvRow();
			expect(within(tvButton("Subtitles")).getByTestId("dot")).toBeInTheDocument();
		});

		it("offers subtitles only with details to look them up by", async () => {
			await openItem(lanternKeeper());
			await openTvRow();
			expect(hasTvButton("Subtitles")).toBe(false);
		});
	});

	describe("its tray", () => {
		it("offers another source only when there is one, and says which plays", async () => {
			await openItem(harborLights());
			await openTvTray();
			expect(hasTvTile("Source")).toBe(false);
			cleanup();
			await openItem(lanternKeeper());
			await openTvTray();
			expect(within(tvTile("Source")).getByText("1 of 2")).toBeInTheDocument();
		});

		it("offers autoplay only for a show, and turns it off and on", async () => {
			await openItem(lanternKeeper());
			await openTvTray();
			expect(hasTvTile("Autoplay")).toBe(false);
			cleanup();
			await openItem(ep1, { episodes: [ep1, ep2] });
			await openTvTray();
			expect(tvTile("Autoplay")).toHaveTextContent("On");
			fireEvent.click(tvTile("Autoplay"));
			expect(tvTile("Autoplay")).toHaveTextContent("Off");
			fireEvent.click(tvTile("Autoplay"));
			expect(tvTile("Autoplay")).toHaveTextContent("On");
		});

		it.each([
			["a movie", lanternKeeper(), "Download"],
			["live TV", makeNewsChannel(), "Record"],
		])(
			"shows saving %s greyed out, since a TV has nowhere to keep it",
			async (_, item, label) => {
				await openItem(item);
				await openTvTray();
				const save = tvTile(label);
				expect(save).toHaveAttribute("aria-disabled", "true");
				expect(save).toHaveTextContent("Needs storage");
				fireEvent.click(save);
				expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
			}
		);

		describe("audio", () => {
			const track = (id: number, extra: Partial<MpvTrack>): MpvTrack => ({
				id,
				type: "audio",
				title: null,
				lang: null,
				codec: "aac",
				default: false,
				selected: false,
				external: false,
				channels: 2,
				...extra,
			});
			const tracks = [
				track(1, { lang: "en", selected: true }),
				track(2, { lang: "fr", channels: 6 }),
				track(1, { type: "video", codec: "h264", channels: null, selected: true }),
			];

			it("offers no audio until the stream says what it has", async () => {
				await openItem(lanternKeeper());
				await openTvTray();
				expect(hasTvTile("Audio")).toBe(false);
			});

			it("names the track that plays, and plays the one picked", async () => {
				await openItem(lanternKeeper());
				await setMpv({ state: { tracks } });
				await openTvTray();
				expect(tvTile("Audio")).toHaveTextContent("English Stereo");
				fireEvent.click(tvTile("Audio"));
				await flush();
				expect(dialog("Audio")).toBeInTheDocument();
				expect(screen.getByRole("listbox", { name: "Audio tracks" })).toBeInTheDocument();
				expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual([
					expect.stringContaining("English Stereo"),
					expect.stringContaining("French 5.1"),
				]);
				expect(cursor()).toHaveTextContent("English Stereo");
				await press("ArrowDown");
				await press("Enter");
				expect(dialog("Audio")).not.toBeInTheDocument();
				expect(fakeMpv.actions.selectAudio).toHaveBeenCalledWith(2);
			});

			it("keeps the list open, with no track marked, once none of them plays", async () => {
				await openItem(lanternKeeper());
				await setMpv({ state: { tracks } });
				await openTvTray();
				fireEvent.click(tvTile("Audio"));
				await flush();
				expect(screen.getByLabelText("Selected")).toBeInTheDocument();
				await setMpv({
					state: { tracks: tracks.map((t) => ({ ...t, selected: false })) },
				});
				expect(screen.getAllByRole("option")).toHaveLength(2);
				expect(screen.queryByLabelText("Selected")).not.toBeInTheDocument();
			});

			it("shows a track another device picked as mpv reports it", async () => {
				await openItem(lanternKeeper());
				await setMpv({ state: { tracks } });
				await openTvTray();
				await setMpv({
					state: {
						tracks: tracks.map((t) =>
							t.type === "audio" ? { ...t, selected: t.id === 2 } : t
						),
					},
				});
				expect(tvTile("Audio")).toHaveTextContent("French 5.1");
			});
		});

		describe("speed", () => {
			const pickSpeed = async (steps: number) => {
				await openTvTray();
				fireEvent.click(tvTile("Speed"));
				await flush();
				for (let i = 0; i < steps; i++) await press("ArrowDown");
				await press("Enter");
			};

			it("evens out the volume as picked, and keeps that for what plays next", async () => {
				await openItem(lanternKeeper());
				await openTvTray();
				expect(tvTile("Volume leveling")).toHaveTextContent("Off");
				fireEvent.click(tvTile("Volume leveling"));
				await flush();
				expect(dialog("Volume leveling")).toBeInTheDocument();
				expect(
					screen.getByRole("heading", { name: "Volume leveling" })
				).toBeInTheDocument();
				expect(
					screen.getByRole("listbox", { name: "Volume leveling" })
				).toBeInTheDocument();
				expect(cursor()).toHaveTextContent("Off");
				await press("ArrowDown");
				await press("Enter");
				expect(dialog("Volume leveling")).not.toBeInTheDocument();
				expect(tauri.mpvSetLeveling).toHaveBeenLastCalledWith("same");
				expect(tauri.mpvSetSpeed).not.toHaveBeenCalled();
				await setMpv({ loadId: 1 });
				await openTvTray();
				expect(tvTile("Volume leveling")).toHaveTextContent("Same volume");
			});

			it("plays at the speed picked, and says when it ends at that speed", async () => {
				vi.spyOn(Date, "now").mockReturnValue(NOW_MS);
				await openItem(lanternKeeper());
				await setMpv({ state: playing(MOVIE_URL, 900, 3600) });
				await openTvTray();
				expect(tvTile("Speed")).toHaveTextContent("Normal");
				await press("Escape");
				await pickSpeed(2);
				expect(dialog("Speed")).not.toBeInTheDocument();
				expect(tauri.mpvSetSpeed).toHaveBeenCalledWith(1.5);
				await openTvTray();
				expect(tvTile("Speed")).toHaveTextContent("1.5×");
				expect(
					screen.getByText(`Ends at ${formatHHMM(NOW_MS / 1000 + 1800)}`)
				).toBeInTheDocument();
			});

			it("marks the speed it plays at", async () => {
				await openItem(lanternKeeper());
				await openTvTray();
				fireEvent.click(tvTile("Speed"));
				await flush();
				expect(dialog("Speed")).toBeInTheDocument();
				expect(screen.getByRole("listbox", { name: "Speeds" })).toBeInTheDocument();
				expect(screen.getAllByRole("option")).toHaveLength(6);
				expect(within(cursor()).getByLabelText("Selected")).toBeInTheDocument();
				expect(cursor()).toHaveTextContent("Normal");
			});

			it("starts what plays next at normal speed", async () => {
				await openItem(lanternKeeper());
				await pickSpeed(1);
				await setMpv({ loadId: 1 });
				await openTvTray();
				expect(tvTile("Speed")).toHaveTextContent("Normal");
			});

			it("has no speed on live TV, which can't run ahead of the broadcast", async () => {
				await openItem(makeNewsChannel());
				await openTvTray();
				expect(hasTvTile("Speed")).toBe(false);
			});
		});
	});

	describe("live TV's buffer", () => {
		/** The player's clock, in milliseconds, as mpv's polls read it. */
		const T0 = 50_000;

		/**
		 * Plays the news 10 minutes in with the last 2½ minutes held, then
		 * reports `position`, still at the same moment, so the broadcast is at 600.
		 */
		const playNewsAt = async (position: number, held: [number, number] = [450, 600]) => {
			vi.spyOn(performance, "now").mockReturnValue(T0);
			await openItem(makeNewsChannel());
			await setMpv({ state: { ...playing(NEWS_URL, 600, 0), buffered: held } });
			if (position !== 600) await setMpv({ state: { position } });
		};
		const bar = () => within(tvBar()).getByRole("progressbar", { name: "Position" });

		it("skips back through what the stream holds with Left, and says how far behind", async () => {
			await playNewsAt(600);
			expect(
				screen.getByText("Left and Right skip. Up or Down shows the controls. OK pauses.")
			).toBeInTheDocument();
			expect(bar()).toHaveAttribute("aria-valuetext", "Live");
			expect(screen.queryByTestId("rewindable")).not.toBeInTheDocument();
			expect(await press("ArrowLeft")).toBe(false);
			expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(590);
			await setMpv({ state: { position: 590 } });
			expect(bar()).toHaveAttribute("aria-valuetext", "−0:10 behind live");
			expect(within(tvBar()).getByText("GO LIVE")).toBeInTheDocument();
			expect(
				screen.getByText(
					"Left and Right skip. Up or Down shows the controls. OK goes live."
				)
			).toBeInTheDocument();
		});

		it("shows what can be gone back to", async () => {
			await playNewsAt(590);
			// 5 minutes back from now, the stream holds from 2½ minutes back.
			const band = screen.getByTestId("rewindable");
			expect(band.style.left).toBe("50%");
			expect(band.style.width).toBe("50%");
		});

		it("ends what can be gone back to where the stream stops holding", async () => {
			await playNewsAt(580, [450, 585]);
			// 2½ minutes back to 15 seconds back, out of 5 minutes.
			const band = screen.getByTestId("rewindable");
			expect(band.style.left).toBe("50%");
			expect(band.style.width).toBe("45%");
		});

		it("goes no further forward than the broadcast with Right", async () => {
			// The stream can hold a little past where the broadcast was last seen.
			await playNewsAt(595, [450, 605]);
			await press("ArrowRight");
			expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(600);
		});

		it("skips as far as Settings says, and follows a change", async () => {
			await playNewsAt(600);
			act(() => writeSkipInterval("back", 5));
			await press("ArrowLeft");
			expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(595);
		});

		it("still counts as live 3 seconds behind the broadcast", async () => {
			await playNewsAt(597);
			expect(bar()).toHaveAttribute("aria-valuetext", "Live");
			expect(
				screen.getByText("Left and Right skip. Up or Down shows the controls. OK pauses.")
			).toBeInTheDocument();
			await press("Enter");
			expect(fakeMpv.actions.pause).toHaveBeenCalledTimes(1);
			expect(fakeMpv.actions.seek).not.toHaveBeenCalled();
		});

		it("starts over live after a reconnect, which starts the broadcast over", async () => {
			await playNewsAt(600);
			await setMpv({ reconnecting: true });
			vi.spyOn(performance, "now").mockReturnValue(T0 + 1000);
			await setMpv({ reconnecting: false, state: { position: 5, buffered: [0, 5] } });
			expect(bar()).toHaveAttribute("aria-valuetext", "Live");
		});

		it("goes back no further than the stream holds", async () => {
			await playNewsAt(455);
			await press("ArrowLeft");
			expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(450);
		});

		it("can't skip forward from the broadcast, and can once behind it", async () => {
			await playNewsAt(600);
			await openTvRow();
			expect(tvButton("Forward 10 s")).toHaveAttribute("aria-disabled", "true");
			await setMpv({ state: { position: 590 } });
			expect(tvButton("Forward 10 s")).not.toHaveAttribute("aria-disabled");
		});

		it("goes live with OK while the bar says so, in what the stream holds", async () => {
			await playNewsAt(590);
			expect(await press("Enter")).toBe(false);
			expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(600);
			expect(fakeMpv.actions.pause).not.toHaveBeenCalled();
		});

		it("goes live as far as the stream holds, within 3 seconds of the broadcast", async () => {
			await playNewsAt(590, [450, 597]);
			await press("Enter");
			await flush();
			expect(fakeMpv.actions.seek).toHaveBeenLastCalledWith(597);
			expect(loadedUrls()).toEqual([NEWS_URL]);
		});

		it("opens the channel again to go live when the stream holds too little", async () => {
			await playNewsAt(590, [450, 590]);
			await press("Enter");
			await flush();
			expect(fakeMpv.actions.seek).not.toHaveBeenCalled();
			expect(loadedUrls()).toEqual([NEWS_URL, NEWS_URL]);
		});

		it("pauses with OK while nothing shows, even behind live", async () => {
			fakeTimers();
			await playNewsAt(590);
			wait(6000);
			expect(tvBar()).toHaveClass("invisible");
			await press("Enter");
			expect(fakeMpv.actions.pause).toHaveBeenCalledTimes(1);
			expect(fakeMpv.actions.seek).not.toHaveBeenCalled();
		});

		it.each<[string, Partial<PolledMpvState>, string]>([
			["nothing has played", { currentUrl: NEWS_URL }, "OK plays"],
			// mpv can say what it holds before the first frame.
			["it only holds some", { currentUrl: NEWS_URL, buffered: [450, 600] }, "OK plays"],
			["it plays but holds nothing yet", playing(NEWS_URL, 600, 0), "OK pauses"],
		])("has nothing to skip through while %s", async (_, state, ok) => {
			const errors: unknown[] = [];
			const onError = (e: ErrorEvent) => errors.push(e.error);
			window.addEventListener("error", onError);
			await openItem(makeNewsChannel());
			await setMpv({ state });
			await press("ArrowLeft");
			window.removeEventListener("error", onError);
			expect(errors).toEqual([]);
			expect(fakeMpv.actions.seek).not.toHaveBeenCalled();
			expect(screen.getByText(`Up or Down shows the controls. ${ok}.`)).toBeInTheDocument();
		});
	});

	describe("the skip prompt", () => {
		const skipButton = () => screen.getByRole("button", { name: "Skip intro" });

		it("goes back to the video with Back, and Down opens the buttons again", async () => {
			await openWithIntro();
			await playThrough([61]);
			await press("ArrowDown");
			act(() => skipButton().focus());
			expect(await press("Escape")).toBe(false);
			expect(playerArea()).toHaveFocus();
			expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
			await press("ArrowDown");
			expect(tvButton("Pause")).toHaveFocus();
		});

		it("gives the player the focus as the focused button goes away", async () => {
			await openWithIntro();
			await playThrough([61]);
			act(() => skipButton().focus());
			await playThrough([121]);
			expect(playerArea()).toHaveFocus();
		});

		it("leaves the focus to the open buttons as the focused button goes away", async () => {
			await openWithIntro();
			await playThrough([61]);
			await press("ArrowDown");
			act(() => skipButton().focus());
			await playThrough([121]);
			expect(tvButton("Pause")).toHaveFocus();
		});

		const held = () => skipButton().closest(".invisible") !== null;

		it("stays beside the buttons, and holds while the tray or the details fill its corner", async () => {
			await openWithIntro();
			await playThrough([61]);
			expect(held()).toBe(false);
			await openTvRow();
			expect(held()).toBe(false);
			await press("ArrowDown");
			expect(held()).toBe(true);
			await press("Escape");
			await press("ArrowUp");
			expect(held()).toBe(true);
		});

		it("holds behind an open panel", async () => {
			await openWithIntro();
			await playThrough([61]);
			await openTvTray();
			fireEvent.click(tvTile("Source"));
			await flush();
			expect(held()).toBe(true);
		});

		it("holds behind the subtitle panel", async () => {
			await openWithIntro();
			await playThrough([61]);
			await openTvRow();
			fireEvent.click(tvButton("Subtitles"));
			expect(held()).toBe(true);
		});
	});

	describe("the guide panel", () => {
		const names = () => screen.getAllByRole("option").map((row) => row.textContent);

		it("lists the channels Up and Down step through, on the one playing", async () => {
			env.channels = [makeNewsChannel(), sports, music];
			setZapList([sports, makeNewsChannel()]);
			await openItem(makeNewsChannel());
			await press("ContextMenu");
			expect(names()).toEqual([
				expect.stringContaining("Sports"),
				expect.stringContaining("News 24"),
			]);
			expect(cursor()).toHaveTextContent("News 24");
		});

		it("lists every live channel when the one playing isn't in that list", async () => {
			env.channels = [makeNewsChannel(), lanternKeeper(), sports];
			setZapList([music]);
			await openItem(makeNewsChannel());
			await press("ContextMenu");
			expect(names()).toEqual([
				expect.stringContaining("News 24"),
				expect.stringContaining("Sports"),
			]);
		});

		it("closes and plays the channel picked, with the details up to say what's on", async () => {
			fakeTimers();
			env.channels = [makeNewsChannel(), sports];
			await openItem(makeNewsChannel());
			await press("ContextMenu");
			wait(6000);
			await press("ArrowDown");
			await press("Enter");
			expect(dialog("Guide")).not.toBeInTheDocument();
			expect(loadedUrls()).toEqual([NEWS_URL, sports.url]);
			expect(tvBar()).not.toHaveClass("invisible");
			expect(tvTitle()).toHaveTextContent("Sports");
		});

		it("closes with Back and goes on playing", async () => {
			await openItem(makeNewsChannel());
			await press("ContextMenu");
			await press("Escape");
			await flush();
			expect(dialog("Guide")).not.toBeInTheDocument();
			expect(loadedUrls()).toEqual([NEWS_URL]);
			expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
			expect(screen.queryByText("Channel list")).not.toBeInTheDocument();
		});
	});

	describe("the source panel", () => {
		const openSources = async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 900, 3600) });
			await openTvTray();
			fireEvent.click(tvTile("Source"));
			await flush();
		};

		it("marks what's playing", async () => {
			await openSources();
			expect(dialog("Source")).toBeInTheDocument();
			expect(screen.getByRole("listbox", { name: "Sources" })).toBeInTheDocument();
			expect(within(cursor()).getByLabelText("Selected")).toBeInTheDocument();
		});

		it("closes and switches in place, keeping the position", async () => {
			await openSources();
			await press("ArrowDown");
			await press("Enter");
			expect(dialog("Source")).not.toBeInTheDocument();
			expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(MIRROR_URL, 900, true);
		});

		it("closes with Back and goes on playing", async () => {
			await openSources();
			await press("Escape");
			await flush();
			expect(dialog("Source")).not.toBeInTheDocument();
			expect(loadedUrls()).toEqual([MOVIE_URL]);
		});
	});

	describe("the subtitle panel", () => {
		it("leaves no sample subtitle behind as it closes", async () => {
			await openWithSubtitles();
			await openTvRow();
			fireEvent.click(tvButton("Subtitles"));
			closeSubtitles();
			expect(screen.queryByText("Sample subtitle text")).not.toBeInTheDocument();
		});

		it("gets what the player knows, in place of the desktop's picker", async () => {
			await openWithSubtitles();
			await openTvRow();
			fireEvent.click(tvButton("Subtitles"));
			expect(dialog("TV subtitles")).toBeInTheDocument();
			expect(dialog("Subtitle picker")).not.toBeInTheDocument();
			expect(screen.getByText("Looking up tt9000001 season none episode none")).toBeVisible();
			fireEvent.click(screen.getByRole("button", { name: "Pick English" }));
			await flush();
			expect(screen.getByText("Current subtitle 101")).toBeInTheDocument();
			closeSubtitles();
			expect(dialog("TV subtitles")).not.toBeInTheDocument();
		});

		it("changes the text, and sends the delay to mpv", async () => {
			await openWithSubtitles();
			await openTvRow();
			fireEvent.click(tvButton("Subtitles"));
			for (const name of [
				"Bigger subtitles",
				"Serif subtitles",
				"Delay subtitles",
				"Raise subtitles",
			]) {
				fireEvent.click(screen.getByRole("button", { name }));
			}
			expect(
				screen.getByText("Text 30 in Georgia, serif, delay 1.5, at 50 40")
			).toBeInTheDocument();
			expect(tauri.mpvSetSubDelay).toHaveBeenCalledWith(1.5);
		});

		it("moves the subtitles beside the panel, above the bar, and down once it hides", async () => {
			fakeTimers();
			await openWithSubtitles();
			await pickSubtitles();
			expect(subtitleBox("Mind the lantern").style.left).toBe("34%");
			expect(subtitleBox("Mind the lantern").style.top).toBe("88%");
			closeSubtitles();
			await flush();
			expect(subtitleBox("Mind the lantern").style.left).toBe("50%");
			expect(subtitleBox("Mind the lantern").style.top).toBe("72%");
			wait(6000);
			expect(subtitleBox("Mind the lantern").style.top).toBe("88%");
		});

		it("moves the subtitles above the buttons, the tray and the details as each shows", async () => {
			await openWithSubtitles();
			await pickSubtitles();
			closeSubtitles();
			await flush();
			await press("ArrowDown");
			expect(subtitleBox("Mind the lantern").style.top).toBe("58%");
			await press("ArrowDown");
			expect(subtitleBox("Mind the lantern").style.top).toBe("40%");
			await press("Escape");
			await press("ArrowUp");
			expect(subtitleBox("Mind the lantern").style.top).toBe("24%");
		});

		it("has mpv draw its own subtitles above the bar too, and back down once it hides", async () => {
			fakeTimers();
			await openItem(lanternKeeper());
			expect(tauri.mpvSetSubPos).toHaveBeenLastCalledWith(72);
			await press("ArrowDown");
			expect(tauri.mpvSetSubPos).toHaveBeenLastCalledWith(58);
			wait(6000);
			expect(tauri.mpvSetSubPos).toHaveBeenLastCalledWith(100);
		});

		it("tells each new mpv where the subtitles go, and goes on when it can't", async () => {
			tauri.mpvSetSubPos.mockRejectedValue("no mpv instance");
			await openItem(lanternKeeper());
			tauri.mpvSetSubPos.mockClear();
			await setMpv({ loadId: 1 });
			expect(tauri.mpvSetSubPos).toHaveBeenCalledExactlyOnceWith(72);
		});

		it("leaves subtitles the viewer raised past the bar where they are", async () => {
			fakeTimers();
			await openWithSubtitles();
			await pickSubtitles();
			fireEvent.click(screen.getByRole("button", { name: "Raise subtitles" }));
			closeSubtitles();
			await flush();
			expect(subtitleBox("Mind the lantern").style.top).toBe("40%");
			wait(6000);
			expect(subtitleBox("Mind the lantern").style.top).toBe("40%");
		});
	});

	describe("the resume prompt", () => {
		const openWithResumePoint = async () => {
			remember(saved(MOVIE_KEY, 900, 3600));
			await openItem(lanternKeeper());
		};
		const resumeDialog = () => dialog("Resume The Lantern Keeper");

		it("asks with its own prompt, on Resume, with the bar out of the way", async () => {
			await openWithResumePoint();
			expect(resumePrompt()).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "Resume" })).toHaveFocus();
			expect(tvBar()).toHaveClass("invisible");
			fireEvent.click(screen.getByRole("button", { name: "Resume" }));
			await flush();
			expect(resumeDialog()).not.toBeInTheDocument();
			expect(tvBar()).not.toHaveClass("invisible");
			expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(MOVIE_URL, 900);
		});

		it("starts over and forgets the point", async () => {
			await openWithResumePoint();
			fireEvent.click(screen.getByRole("button", { name: "Start over" }));
			await flush();
			expect(tauri.deletePlaybackPosition).toHaveBeenCalledWith(MOVIE_KEY);
			expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(MOVIE_URL, undefined);
		});

		it("goes back to the list with Back", async () => {
			await openWithResumePoint();
			await press("Escape");
			await flush();
			expect(screen.getByText("Channel list")).toBeInTheDocument();
		});
	});

	describe("for a device controlling it", () => {
		it("plays what that device sends over the resume prompt, and the remote still drives it", async () => {
			remember(saved(MOVIE_KEY, 900, 3600));
			await openItem(lanternKeeper());
			expect(screen.getByRole("button", { name: "Resume" })).toHaveFocus();
			await act(() =>
				getMountedPlayer()!.load(
					{ kind: "local", channel: harborLights() },
					{ startAt: 120 }
				)
			);
			await flush();
			expect(dialog("Resume The Lantern Keeper")).not.toBeInTheDocument();
			expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(harborLights().url, 120);
			expect(getMountedPlayer()?.getState().item?.ref).toBe(harborLights().id);
			await setMpv({ state: playing(harborLights().url, 120, 5400) });
			await press("ArrowUp");
			expect(tvTitle()).toHaveTextContent("Harbor Lights");
		});

		it("goes back to the list as Back does when that device stops it", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 700, 3600) });
			await act(() => getMountedPlayer()!.stop());
			await flush();
			expect(fakeMpv.actions.stop).toHaveBeenCalledTimes(1);
			expect(screen.getByText("Channel list")).toBeInTheDocument();
		});
	});

	describe("the details", () => {
		it("shows its own for a movie, and plays the other source in place", async () => {
			tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 900, 3600) });
			await openTvRow();
			fireEvent.click(tvButton("Info"));
			expect(dialog("Info on The Lantern Keeper")).toBeInTheDocument();
			expect(dialog("About The Lantern Keeper")).not.toBeInTheDocument();
			expect(screen.getByText("Details tt9000001, guide none")).toBeInTheDocument();
			fireEvent.click(screen.getByRole("button", { name: "Play the second source" }));
			await flush();
			expect(dialog("Info on The Lantern Keeper")).not.toBeInTheDocument();
			expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(MIRROR_URL, 900, true);
		});

		it("plays another movie from the start", async () => {
			await openItem(lanternKeeper());
			await setMpv({ state: playing(MOVIE_URL, 900, 3600) });
			await openTvRow();
			fireEvent.click(tvButton("Info"));
			fireEvent.click(screen.getByRole("button", { name: "Play another movie" }));
			await flush();
			expect(fakeMpv.actions.load.mock.calls.slice(1)).toEqual([
				[harborLights().url, undefined],
			]);
			expect(getMountedPlayer()?.getState().item?.ref).toBe(harborLights().id);
		});

		it("shows its own for a show, and plays another episode", async () => {
			env.channels = [seriesCard];
			await openItem(ep1, { episodes: [ep1, ep2] });
			await setMpv({ state: playing(ep1.url, 300, 1300) });
			await openTvRow();
			fireEvent.click(tvButton("Episodes and info"));
			expect(dialog(`Info on ${ep1.name}`)).toBeInTheDocument();
			expect(dialog("Episodes of Show")).not.toBeInTheDocument();
			expect(screen.getByText("Show Show, card series-show")).toBeInTheDocument();
			fireEvent.click(screen.getByRole("button", { name: `Play ${ep2.id}` }));
			await flush();
			expect(dialog(`Info on ${ep1.name}`)).not.toBeInTheDocument();
			expect(fakeMpv.actions.load.mock.calls.slice(1)).toEqual([[ep2.url, undefined]]);
			expect(getMountedPlayer()?.getState().item?.ref).toBe(ep2.id);
		});

		it("plays the same episode from another source in place", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			await setMpv({ state: playing(ep1.url, 300, 1300) });
			await openTvRow();
			fireEvent.click(tvButton("Episodes and info"));
			fireEvent.click(screen.getByRole("button", { name: "Play the second source" }));
			await flush();
			expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(MIRROR_URL, 300, true);
		});

		it("plays another provider's copy of the same episode in place", async () => {
			await openItem(ep1, { episodes: [ep1, ep1Mirror, ep2] });
			await setMpv({ state: playing(ep1.url, 300, 1300) });
			await openTvRow();
			fireEvent.click(tvButton("Episodes and info"));
			fireEvent.click(screen.getByRole("button", { name: `Play ${ep1Mirror.id}` }));
			await flush();
			expect(fakeMpv.actions.load).toHaveBeenLastCalledWith(ep1Mirror.url, 300, true);
		});

		it("shows its own for a live channel, and closes", async () => {
			await openItem(makeNewsChannel());
			await press("Info");
			expect(dialog("Info on News 24")).toBeInTheDocument();
			expect(dialog("About News 24")).not.toBeInTheDocument();
			fireEvent.click(screen.getByRole("button", { name: "Close details" }));
			expect(dialog("Info on News 24")).not.toBeInTheDocument();
		});
	});
});

describe("off a TV, the player", () => {
	it("leaves its subtitles where they are, with the controls and the picker up", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		pickEnglishSubtitles();
		await flush();
		expect(subtitleBox("Mind the lantern").style.left).toBe("50%");
		expect(subtitleBox("Mind the lantern").style.top).toBe("88%");
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		expect(subtitleBox("Mind the lantern").style.top).toBe("88%");
	});

	it("leaves Back on the skip prompt to the player, which stops", async () => {
		await openWithIntro();
		await playThrough([61]);
		act(() => screen.getByRole("button", { name: "Skip intro" }).focus());
		await press("Escape");
		expect(fakeMpv.actions.stop).toHaveBeenCalledTimes(1);
	});

	it("holds the skip prompt behind the shortcut list", async () => {
		await openWithIntro();
		await playThrough([61]);
		const skip = screen.getByRole("button", { name: "Skip intro" });
		expect(skip.closest(".invisible")).toBeNull();
		await press("?");
		expect(skip.closest(".invisible")).not.toBeNull();
	});

	it("offers a movie's details with no episodes", async () => {
		await openItem(lanternKeeper());
		await press("i");
		expect(
			screen.getByRole("dialog", { name: "About The Lantern Keeper" })
		).toBeInTheDocument();
		expect(screen.queryByRole("dialog", { name: /^Episodes of/ })).not.toBeInTheDocument();
	});

	it("has no bar for a remote", async () => {
		await openItem(lanternKeeper());
		expect(tvBar()).not.toBeInTheDocument();
		expect(screen.queryByRole("toolbar", { name: "Player" })).not.toBeInTheDocument();
	});
});

describe("remote control", () => {
	it("is the player other devices' commands go to while it's open", async () => {
		const view = await openItem(makeNewsChannel());
		expect(getMountedPlayer()?.getState().item?.ref).toBe("ch1");
		view.unmount();
		expect(getMountedPlayer()).toBeNull();
	});

	it("tells other devices it can seek once the length is known", async () => {
		await openItem(lanternKeeper());
		expect(getMountedPlayer()?.capabilities.seek).toBe(false);
		await setMpv({ state: playing(MOVIE_URL, 700, 3600) });
		expect(getMountedPlayer()?.capabilities.seek).toBe(true);
	});

	it("stops as the Stop button does when another device stops it", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 700, 3600), firstFrameReady: true });
		expect(document.body.style.backgroundColor).toBe("transparent");
		await act(() => getMountedPlayer()!.stop());
		await flush();
		expect(fakeMpv.actions.stop).toHaveBeenCalledTimes(1);
		expect(screen.getByText("Channel list")).toBeInTheDocument();
		// The page let go of the background, so it isn't left see-through.
		expect(document.body.style.backgroundColor).toBe("");
		expect(tauri.savePlaybackPosition.mock.calls).toEqual([[MOVIE_KEY, 700, 3600]]);
		expect(tauri.recordPlayEnd).toHaveBeenCalledWith("mv1", expect.any(Number));
	});

	it("shows the subtitle track another device picks instead of the ones picked here", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		expect(screen.getByText("Mind the lantern")).toBeInTheDocument();

		await act(() => getMountedPlayer()!.selectSubtitle("2"));
		expect(fakeMpv.actions.selectSubtitle).toHaveBeenCalledExactlyOnceWith(2);
		// mpv draws the track, and a subtitle still downloading gives way.
		expect(screen.queryByText("Mind the lantern")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Subtitles" })).not.toHaveClass("text-blue-400");
		expect(picker.pick?.latest()).toBe(false);
		// The page keeps none of them, and picks none for the next episode.
		await goToPage("/");
		expect(readSubtitleSession()).toMatchObject({
			fileId: null,
			entry: null,
			cues: [],
			preference: null,
		});
	});

	it("shows the track another device picks as the one in use, and picks another here", async () => {
		await openItem(lanternKeeper());
		const tracks = [
			mpvTrack({ id: 1, title: "English", lang: "eng" }),
			mpvTrack({ id: 2, title: "Commentary" }),
			// A file the app added, which isn't one of the video's own.
			mpvTrack({ id: 3, title: "chosen.srt", external: true, selected: true }),
		];
		await setMpv({ state: { ...playing(MOVIE_URL, 2, 3600), tracks } });
		expect(screen.getByRole("button", { name: "Subtitles" })).not.toHaveClass("text-blue-400");

		await act(() => getMountedPlayer()!.selectSubtitle("2"));
		await setMpv({
			state: { tracks: tracks.map((t) => ({ ...t, selected: t.id === 2 })) },
		});
		const button = screen.getByRole("button", { name: "Subtitles" });
		expect(button).toHaveClass("text-blue-400");
		// The picker lists the video's tracks, without details to search by.
		fireEvent.click(button);
		const shown = screen.getByRole("dialog", { name: "Subtitle picker" });
		expect(shown).toHaveTextContent("Looking up nothing");
		expect(shown).toHaveTextContent("Shown here");
		expect(within(shown).getByRole("button", { name: "Track Commentary" })).toHaveAttribute(
			"aria-pressed",
			"true"
		);
		expect(within(shown).getByRole("button", { name: "Track English" })).toHaveAttribute(
			"aria-pressed",
			"false"
		);
		expect(within(shown).queryByRole("button", { name: /Downloaded/ })).toBeNull();
		fakeMpv.actions.selectSubtitle.mockClear();
		fireEvent.click(within(shown).getByRole("button", { name: "Track English" }));
		fireEvent.click(within(shown).getByRole("button", { name: "No track" }));
		await flush();
		expect(fakeMpv.actions.selectSubtitle.mock.calls).toEqual([[1], [null]]);
	});

	it("has no subtitles button for a video with no tracks of its own or details", async () => {
		await openItem(lanternKeeper());
		await setMpv({
			state: {
				...playing(MOVIE_URL, 2, 3600),
				tracks: [mpvTrack({ id: 3, external: true, selected: true })],
			},
		});
		expect(screen.queryByRole("button", { name: "Subtitles" })).toBeNull();
		await press("s");
		expect(screen.queryByRole("dialog", { name: "Subtitle picker" })).toBeNull();
	});

	it("shows the subtitles another device sends, with their delay, in place of its own", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		// Past the cue's end, and inside it with the delay.
		await setMpv({ state: paused(MOVIE_URL, 5, 3600) });
		act(() =>
			getMountedPlayer()!.setExternalSubtitle!({
				cues: [{ start: 1, end: 4, text: "Hold the light" }],
				delay: 1.5,
				name: "Heat",
				language: "en",
			})
		);
		expect(screen.getByText("Hold the light")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Subtitles" })).toHaveClass("text-blue-400");
		// mpv's own track goes, and so does a subtitle still downloading here.
		expect(fakeMpv.actions.selectSubtitle).toHaveBeenCalledExactlyOnceWith(null);
		expect(picker.pick?.latest()).toBe(false);

		act(() => getMountedPlayer()!.setExternalSubtitle!(null));
		expect(screen.queryByText("Hold the light")).toBeNull();
		expect(screen.getByRole("button", { name: "Subtitles" })).not.toHaveClass("text-blue-400");
		expect(fakeMpv.actions.selectSubtitle).toHaveBeenCalledTimes(1);
	});
});

describe("AirPlay", () => {
	const tvState = (patch: Partial<PlaybackState> = {}) =>
		playbackState({
			item: { title: "The Lantern Keeper", contentType: "movie", ref: "mv1" },
			volume: 100,
			subtitles: [{ id: "0", label: "English" }],
			audio: [
				{ id: "0", label: "Main" },
				{ id: "1", label: "Commentary" },
			],
			audioId: "0",
			...patch,
		});

	const tv = () => ({
		...fakeDestination(
			"airplay",
			"Living Room TV",
			tvState(),
			playbackCapabilities({ volume: "none", subtitles: "select", audioTracks: true })
		),
		notPicked: false,
		converted: vi.fn(() => false),
		release: vi.fn(async () => false),
		dispose: vi.fn(),
	});

	const airplayButton = () => screen.queryByRole("button", { name: "AirPlay" });

	it("is only on for iOS and macOS, and knows which", async () => {
		const last = (list: boolean[]) => list[list.length - 1];
		await openItem(lanternKeeper());
		expect(last(fakeAirPlay.enabled)).toBe(true);
		expect(last(fakeAirPlay.macs)).toBe(true);
		setUpTouchScreen();
		await goTo({ url: MOVIE_URL, channel: lanternKeeper() });
		expect(last(fakeAirPlay.enabled)).toBe(true);
		expect(last(fakeAirPlay.macs)).toBe(false);
		env.os = "linux";
		fakeAirPlay.enabled = [];
		await goTo({ url: MOVIE_URL, channel: lanternKeeper() });
		expect(fakeAirPlay.enabled.every((on) => !on)).toBe(true);
	});

	it("asks the panel ahead once a receiver is in reach", async () => {
		await openItem(lanternKeeper());
		expect(tauri.warmStreamFormats).not.toHaveBeenCalled();
		act(() => fakeAirPlay.set({ available: true }));
		await flush();
		expect(tauri.warmStreamFormats).toHaveBeenCalledWith(
			expect.objectContaining({ id: "mv1" })
		);
	});

	it("doesn't mind a panel that can't be asked ahead", async () => {
		tauri.warmStreamFormats.mockRejectedValueOnce(new Error("offline"));
		fakeAirPlay.set({ available: true });
		await openItem(lanternKeeper());
		await flush();
		expect(tauri.warmStreamFormats).toHaveBeenCalled();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("shows its button only while a receiver is in reach", async () => {
		await openItem(lanternKeeper());
		expect(airplayButton()).toBeNull();
		act(() => fakeAirPlay.set({ available: true }));
		expect(airplayButton()).not.toBeNull();
	});

	it("sends a resumed movie from its resume point before mpv gets there", async () => {
		fakeAirPlay.set({ available: true });
		remember(saved(MOVIE_KEY, 1800, 3600));
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Resume from 30:00" }));
		await flush();
		// mpv still reports the start of the file before its seek lands.
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		fireEvent.click(airplayButton()!);
		await flush();
		const send = vi.mocked(fakeAirPlay.get().send);
		expect(send.mock.calls[0][1].startAt).toBe(1800);
		// Once mpv is there, it's where mpv is.
		await setMpv({ state: playing(MOVIE_URL, 1805, 3600) });
		fireEvent.click(airplayButton()!);
		await flush();
		expect(send.mock.calls[1][1].startAt).toBe(1805);
	});

	it("sends a movie that hasn't got going from the start", async () => {
		fakeAirPlay.set({ available: true });
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 0, 5400) });
		fireEvent.click(airplayButton()!);
		await flush();
		expect(vi.mocked(fakeAirPlay.get().send).mock.calls[0][1].startAt).toBeUndefined();
	});

	it("sends the movie from where it last was while mpv reconnects", async () => {
		fakeAirPlay.set({ available: true });
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 900, 5400) });
		// A fresh load in flight reads 0 for a moment.
		fakeMpv.actions.getLastKnownPosition.mockReturnValue(900);
		await setMpv({ state: playing(MOVIE_URL, 0, 0) });
		fireEvent.click(airplayButton()!);
		await flush();
		expect(vi.mocked(fakeAirPlay.get().send).mock.calls[0][1].startAt).toBe(900);
	});

	it("sends the movie from where it is, after stopping it here", async () => {
		fakeAirPlay.set({ available: true });
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 600, 5400) });
		fireEvent.click(airplayButton()!);
		await flush();
		const send = vi.mocked(fakeAirPlay.get().send);
		expect(send).toHaveBeenCalledWith(
			expect.objectContaining({ id: "mv1" }),
			expect.objectContaining({ startAt: 600 })
		);
		expect(send.mock.calls[0][1].anchor).toBeDefined();
		expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
		await act(() => send.mock.calls[0][1].stopLocal());
		expect(fakeMpv.actions.stop).toHaveBeenCalled();
		expect(tauri.savePlaybackPosition).toHaveBeenCalled();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("asks before this device converts the stream", async () => {
		fakeAirPlay.set({ available: true });
		await openItem(lanternKeeper());
		const send = vi.mocked(fakeAirPlay.get().send);
		let answered: boolean | null = null;
		send.mockImplementationOnce(async (_, opts) => {
			answered = await opts.confirm();
			return null;
		});
		fireEvent.click(airplayButton()!);
		await flush();
		const dialog = screen.getByRole("dialog", { name: "Convert on this device?" });
		expect(dialog.textContent).toContain("Closing the lid ends it.");
		fireEvent.click(within(dialog).getByRole("button", { name: "Send to TV" }));
		await flush();
		expect(answered).toBe(true);
	});

	it("says an iPhone converts on iOS", async () => {
		setUpTouchScreen();
		fakeAirPlay.set({ available: true });
		await openItem(lanternKeeper());
		vi.mocked(fakeAirPlay.get().send).mockImplementationOnce(async (_, opts) => {
			await opts.confirm();
			return null;
		});
		fireEvent.click(airplayButton()!);
		await flush();
		const dialog = screen.getByRole("dialog", { name: "Convert on this device?" });
		expect(dialog.textContent).toContain("This iPhone converts the stream");
	});

	it("says to pick this device to play here only where the sound moved", async () => {
		await openItem(lanternKeeper());
		act(() => fakeAirPlay.set({ destination: tv(), state: tvState() }));
		expect(screen.queryByText(/Choose this iPhone/)).toBeNull();
		setUpTouchScreen();
		await goTo({ url: MOVIE_URL, channel: lanternKeeper() });
		expect(screen.getByText(/Choose this iPhone/)).toBeInTheDocument();
	});

	it("sends live from now", async () => {
		fakeAirPlay.set({ available: true });
		await openItem(makeNewsChannel());
		await setMpv({ state: playing(NEWS_URL, 30, 0) });
		fireEvent.click(airplayButton()!);
		await flush();
		expect(vi.mocked(fakeAirPlay.get().send).mock.calls[0][1].startAt).toBeUndefined();
	});

	it("says why it can't send, and nothing when the picker is closed", async () => {
		fakeAirPlay.set({ available: true });
		await openItem(lanternKeeper());
		const send = vi.mocked(fakeAirPlay.get().send);
		send.mockResolvedValueOnce(null);
		fireEvent.click(airplayButton()!);
		await flush();
		expect(screen.queryByRole("alert")).toBeNull();
		send.mockResolvedValueOnce("AirPlay can't play MKV files.");
		fireEvent.click(airplayButton()!);
		await flush();
		expect(screen.getByRole("alert").textContent).toBe("AirPlay can't play MKV files.");
	});

	it("covers the player with its own controls while the TV plays", async () => {
		await openItem(lanternKeeper());
		const destination = tv();
		act(() => fakeAirPlay.set({ available: true, destination, state: tvState() }));
		const panel = screen.getByRole("region", { name: "AirPlay" });
		expect(panel).toHaveTextContent("Playing on Living Room TV");
		expect(airplayButton()).toBeNull();
		expect(screen.queryByRole("button", { name: "Download" })).toBeNull();

		fireEvent.click(within(panel).getByRole("button", { name: "Pause" }));
		expect(destination.pause).toHaveBeenCalled();
		act(() => fakeAirPlay.set({ state: tvState({ status: "paused" }) }));
		fireEvent.click(within(panel).getByRole("button", { name: "Play" }));
		expect(destination.play).toHaveBeenCalled();
		fireEvent.keyDown(within(panel).getByRole("slider", { name: "Seek" }), { key: "End" });
		expect(destination.seek).toHaveBeenCalledWith(5400);
		fireEvent.click(within(panel).getByRole("button", { name: "Audio" }));
		fireEvent.click(screen.getByRole("menuitemradio", { name: "Commentary" }));
		expect(destination.selectAudio).toHaveBeenCalledWith("1");
		// The TV's own tracks are picked in the subtitle picker. Nothing is
		// searched for, since AirPlay can't show a downloaded file.
		fireEvent.click(within(panel).getByRole("button", { name: "Subtitles" }));
		const picker = screen.getByRole("dialog", { name: "Subtitle picker" });
		expect(picker).toHaveTextContent("Looking up nothing");
		expect(picker).toHaveTextContent("Shown elsewhere");
		fireEvent.click(within(picker).getByRole("button", { name: "Track English" }));
		expect(destination.selectSubtitle).toHaveBeenCalledWith("0");
	});

	it("doesn't count subtitles picked here, which the TV can't show", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		act(() => fakeAirPlay.set({ available: true, destination: tv(), state: tvState() }));
		const panel = screen.getByRole("region", { name: "AirPlay" });
		const button = within(panel).getByRole("button", { name: "Subtitles" });
		expect(button).not.toHaveClass("text-blue-400");
		// A delay has nowhere to go either, and the key opens the TV's tracks.
		await press("s");
		fireEvent.click(screen.getByRole("button", { name: "Delay subtitles" }));
		await flush();
		expect(screen.getByRole("button", { name: "Track English" })).toBeInTheDocument();
	});

	it("plays here again from where the TV was", async () => {
		await openItem(lanternKeeper());
		fakeMpv.actions.load.mockClear();
		act(() =>
			fakeAirPlay.set({
				destination: tv(),
				state: tvState({ position: 606, status: "paused" }),
			})
		);
		const returnHere = vi.mocked(fakeAirPlay.get().returnHere);
		let letGo: () => void = () => {};
		// As the hook does, AirPlay ends once it has let go.
		returnHere.mockReturnValueOnce(
			new Promise<void>(
				(r) =>
					(letGo = () => {
						fakeAirPlay.set({ destination: null, state: null });
						r();
					})
			)
		);
		fireEvent.click(screen.getByRole("button", { name: "Play here from 10:06" }));
		await flush();
		// It waits for AirPlay to let go of the stream and the sound.
		expect(returnHere).toHaveBeenCalledWith(expect.any(Object));
		expect(fakeMpv.actions.load).not.toHaveBeenCalled();
		await act(async () => letGo());
		await flush();
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(MOVIE_URL, 606);
	});

	it("plays here again from where it was when no TV took the video", async () => {
		fakeAirPlay.set({ available: true });
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 600, 5400) });
		fireEvent.click(airplayButton()!);
		await flush();
		const send = vi.mocked(fakeAirPlay.get().send);
		await act(() => send.mock.calls[0][1].stopLocal());
		act(() => fakeAirPlay.set({ destination: tv(), state: tvState({ status: "opening" }) }));
		await flush();
		fakeMpv.actions.load.mockClear();
		const dismiss = vi.spyOn(nowPlaying, "dismiss");
		// The store ended AirPlay, as it does when no TV took the video.
		act(() => fakeAirPlay.set({ destination: null, state: null, notPicked: true }));
		await flush();
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(MOVIE_URL, 600);
		// It plays here, so the bar has nothing to say.
		expect(dismiss).toHaveBeenCalled();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("says so when it can't play here again after no TV took the video", async () => {
		await openItem(lanternKeeper());
		fakeMpv.actions.load.mockRejectedValueOnce(new Error("no"));
		act(() => fakeAirPlay.set({ destination: tv(), state: tvState() }));
		// The store ended AirPlay, as it does when no TV took the video.
		act(() => fakeAirPlay.set({ destination: null, state: null, notPicked: true }));
		await flush();
		expect(screen.getByRole("alert").textContent).toBe("Couldn't play it on this device.");
	});

	it("keeps its notice below the notch and on the screen", async () => {
		setUpTouchScreen();
		await openItem(lanternKeeper());
		fakeMpv.actions.load.mockRejectedValueOnce(new Error("no"));
		act(() => fakeAirPlay.set({ destination: tv(), state: tvState() }));
		fireEvent.click(screen.getByRole("button", { name: "Play here from 10:00" }));
		await flush();
		const notice = screen.getByRole("alert");
		expect(notice.classList).toContain("top-[calc(1rem+env(safe-area-inset-top))]");
		expect(notice.classList).not.toContain("top-4");
		expect(notice.classList).toContain("max-w-[calc(100%-2rem)]");
	});

	it("says so when it can't play here again", async () => {
		await openItem(lanternKeeper());
		fakeMpv.actions.load.mockRejectedValueOnce(new Error("no"));
		act(() => fakeAirPlay.set({ destination: tv(), state: tvState() }));
		fireEvent.click(screen.getByRole("button", { name: "Play here from 10:00" }));
		await flush();
		expect(screen.getByRole("alert").textContent).toBe("Couldn't play it on this device.");
	});

	it("plays live here again from now", async () => {
		await openItem(makeNewsChannel());
		fakeMpv.actions.load.mockClear();
		const destination = { ...tv(), capabilities: { ...tv().capabilities, resumeAt: false } };
		act(() => fakeAirPlay.set({ destination, state: tvState({ duration: 0 }) }));
		fireEvent.click(screen.getByRole("button", { name: "Play here" }));
		await flush();
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(NEWS_URL, undefined);
	});

	it("stops AirPlay and leaves the player", async () => {
		await openItem(lanternKeeper());
		act(() => fakeAirPlay.set({ destination: tv(), state: tvState() }));
		const panel = screen.getByRole("region", { name: "AirPlay" });
		const stop = vi.mocked(fakeAirPlay.get().stop);
		let stopped: () => void = () => {};
		stop.mockReturnValueOnce(new Promise((r) => (stopped = r)));
		fireEvent.click(within(panel).getByRole("button", { name: "Stop" }));
		await flush();
		// It leaves once AirPlay has stopped.
		expect(screen.queryByText("Channel list")).toBeNull();
		await act(async () => stopped());
		await flush();
		expect(screen.getByText("Channel list")).toBeTruthy();
	});

	it("drives the TV with the keyboard, and starts nothing here", async () => {
		await openItem(lanternKeeper(), { episodes: [] });
		fakeMpv.actions.load.mockClear();
		const destination = tv();
		// A reading from just now.
		destination.getState.mockReturnValue(tvState({ positionAt: performance.now() }));
		act(() => fakeAirPlay.set({ destination, state: tvState() }));
		await press(" ");
		expect(destination.pause).toHaveBeenCalledTimes(1);
		expect(destination.play).not.toHaveBeenCalled();
		expect(destination.seek).not.toHaveBeenCalled();
		expect(fakeMpv.actions.pause).not.toHaveBeenCalled();
		await press("ArrowRight");
		expect(destination.seek).toHaveBeenCalledWith(expect.closeTo(610, 0));
		expect(destination.play).not.toHaveBeenCalled();
		expect(destination.pause).toHaveBeenCalledTimes(1);
		await press("5");
		expect(destination.seek).toHaveBeenLastCalledWith(2700);
		// Volume, info and the rest do nothing.
		await press("ArrowUp");
		await press("i");
		expect(screen.queryByRole("dialog", { name: "About The Lantern Keeper" })).toBeNull();
		expect(fakeMpv.actions.setVolume).not.toHaveBeenCalled();
		expect(fakeMpv.actions.load).not.toHaveBeenCalled();
		expect(fakeMpv.actions.play).not.toHaveBeenCalled();
	});

	it("says when a seek on the TV fails, from the keys or the panel", async () => {
		await openItem(lanternKeeper(), { episodes: [] });
		const destination = tv();
		destination.seek.mockRejectedValueOnce("refused");
		act(() => fakeAirPlay.set({ destination, state: tvState() }));
		await press("ArrowRight");
		await flush();
		expect(screen.getByText(/^The provider refused the stream/)).toBeTruthy();

		destination.seek.mockRejectedValueOnce(new Error("gone"));
		const panel = screen.getByRole("region", { name: "AirPlay" });
		fireEvent.keyDown(within(panel).getByRole("slider", { name: "Seek" }), { key: "End" });
		await flush();
		expect(screen.getByText("Couldn't move the stream on the TV.")).toBeTruthy();
	});

	it("says nothing when a control other than a seek fails, which the TV shows", async () => {
		await openItem(lanternKeeper());
		const destination = tv();
		destination.pause.mockRejectedValueOnce(new Error("gone"));
		act(() => fakeAirPlay.set({ destination, state: tvState() }));
		const panel = screen.getByRole("region", { name: "AirPlay" });
		fireEvent.click(within(panel).getByRole("button", { name: "Pause" }));
		await flush();
		expect(destination.pause).toHaveBeenCalled();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("says nothing when picking a subtitle track fails, which the TV shows", async () => {
		await openItem(lanternKeeper());
		const destination = tv();
		destination.selectSubtitle.mockRejectedValueOnce(new Error("gone"));
		act(() => fakeAirPlay.set({ destination, state: tvState() }));
		await press("s");
		fireEvent.click(screen.getByRole("button", { name: "Track English" }));
		await flush();
		expect(destination.selectSubtitle).toHaveBeenCalledWith("0");
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("keeps Back over the TV's view on a phone, and leaves the title to the view", async () => {
		setUpTouchScreen("mobile");
		await openItem(lanternKeeper());
		act(() => fakeAirPlay.set({ destination: tv(), state: tvState() }));
		const back = screen.getByRole("button", { name: "Back" });
		const bar = back.parentElement!;
		expect(bar).toHaveClass("z-40");
		expect(bar).not.toHaveTextContent("The Lantern Keeper");
		fireEvent.click(back);
		await flush();
		expect(screen.getByText("Channel list")).toBeTruthy();
	});

	it("gives the view the player's touch layout and skip lengths", async () => {
		writeSkipInterval("back", 5);
		await openItem(lanternKeeper());
		act(() => fakeAirPlay.set({ destination: tv(), state: tvState() }));
		const panel = screen.getByRole("region", { name: "AirPlay" });
		expect(within(panel).getByRole("button", { name: "Skip back 5 seconds" })).toBeTruthy();
		cleanup();
		setUpTouchScreen();
		await openItem(lanternKeeper());
		act(() => fakeAirPlay.set({ destination: tv(), state: tvState() }));
		// On touch, Play and Pause sit in the middle, with the skips beside them.
		const touch = screen.getByRole("region", { name: "AirPlay" });
		expect(
			within(touch).getByRole("button", { name: "Pause" }).closest(".pointer-events-none")
		).toBeTruthy();
	});

	it("plays a paused TV from the keyboard", async () => {
		await openItem(lanternKeeper());
		const destination = {
			...tv(),
			getState: vi.fn<() => PlaybackState>().mockReturnValue(tvState({ status: "paused" })),
		};
		act(() => fakeAirPlay.set({ destination, state: tvState({ status: "paused" }) }));
		await press(" ");
		expect(destination.play).toHaveBeenCalled();
		expect(destination.pause).not.toHaveBeenCalled();
		expect(destination.seek).not.toHaveBeenCalled();
	});

	it("still goes full screen from the keyboard", async () => {
		await openItem(lanternKeeper());
		act(() => fakeAirPlay.set({ destination: tv(), state: tvState() }));
		await press("f");
		expect(fullscreenSpy).toHaveBeenCalledWith(true);
	});

	it("says so in the player when AirPlay fails after this device stopped", async () => {
		fakeAirPlay.set({ available: true });
		await openItem(lanternKeeper());
		vi.useFakeTimers();
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.mocked(fakeAirPlay.get().send).mockResolvedValueOnce(
			"Couldn't start AirPlay. Nothing is playing."
		);
		fireEvent.click(airplayButton()!);
		await act(async () => {
			for (let i = 0; i < 30; i++) await Promise.resolve();
		});
		const alert = screen.getByRole("alert");
		expect(alert.textContent).toBe("Couldn't start AirPlay. Nothing is playing.");
		act(() => vi.advanceTimersByTime(5999));
		expect(screen.queryByRole("alert")).not.toBeNull();
		act(() => vi.advanceTimersByTime(1));
		expect(screen.queryByRole("alert")).toBeNull();

		// A second note gets its own six seconds, whatever the first one's
		// timer had left.
		vi.mocked(fakeAirPlay.get().send).mockResolvedValueOnce("nope Nothing is playing.");
		fireEvent.click(airplayButton()!);
		await act(async () => {
			for (let i = 0; i < 30; i++) await Promise.resolve();
		});
		act(() => vi.advanceTimersByTime(3000));
		fakeMpv.actions.load.mockRejectedValueOnce(new Error("no"));
		act(() => fakeAirPlay.set({ destination: tv(), state: tvState() }));
		fireEvent.click(screen.getByRole("button", { name: "Play here from 10:00" }));
		await act(async () => {
			for (let i = 0; i < 30; i++) await Promise.resolve();
		});
		expect(screen.getByRole("alert").textContent).toBe("Couldn't play it on this device.");
		act(() => vi.advanceTimersByTime(3500));
		expect(screen.getByRole("alert").textContent).toBe("Couldn't play it on this device.");
	});
});

describe("Google Cast", () => {
	/** What a cast gets for "Pick English". */
	const english = {
		cues: [{ start: 1, end: 4, text: "Mind the lantern" }],
		delay: 0,
		name: "Lantern.Keeper.2024",
		language: "en",
	};

	const castState = (patch: Partial<PlaybackState> = {}) =>
		playbackState({
			item: { title: "The Lantern Keeper", contentType: "movie", ref: "mv1" },
			...patch,
		});

	const receiver = (id: string, name: string, available = true) => ({
		id,
		name,
		model: "Chromecast",
		status: null,
		available,
	});

	const tv = () => ({
		...fakeDestination("cast", "Hotel TV", castState()),
		receive: vi.fn(),
		closedReason: vi.fn(() => null),
		setExternalSubtitle: vi.fn(),
	});

	const castButton = () => screen.queryByRole("button", { name: "Cast" });

	it("is only on for macOS and Linux", async () => {
		await openItem(lanternKeeper());
		expect(fakeCast.enabled[fakeCast.enabled.length - 1]).toBe(true);
		env.os = "linux";
		fakeCast.enabled = [];
		await goTo({ url: MOVIE_URL, channel: lanternKeeper() });
		expect(fakeCast.enabled[fakeCast.enabled.length - 1]).toBe(true);
		env.os = "macos";
		setUpTouchScreen();
		fakeCast.enabled = [];
		await goTo({ url: MOVIE_URL, channel: lanternKeeper() });
		expect(fakeCast.enabled.every((on) => !on)).toBe(true);
	});

	it("shows its button once a receiver is found", async () => {
		await openItem(lanternKeeper());
		expect(castButton()).toBeNull();
		act(() => fakeCast.set({ receivers: [receiver("cast:tv", "Hotel TV")] }));
		expect(castButton()).not.toBeNull();
	});

	it("shows the AirPlay and Cast buttons together once both have found a receiver", async () => {
		await openItem(lanternKeeper());
		const airplayButton = () => screen.queryByRole("button", { name: "AirPlay" });
		act(() => fakeAirPlay.set({ available: true }));
		expect(airplayButton()).not.toBeNull();
		// Only AirPlay until Cast finds a receiver.
		expect(castButton()).toBeNull();
		act(() => fakeCast.set({ receivers: [receiver("cast:tv", "Hotel TV")] }));
		expect(airplayButton()).not.toBeNull();
		expect(castButton()).not.toBeNull();
		// And only Cast once the AirPlay TV is out of reach.
		act(() => fakeAirPlay.set({ available: false }));
		expect(airplayButton()).toBeNull();
		expect(castButton()).not.toBeNull();
	});

	it("shows neither button for a stream with no channel to send", async () => {
		fakeAirPlay.set({ available: true });
		fakeCast.set({ receivers: [receiver("cast:tv", "Hotel TV")] });
		renderPlayer({ url: MOVIE_URL, channelName: "A stream" });
		await flush();
		expect(screen.queryByRole("button", { name: "AirPlay" })).toBeNull();
		expect(castButton()).toBeNull();
	});

	it("lists the receivers with how this item gets there, and casts from where it is", async () => {
		fakeCast.set({
			receivers: [receiver("cast:tv", "Hotel TV"), receiver("cast:den", "Den", false)],
			statuses: new Map([["cast:tv", { via: "direct" as const }]]),
		});
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 600, 5400) });
		fireEvent.click(castButton()!);
		await flush();
		expect(fakeCast.get().check).toHaveBeenCalledWith(expect.objectContaining({ id: "mv1" }));
		const picker = screen.getByRole("dialog", { name: "Play on" });
		const group = within(picker).getByRole("region", { name: "Google Cast" });
		expect(within(group).getByText("Plays directly")).toBeTruthy();
		expect(within(group).getByText("Can't be reached")).toBeTruthy();
		fireEvent.click(within(group).getByRole("button", { name: /Hotel TV/ }));
		await flush();
		expect(fakeCast.get().release).toHaveBeenCalled();
		const send = vi.mocked(fakeCast.get().send);
		expect(send).toHaveBeenCalledWith(
			"cast:tv",
			expect.objectContaining({ id: "mv1" }),
			expect.objectContaining({ startAt: 600 })
		);
		expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
		await act(() => send.mock.calls[0][2].stopLocal());
		expect(fakeMpv.actions.stop).toHaveBeenCalled();
		expect(tauri.savePlaybackPosition).toHaveBeenCalled();
	});

	it("casts a resumed movie from its resume point before mpv gets there", async () => {
		fakeCast.set({
			receivers: [receiver("cast:tv", "Hotel TV")],
			statuses: new Map([["cast:tv", { via: "direct" as const }]]),
		});
		remember(saved(MOVIE_KEY, 1800, 3600));
		await openItem(lanternKeeper());
		fireEvent.click(screen.getByRole("button", { name: "Resume from 30:00" }));
		await flush();
		await setMpv({ state: playing(MOVIE_URL, 2, 3600) });
		fireEvent.click(castButton()!);
		await flush();
		const picker = screen.getByRole("dialog", { name: "Play on" });
		const group = within(picker).getByRole("region", { name: "Google Cast" });
		fireEvent.click(within(group).getByRole("button", { name: /Hotel TV/ }));
		await flush();
		expect(vi.mocked(fakeCast.get().send).mock.calls[0][2].startAt).toBe(1800);
	});

	it("asks before this computer converts, and casts live from now", async () => {
		fakeCast.set({
			receivers: [receiver("cast:tv", "Hotel TV")],
			statuses: new Map([["cast:tv", { via: "converted" as const, keep: "on" as const }]]),
		});
		await openItem(makeNewsChannel());
		await setMpv({ state: playing(NEWS_URL, 30, 0) });
		fireEvent.click(castButton()!);
		await flush();
		fireEvent.click(screen.getByRole("button", { name: /Hotel TV/ }));
		const send = vi.mocked(fakeCast.get().send);
		expect(send).not.toHaveBeenCalled();
		expect(screen.getByText(/needs this computer to stay on/)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Play there" }));
		await flush();
		expect(send).toHaveBeenCalledTimes(1);
		expect(send.mock.calls[0][2].startAt).toBeUndefined();
	});

	it("puts away a note about an earlier cast once one starts", async () => {
		fakeCast.set({
			receivers: [receiver("cast:tv", "Hotel TV")],
			statuses: new Map([["cast:tv", { via: "direct" as const }]]),
		});
		await openItem(lanternKeeper());
		const castTo = async () => {
			fireEvent.click(castButton()!);
			await flush();
			fireEvent.click(screen.getByRole("button", { name: /Hotel TV/ }));
			await flush();
		};
		// A note that one didn't start goes once one does.
		vi.mocked(fakeCast.get().send).mockResolvedValueOnce("Couldn't reach Hotel TV.");
		await castTo();
		expect(screen.getByRole("alert").textContent).toBe("Couldn't reach Hotel TV.");
		await castTo();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("keeps a note about AirPlay up when a cast starts", async () => {
		fakeAirPlay.set({ available: true });
		await openItem(lanternKeeper());
		vi.mocked(fakeAirPlay.get().send).mockResolvedValueOnce("AirPlay can't play MKV files.");
		fireEvent.click(screen.getByRole("button", { name: "AirPlay" }));
		await flush();
		expect(screen.getByRole("alert").textContent).toBe("AirPlay can't play MKV files.");
		act(() => {
			fakeAirPlay.set({ available: false });
			fakeCast.set({
				receivers: [receiver("cast:tv", "Hotel TV")],
				statuses: new Map([["cast:tv", { via: "direct" as const }]]),
			});
		});
		fireEvent.click(castButton()!);
		await flush();
		fireEvent.click(screen.getByRole("button", { name: /Hotel TV/ }));
		await flush();
		expect(vi.mocked(fakeCast.get().send)).toHaveBeenCalled();
		expect(screen.getByRole("alert").textContent).toBe("AirPlay can't play MKV files.");
	});

	it("keeps a note about AirPlay's seek from the keys up when a cast starts", async () => {
		await openItem(lanternKeeper());
		const airplayTv = { ...tv(), id: "airplay:tv", kind: "airplay" as const };
		airplayTv.seek.mockRejectedValueOnce("");
		act(() =>
			fakeAirPlay.set({
				destination: airplayTv as unknown as AirPlay["destination"],
				state: castState(),
			})
		);
		await press("ArrowRight");
		expect(screen.getByRole("alert").textContent).toBe("Couldn't move the stream on the TV.");
		act(() => {
			fakeAirPlay.set({ destination: null, state: null });
			fakeCast.set({
				receivers: [receiver("cast:tv", "Hotel TV")],
				statuses: new Map([["cast:tv", { via: "direct" as const }]]),
			});
		});
		fireEvent.click(castButton()!);
		await flush();
		fireEvent.click(screen.getByRole("button", { name: /Hotel TV/ }));
		await flush();
		expect(screen.getByRole("alert").textContent).toBe("Couldn't move the stream on the TV.");
	});

	it("says why a cast didn't start", async () => {
		fakeCast.set({
			receivers: [receiver("cast:tv", "Hotel TV")],
			statuses: new Map([["cast:tv", { via: "direct" as const }]]),
		});
		vi.mocked(fakeCast.get().send).mockResolvedValueOnce("Couldn't reach Hotel TV.");
		await openItem(lanternKeeper());
		fireEvent.click(castButton()!);
		await flush();
		fireEvent.click(screen.getByRole("button", { name: /Hotel TV/ }));
		await flush();
		expect(screen.getByRole("alert").textContent).toBe("Couldn't reach Hotel TV.");
	});

	it("casts the subtitles it shows, and the receiver follows each change", async () => {
		tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
		fakeCast.set({
			receivers: [receiver("cast:tv", "Hotel TV")],
			statuses: new Map([["cast:tv", { via: "direct" as const }]]),
		});
		await openItem(lanternKeeper());
		pickEnglishSubtitles();
		fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
		fireEvent.click(castButton()!);
		await flush();
		const picker = screen.getByRole("dialog", { name: "Play on" });
		fireEvent.click(within(picker).getByRole("button", { name: /Hotel TV/ }));
		await flush();
		expect(fakeCast.get().send).toHaveBeenCalledWith(
			"cast:tv",
			expect.objectContaining({ id: "mv1" }),
			expect.objectContaining({ subtitle: english })
		);
		const destination = {
			...fakeDestination(
				"cast",
				"Hotel TV",
				castState(),
				playbackCapabilities({ externalSubtitles: true })
			),
			receive: vi.fn(),
			closedReason: vi.fn(() => null),
			setExternalSubtitle: vi.fn(),
		};
		act(() =>
			fakeCast.set({
				destination: destination as unknown as CastDestination,
				state: castState(),
			})
		);
		// The cast already has it.
		expect(destination.setExternalSubtitle).not.toHaveBeenCalled();
		const panel = screen.getByRole("region", { name: "Google Cast" });
		const button = within(panel).getByRole("button", { name: "Subtitles" });
		expect(button).toHaveClass("text-blue-400");
		fireEvent.click(button);
		fireEvent.click(screen.getByRole("button", { name: "Delay subtitles" }));
		expect(destination.setExternalSubtitle).toHaveBeenLastCalledWith({
			...english,
			delay: 1.5,
		});
		fireEvent.click(screen.getByRole("button", { name: "Pick none" }));
		expect(destination.setExternalSubtitle).toHaveBeenLastCalledWith(null);
		expect(within(panel).getByRole("button", { name: "Subtitles" })).not.toHaveClass(
			"text-blue-400"
		);
	});

	it("leaves what the receiver shows alone when the page opens while it casts", async () => {
		const destination = tv();
		fakeCast.set({
			destination: destination as unknown as CastDestination,
			state: castState(),
		});
		await openItem(lanternKeeper());
		expect(screen.getByRole("region", { name: "Google Cast" })).toBeTruthy();
		expect(destination.setExternalSubtitle).not.toHaveBeenCalled();
	});

	it("has no subtitles button for a receiver that can't show them, or an item without any", async () => {
		await openItem(lanternKeeper());
		act(() =>
			fakeCast.set({
				destination: {
					...fakeDestination(
						"cast",
						"Hotel TV",
						castState(),
						playbackCapabilities({ externalSubtitles: true })
					),
					receive: vi.fn(),
					closedReason: vi.fn(() => null),
					setExternalSubtitle: vi.fn(),
				} as unknown as CastDestination,
				state: castState(),
			})
		);
		// No details, so no subtitles to look up.
		const panel = screen.getByRole("region", { name: "Google Cast" });
		expect(within(panel).queryByRole("button", { name: "Subtitles" })).toBeNull();
		act(() =>
			fakeCast.set({ destination: tv() as unknown as CastDestination, state: castState() })
		);
		expect(
			within(screen.getByRole("region", { name: "Google Cast" })).queryByRole("button", {
				name: "Subtitles",
			})
		).toBeNull();
	});

	it("covers the player with the receiver's controls while it casts", async () => {
		await openItem(lanternKeeper());
		const destination = tv();
		act(() =>
			fakeCast.set({
				destination: destination as unknown as CastDestination,
				state: castState({ status: "paused" }),
			})
		);
		const panel = screen.getByRole("region", { name: "Google Cast" });
		expect(panel).toHaveTextContent("Playing on Hotel TV");
		expect(screen.queryByRole("button", { name: "Cast" })).toBeNull();
		fireEvent.click(within(panel).getByRole("button", { name: "Play" }));
		expect(destination.play).toHaveBeenCalled();
		fireEvent.keyDown(within(panel).getByRole("slider", { name: "Seek" }), { key: "End" });
		expect(destination.seek).toHaveBeenCalledWith(5400);
		const volume = within(panel).getByRole("slider", { name: "Volume" });
		expect(volume).toHaveAttribute("aria-valuemax", "100");
		fireEvent.keyDown(volume, { key: "End" });
		expect(destination.setVolume).toHaveBeenCalledWith(100);
	});

	it("says it stopped once the receiver let go and nothing else came", async () => {
		await openItem(lanternKeeper());
		act(() =>
			fakeCast.set({
				destination: tv() as unknown as CastDestination,
				state: castState({ status: "idle" }),
			})
		);
		const panel = screen.getByRole("region", { name: "Google Cast" });
		expect(panel).toHaveTextContent("Stopped on Hotel TV");
		expect(within(panel).queryByRole("button", { name: "Play" })).toBeNull();
		expect(within(panel).getByRole("button", { name: "Play here from 10:00" })).toBeTruthy();
		// Idle with nothing loaded yet is still casting, with nothing to drive.
		act(() => fakeCast.set({ state: castState({ status: "idle", item: null }) }));
		expect(panel).toHaveTextContent("Nothing playing on Hotel TV");
		expect(within(panel).queryByRole("button", { name: "Stop" })).toBeNull();
	});

	it("plays here again from where the receiver was", async () => {
		await openItem(lanternKeeper());
		fakeMpv.actions.load.mockClear();
		act(() =>
			fakeCast.set({
				destination: tv() as unknown as CastDestination,
				state: castState({ status: "paused" }),
			})
		);
		fireEvent.click(screen.getByRole("button", { name: "Play here from 10:00" }));
		await flush();
		expect(fakeCast.get().stop).toHaveBeenCalled();
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(MOVIE_URL, 600);
	});

	it("stops the cast and leaves the player", async () => {
		await openItem(lanternKeeper());
		act(() =>
			fakeCast.set({
				destination: tv() as unknown as CastDestination,
				state: castState(),
			})
		);
		const panel = screen.getByRole("region", { name: "Google Cast" });
		fireEvent.click(within(panel).getByRole("button", { name: "Stop" }));
		await flush();
		expect(fakeCast.get().stop).toHaveBeenCalled();
		expect(screen.getByText("Channel list")).toBeTruthy();
	});

	it("puts a note away after a while, or once it's dismissed", async () => {
		fakeCast.set({
			receivers: [receiver("cast:tv", "Hotel TV")],
			statuses: new Map([["cast:tv", { via: "direct" as const }]]),
		});
		await openItem(lanternKeeper());
		const castTo = async () => {
			vi.mocked(fakeCast.get().send).mockResolvedValueOnce("Couldn't reach Hotel TV.");
			fireEvent.click(castButton()!);
			await flush();
			fireEvent.click(screen.getByRole("button", { name: /Hotel TV/ }));
			await flush();
		};
		await castTo();
		fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByRole("alert")).toBeNull();
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		await castTo();
		act(() => vi.advanceTimersByTime(5999));
		expect(screen.queryByRole("alert")).not.toBeNull();
		act(() => vi.advanceTimersByTime(1));
		expect(screen.queryByRole("alert")).toBeNull();
		vi.useRealTimers();
	});

	it("shows no button with nothing to cast to, and says a VPN may block one it found", async () => {
		await openItem(lanternKeeper());
		// A VPN that's always on, or no local network access, shows nothing.
		act(() => fakeCast.set({ vpnActive: true, localNetworkDenied: true }));
		expect(castButton()).toBeNull();
		act(() =>
			fakeCast.set({
				localNetworkDenied: false,
				receivers: [receiver("cast:tv", "Hotel TV", false)],
			})
		);
		fireEvent.click(castButton()!);
		await flush();
		expect(screen.getByRole("dialog", { name: "Play on" }).textContent).toContain(
			"A VPN is on."
		);
	});

	it("says why a control failed while the cast is still connected", async () => {
		await openItem(lanternKeeper());
		const destination = tv();
		destination.play.mockRejectedValueOnce("refused");
		destination.pause.mockRejectedValueOnce("notConnected");
		act(() =>
			fakeCast.set({
				destination: destination as unknown as CastDestination,
				state: castState({ status: "paused" }),
			})
		);
		const panel = screen.getByRole("region", { name: "Google Cast" });
		fireEvent.click(within(panel).getByRole("button", { name: "Play" }));
		await flush();
		expect(screen.getByRole("alert").textContent).toBe(
			"The provider refused the stream. The login may have expired, or another device may be using it."
		);
		fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
		act(() => fakeCast.set({ state: castState() }));
		fireEvent.click(within(panel).getByRole("button", { name: "Pause" }));
		await flush();
		expect(screen.getByRole("alert").textContent).toBe("Hotel TV didn't respond.");
		fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
		// Once the connection is going, the cast says so itself.
		destination.getState.mockReturnValue(castState({ connection: "reconnecting" }));
		destination.seek.mockRejectedValueOnce("unreachable");
		fireEvent.keyDown(within(panel).getByRole("slider", { name: "Seek" }), { key: "End" });
		await flush();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("says in its own words why the receiver stopped", async () => {
		await openItem(lanternKeeper());
		act(() =>
			fakeCast.set({
				destination: tv() as unknown as CastDestination,
				state: castState({ error: { code: "failed", message: "unreachable" } }),
			})
		);
		const panel = screen.getByRole("region", { name: "Google Cast" });
		expect(within(panel).getByRole("status")).toHaveTextContent("Couldn't reach Hotel TV.");
	});

	it("shows no panel for a receiver whose state hasn't come yet", async () => {
		await openItem(lanternKeeper());
		act(() => fakeCast.set({ destination: tv() as unknown as CastDestination, state: null }));
		expect(screen.queryByRole("region", { name: "Google Cast" })).toBeNull();
	});

	it("plays live here again from now, and says so when it can't", async () => {
		await openItem(makeNewsChannel());
		fakeMpv.actions.load.mockClear();
		act(() =>
			fakeCast.set({
				destination: tv() as unknown as CastDestination,
				state: castState({ duration: 0, status: "paused" }),
			})
		);
		fakeMpv.actions.load.mockRejectedValueOnce(new Error("no"));
		fireEvent.click(screen.getByRole("button", { name: "Play here" }));
		await flush();
		expect(fakeMpv.actions.load).toHaveBeenCalledWith(NEWS_URL, undefined);
		expect(screen.getByRole("alert").textContent).toBe("Couldn't play it on this device.");
	});

	describe("changing what plays while it casts", () => {
		const casting = (converted = false) => {
			const destination = { ...tv(), converted: vi.fn(() => converted) };
			act(() =>
				fakeCast.set({
					destination: destination as unknown as CastDestination,
					state: castState(),
				})
			);
			return destination;
		};

		it("sends the subtitles with the same item again, and none with another", async () => {
			tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());
			await openItem(lanternKeeper());
			pickEnglishSubtitles();
			casting();
			const send = vi.mocked(nowPlaying.send);
			// The same film from another of its sources.
			await goTo({ url: `${MOVIE_URL}?alt`, channel: lanternKeeper() });
			expect(send).toHaveBeenLastCalledWith(
				expect.objectContaining({ id: "cast:tv" }),
				expect.objectContaining({ id: "mv1" }),
				expect.objectContaining({ subtitle: english })
			);
			const news = makeNewsChannel();
			await goTo({ url: news.url, channel: news });
			expect(send).toHaveBeenLastCalledWith(
				expect.objectContaining({ id: "cast:tv" }),
				expect.objectContaining({ id: news.id }),
				expect.objectContaining({ subtitle: null })
			);
		});

		it("sends the next episode to the receiver, from the panel or the keys", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			fakeMpv.actions.load.mockClear();
			casting();
			const send = vi.mocked(nowPlaying.send);
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			expect(send).toHaveBeenCalledWith(
				expect.objectContaining({ id: "cast:tv" }),
				expect.objectContaining({ id: ep2.id }),
				expect.objectContaining({ startAt: undefined })
			);
			// It asks before converting, since this cast doesn't yet.
			expect(send.mock.calls[0][2].confirm).toBeDefined();
			expect(fakeMpv.actions.load).not.toHaveBeenCalled();
			// The player moves to the episode once it's going to the receiver,
			// the last, so there's no next one.
			expect(screen.getByRole("button", { name: "Next episode" })).toBeInTheDocument();
			await act(() => send.mock.calls[0][2].stopLocal());
			expect(screen.queryByRole("button", { name: "Next episode" })).toBeNull();
			expect(fakeMpv.actions.stop).not.toHaveBeenCalled();
			await press("p");
			expect(send).toHaveBeenLastCalledWith(
				expect.objectContaining({ id: "cast:tv" }),
				expect.objectContaining({ id: ep1.id }),
				expect.anything()
			);
			expect(fakeMpv.actions.load).not.toHaveBeenCalled();
		});

		it("doesn't ask again while this computer already converts", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			casting(true);
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			expect(vi.mocked(nowPlaying.send).mock.calls[0][2].confirm).toBeUndefined();
		});

		it("asks before this computer starts converting, and a no keeps what plays", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			casting();
			const send = vi.mocked(nowPlaying.send);
			const answers: boolean[] = [];
			send.mockImplementation(async (_, __, opts) => {
				answers.push(await opts.confirm!("on"));
				return { ok: true };
			});
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			const dialog = screen.getByRole("dialog", { name: "Play on Hotel TV?" });
			expect(dialog.textContent).toContain("needs this computer to stay on");
			fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
			await flush();
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
			await flush();
			expect(answers).toEqual([false, true]);
			expect(screen.queryByRole("dialog")).toBeNull();
		});

		it("answers no to a question a newer one replaces, or that the page leaves open", async () => {
			await openItem(ep2, { episodes: [ep1, ep2, ep3] });
			casting();
			const answers: boolean[] = [];
			vi.mocked(nowPlaying.send).mockImplementation(async (_, __, opts) => {
				answers.push(await opts.confirm!("on"));
				return { ok: true };
			});
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			fireEvent.click(screen.getByRole("button", { name: "Previous episode" }));
			await flush();
			// The first question was answered no once the second came.
			expect(answers).toEqual([false]);
			expect(screen.getAllByRole("dialog", { name: "Play on Hotel TV?" })).toHaveLength(1);
			cleanup();
			await flush();
			expect(answers).toEqual([false, false]);
		});

		it("says why the new item can't go to the receiver", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			casting();
			vi.mocked(nowPlaying.send).mockResolvedValueOnce({
				ok: false,
				why: "blocked",
				decision: { ok: false, reason: "container" },
				released: false,
			});
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			expect(screen.getByRole("alert").textContent).toBe("Can't play this format");
		});

		it("resumes a movie where it was left, on the receiver", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			casting();
			vi.mocked(tauri.getPlaybackPosition).mockResolvedValue({
				positionSeconds: 1200,
				durationSeconds: 5400,
			} as Awaited<ReturnType<typeof Bridge.getPlaybackPosition>>);
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			fireEvent.click(screen.getByRole("button", { name: /Resume/ }));
			await flush();
			expect(vi.mocked(nowPlaying.send).mock.calls[0][2].startAt).toBe(1200);
		});

		it("records the item's play, from what it's going to", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			casting();
			vi.mocked(tauri.recordPlayEnd).mockClear();
			vi.mocked(tauri.recordPlayStart).mockClear();
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			const send = vi.mocked(nowPlaying.send);
			expect(tauri.recordPlayEnd).not.toHaveBeenCalled();
			await act(() => send.mock.calls[0][2].stopLocal());
			expect(tauri.recordPlayEnd).toHaveBeenCalledWith(ep1.id, expect.any(Number));
			expect(tauri.recordPlayStart).toHaveBeenCalledWith(
				ep2.id,
				ep2.name,
				null,
				ep2.contentType
			);
		});

		it("sends what another device asks for to the receiver", async () => {
			await openItem(lanternKeeper());
			casting();
			const send = vi.mocked(nowPlaying.send);
			let loaded: Promise<void> = Promise.resolve();
			act(() => {
				loaded = destination().load({ kind: "local", channel: harborLights() });
			});
			await flush();
			expect(send).toHaveBeenCalledWith(
				expect.objectContaining({ id: "cast:tv" }),
				expect.objectContaining({ id: harborLights().id }),
				expect.anything()
			);
			// With nothing to do once it's under way, it moves the player on.
			await act(() => send.mock.calls[0][2].stopLocal());
			await act(() => loaded);
			expect(getMountedPlayer()?.getState().item?.ref).toBe(harborLights().id);
		});

		it("names the new item here once the cast has gone", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			casting();
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			await act(() => vi.mocked(nowPlaying.send).mock.calls[0][2].stopLocal());
			act(() => fakeCast.set({ destination: null, state: null }));
			expect(screen.getByText(ep2.name)).toBeInTheDocument();
		});

		it("puts away a note about the cast once the next item goes to the receiver", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			const tvNow = casting();
			// A seek from the keys that failed, while the TV played.
			tvNow.seek.mockRejectedValueOnce("refused");
			await press("ArrowRight");
			expect(screen.getByRole("alert").textContent).toMatch(/^The provider refused/);
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			expect(screen.queryByRole("alert")).toBeNull();
		});

		it("takes the episode keys to the receiver, and the rest as the TV's controls", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			fakeMpv.actions.load.mockClear();
			const tvNow = casting();
			await press("n");
			expect(vi.mocked(nowPlaying.send)).toHaveBeenCalledWith(
				expect.objectContaining({ id: "cast:tv" }),
				expect.objectContaining({ id: ep2.id }),
				expect.anything()
			);
			await press(" ");
			expect(tvNow.pause).toHaveBeenCalled();
			expect(fakeMpv.actions.pause).not.toHaveBeenCalled();
			expect(fakeMpv.actions.load).not.toHaveBeenCalled();
		});

		describe("while AirPlay plays", () => {
			const airplaying = () => {
				const airplayTv = {
					...tv(),
					id: "airplay:tv",
					kind: "airplay" as const,
					name: "Living Room TV",
				};
				act(() =>
					fakeAirPlay.set({
						destination: airplayTv as unknown as AirPlay["destination"],
						state: castState(),
					})
				);
				return vi.mocked(nowPlaying.send);
			};

			it("takes the episode keys and buttons to the TV", async () => {
				await openItem(ep1, { episodes: [ep1, ep2] });
				fakeMpv.actions.load.mockClear();
				const resend = airplaying();
				await press("n");
				expect(resend).toHaveBeenLastCalledWith(
					expect.objectContaining({ kind: "airplay" }),
					expect.objectContaining({ id: ep2.id }),
					expect.objectContaining({ startAt: undefined })
				);
				const view = screen.getByRole("region", { name: "AirPlay" });
				fireEvent.click(within(view).getByRole("button", { name: "Next episode" }));
				await flush();
				expect(resend).toHaveBeenCalledTimes(2);
				expect(fakeMpv.actions.load).not.toHaveBeenCalled();
				expect(fakeCast.get().send).not.toHaveBeenCalled();
			});

			it("plays another title there without the AirPlay menu", async () => {
				await openItem(lanternKeeper());
				fakeMpv.actions.load.mockClear();
				const resend = airplaying();
				await goTo({ url: harborLights().url, channel: harborLights() });
				expect(resend).toHaveBeenCalledWith(
					expect.objectContaining({ kind: "airplay" }),
					expect.objectContaining({ id: harborLights().id }),
					expect.anything()
				);
				expect(fakeAirPlay.get().send).not.toHaveBeenCalled();
				expect(fakeMpv.actions.load).not.toHaveBeenCalled();
				// It went, so there's nothing to say.
				expect(screen.queryByRole("alert")).toBeNull();
				// The player moves on once it's going to the TV.
				await act(() => resend.mock.calls[0][2].stopLocal());
				expect(getMountedPlayer()?.getState().item?.ref).toBe(harborLights().id);
			});

			it("resumes it there where it was left", async () => {
				await openItem(ep1, { episodes: [ep1, ep2] });
				const resend = airplaying();
				vi.mocked(tauri.getPlaybackPosition).mockResolvedValue({
					positionSeconds: 1200,
					durationSeconds: 5400,
				} as Awaited<ReturnType<typeof Bridge.getPlaybackPosition>>);
				fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
				await flush();
				fireEvent.click(screen.getByRole("button", { name: /Resume/ }));
				await flush();
				expect(resend.mock.calls[0][2].startAt).toBe(1200);
			});

			it("asks before this device converts it for the TV", async () => {
				await openItem(ep1, { episodes: [ep1, ep2] });
				const resend = airplaying();
				const answers: boolean[] = [];
				resend.mockImplementation(async (_, __, opts) => {
					answers.push(await opts.confirm!("on"));
					return { ok: true };
				});
				fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
				await flush();
				const dialog = screen.getByRole("dialog", { name: "Play on Living Room TV?" });
				// Cast's words, which say closing the lid ends it.
				expect(dialog).toHaveTextContent(
					"Playing this on Living Room TV needs this computer to stay on and connected. Closing the lid ends it."
				);
				fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
				await flush();
				expect(answers).toEqual([true]);
			});

			it("says why the next item can't go to the TV", async () => {
				await openItem(ep1, { episodes: [ep1, ep2] });
				const resend = airplaying();
				resend.mockResolvedValueOnce({
					ok: false,
					why: "failed",
					error: "refused",
					switching: true,
				});
				fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
				await flush();
				expect(screen.getByRole("alert").textContent).toMatch(/Nothing is playing\.$/);
			});

			it("keeps its note when a cast goes later", async () => {
				await openItem(ep1, { episodes: [ep1, ep2] });
				const resend = airplaying();
				resend.mockResolvedValueOnce({
					ok: false,
					why: "failed",
					error: "refused",
					switching: true,
				});
				fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
				await flush();
				const note = screen.getByRole("alert").textContent;
				act(() => {
					fakeAirPlay.set({ destination: null, state: null });
					fakeCast.set({
						receivers: [receiver("cast:tv", "Hotel TV")],
						statuses: new Map([["cast:tv", { via: "direct" as const }]]),
					});
				});
				fireEvent.click(screen.getByRole("button", { name: "Cast" }));
				await flush();
				fireEvent.click(screen.getByRole("button", { name: /Hotel TV/ }));
				await flush();
				expect(fakeCast.get().send).toHaveBeenCalled();
				// It's AirPlay's, so a cast that went leaves it.
				expect(screen.getByRole("alert").textContent).toBe(note);
			});

			it("hands the store the next episode, which plays through this page while it's open", async () => {
				const setUpNext = vi.spyOn(nowPlaying, "setUpNext");
				const view = await openItem(ep1, { episodes: [ep2, ep1] });
				const upNext = () => setUpNext.mock.lastCall![0];
				expect(upNext().episodes.map((e) => e.id)).toEqual([ep1.id, ep2.id]);
				expect(upNext().autoplay).toBe(true);
				fireEvent.click(screen.getAllByRole("button", { name: "Autoplay on" })[0]);
				expect(upNext().autoplay).toBe(false);
				const resend = airplaying();
				act(() => upNext().play!(ep2));
				await flush();
				expect(resend).toHaveBeenCalledWith(
					expect.objectContaining({ kind: "airplay" }),
					expect.objectContaining({ id: ep2.id }),
					expect.anything()
				);
				// With the page closed, the store plays it itself.
				view.unmount();
				expect(upNext()).toMatchObject({ autoplay: false, play: null });
				expect(upNext().episodes).toHaveLength(2);
			});
		});

		it("leaves the receiver alone while it asks", async () => {
			await openItem(ep1, { episodes: [ep1, ep2, ep3] });
			const tvNow = casting();
			vi.mocked(nowPlaying.send).mockImplementation(async (_, __, opts) => {
				await opts.confirm!("on");
				return { ok: true };
			});
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			expect(screen.getByRole("dialog", { name: "Play on Hotel TV?" })).toBeTruthy();
			for (const key of ["ArrowRight", " ", "n", "p"]) await press(key);
			expect(tvNow.seek).not.toHaveBeenCalled();
			expect(tvNow.pause).not.toHaveBeenCalled();
			expect(vi.mocked(nowPlaying.send)).toHaveBeenCalledTimes(1);
		});

		it("says in the cast's words why a key's control failed", async () => {
			await openItem(lanternKeeper());
			const tvNow = casting();
			tvNow.pause.mockRejectedValueOnce("notConnected");
			await press(" ");
			expect(screen.getByRole("alert").textContent).toBe("Hotel TV didn't respond.");
			fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
			act(() => fakeCast.set({ state: castState({ status: "paused" }) }));
			tvNow.getState.mockReturnValue(castState({ status: "paused" }));
			tvNow.play.mockRejectedValueOnce("converterFailed");
			await press(" ");
			expect(screen.getByRole("alert").textContent).toBe(
				"Couldn't convert the stream on this device."
			);
			fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
			// Once the connection is going, the cast says so itself.
			tvNow.getState.mockReturnValue(castState({ connection: "reconnecting" }));
			tvNow.seek.mockRejectedValueOnce("unreachable");
			await press("ArrowRight");
			expect(screen.queryByRole("alert")).toBeNull();
		});

		it("says nothing when AirPlay's play, pause or volume from the keys fails", async () => {
			await openItem(lanternKeeper());
			const airplayTv = { ...tv(), id: "airplay:tv", kind: "airplay" as const };
			airplayTv.pause.mockRejectedValueOnce("x");
			act(() =>
				fakeAirPlay.set({
					destination: airplayTv as unknown as AirPlay["destination"],
					state: castState(),
				})
			);
			await press(" ");
			expect(airplayTv.pause).toHaveBeenCalled();
			expect(screen.queryByRole("alert")).toBeNull();
			airplayTv.play.mockRejectedValueOnce("x");
			airplayTv.getState.mockReturnValue(castState({ status: "paused" }));
			act(() => fakeAirPlay.set({ state: castState({ status: "paused" }) }));
			await press(" ");
			expect(airplayTv.play).toHaveBeenCalled();
			expect(screen.queryByRole("alert")).toBeNull();
			// A failed volume isn't a failed seek, should AirPlay get a volume.
			airplayTv.setVolume.mockRejectedValueOnce("x");
			await press("ArrowUp");
			expect(airplayTv.setVolume).toHaveBeenCalled();
			expect(screen.queryByRole("alert")).toBeNull();
		});

		it("keeps a note up when a key's control fails with nothing to say", async () => {
			await openItem(lanternKeeper());
			const tvNow = casting();
			tvNow.pause.mockRejectedValueOnce("refused");
			await press(" ");
			const note = screen.getByRole("alert").textContent;
			tvNow.getState.mockReturnValue(castState({ connection: "reconnecting" }));
			tvNow.pause.mockRejectedValueOnce("notConnected");
			await press(" ");
			expect(screen.getByRole("alert").textContent).toBe(note);
		});

		it("closes the question at once on Cancel or Escape, as a no", async () => {
			await openItem(ep1, { episodes: [ep1, ep2] });
			casting();
			const answers: boolean[] = [];
			vi.mocked(nowPlaying.send).mockImplementation(async (_, __, opts) => {
				answers.push(await opts.confirm!("on"));
				return { ok: true };
			});
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
			expect(screen.queryByRole("dialog")).toBeNull();
			await flush();
			expect(answers).toEqual([false]);
			fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
			await flush();
			fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
			expect(screen.queryByRole("dialog")).toBeNull();
			await flush();
			expect(answers).toEqual([false, false]);
		});
	});
});

/** Changes to what another Cinette device reports, down to single capabilities. */
type SnapshotPatch = Partial<Omit<RemoteSnapshot, "capabilities">> & {
	capabilities?: Partial<RemoteSnapshot["capabilities"]>;
};

describe("another Cinette device", () => {
	/** What the other device reports while it plays `item`, with `patch`. */
	const snapshot = (
		item: CatalogItem,
		{ capabilities, ...patch }: SnapshotPatch = {}
	): RemoteSnapshot => ({
		status: "playing",
		item,
		position: 30,
		duration: 0,
		volume: 55,
		subtitles: [],
		subtitleId: null,
		audio: [],
		audioId: null,
		capabilities: {
			pause: true,
			seek: false,
			volume: true,
			subtitles: false,
			audioTracks: false,
			resumeAt: false,
			externalSubtitles: false,
			...capabilities,
		},
		error: null,
		...patch,
	});

	/** A link to the Mac called `name`, playing `item`, a live channel unless
	 *  given another. `patch` changes the state it reports. */
	const linkTo = (
		phase: LinkPhase = { phase: "connected" },
		name = "Den Mac",
		item: CatalogItem = { id: "live-7", name: "News", contentType: "live", group: "UK" },
		patch: SnapshotPatch = {}
	) => {
		const send = vi.fn<(command: RemoteCommand) => Promise<unknown>>(async () => undefined);
		const destination = createCinetteDestination("dev1", name, send);
		destination.setPhase(phase);
		destination.receive(
			{ epoch: "e1", version: 1, state: snapshot(item, patch) },
			performance.now()
		);
		const link: Link = {
			id: 1,
			deviceId: "dev1",
			name,
			deviceType: "mac",
			phase,
			code: null,
			features: [],
			away: false,
			destination,
		};
		return { link, send };
	};

	const panel = () => screen.queryByRole("region", { name: "Cinette device" });

	afterEach(() => {
		delete window.__CINETTE_TV__;
	});

	it("drives what the other device plays with the player's own controls and keys", async () => {
		renderPlayer(null);
		await flush();
		const { link, send } = linkTo();
		act(() => fakeRemote.set(link));
		expect(panel()).toHaveTextContent("Playing on Den Mac");
		expect(panel()).toHaveTextContent("News");
		fireEvent.click(within(panel()!).getByRole("button", { name: "Pause" }));
		expect(send).toHaveBeenLastCalledWith({ action: "pause", itemId: "live-7" });
		await press(" ");
		expect(send).toHaveBeenCalledTimes(2);
		// A rename there shows here.
		act(() => fakeRemote.set(linkTo(undefined, "Study Mac").link));
		expect(panel()).toHaveTextContent("Playing on Study Mac");
	});

	it("says when Cinette isn't open there in place of the controls, until it is again", async () => {
		renderPlayer(null);
		await flush();
		const movie: CatalogItem = {
			id: "m1",
			name: "Dune: Part Two",
			contentType: "movie",
			group: "Films",
		};
		const { link } = linkTo(undefined, undefined, movie, { status: "paused" });
		act(() => fakeRemote.set({ ...link, away: true }));
		expect(panel()).toBeNull();
		const heading = { name: "Someone left Cinette on the Mac" };
		expect(screen.getByRole("heading", heading)).toBeInTheDocument();
		act(() => fakeRemote.set(link));
		expect(screen.queryByRole("heading", heading)).toBeNull();
		expect(panel()).toHaveTextContent("Dune: Part Two");
	});

	it("disconnects from a device Cinette isn't open on, and says when that didn't work", async () => {
		renderPlayer(null);
		await flush();
		const { link } = linkTo(undefined, undefined, undefined, { status: "paused" });
		act(() => fakeRemote.set({ ...link, away: true }));
		fakeRemote.leave.mockRejectedValueOnce("unavailable");
		fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
		await flush();
		expect(fakeRemote.leave).toHaveBeenCalledOnce();
		expect(screen.getByRole("alert")).toHaveTextContent("Couldn't end the session.");
	});

	it("stops what played here when it starts controlling another device", async () => {
		await openItem(lanternKeeper());
		await setMpv({ state: playing(MOVIE_URL, 900, 5400) });
		fakeMpv.actions.stop.mockClear();
		vi.mocked(tauri.savePlaybackPosition).mockClear();
		act(() => fakeRemote.set(linkTo().link));
		await flush();
		expect(fakeMpv.actions.stop).toHaveBeenCalledTimes(1);
		expect(tauri.savePlaybackPosition).toHaveBeenCalled();
		// Not again while the same link stays.
		act(() => fakeRemote.set({ ...fakeRemote.get()!, name: "Study Mac" }));
		await flush();
		expect(fakeMpv.actions.stop).toHaveBeenCalledTimes(1);
	});

	it("says it couldn't reach the device when a key's control fails", async () => {
		renderPlayer(null);
		await flush();
		const { link, send } = linkTo();
		send.mockRejectedValue("link_not_connected");
		act(() => fakeRemote.set(link));
		await press(" ");
		expect(screen.getByRole("alert").textContent).toBe("Couldn't reach Den Mac.");
	});

	it("says the other device refused a volume, not that it couldn't be reached", async () => {
		renderPlayer(null);
		await flush();
		const { link, send } = linkTo();
		send.mockRejectedValue("rate_limited");
		act(() => fakeRemote.set(link));
		const volume = within(panel()!).getByRole("slider", { name: "Volume" });
		fireEvent.keyDown(volume, { key: "ArrowLeft" });
		await flush();
		expect(send.mock.calls).toStrictEqual([[{ action: "volume", value: 54 }]]);
		// The device answered, so it was reached.
		expect(screen.getByRole("alert").textContent).toBe(
			"Too many commands went to Den Mac at once. Try again in a moment."
		);
	});

	it("turns the other device's volume with the up and down keys", async () => {
		renderPlayer(null);
		await flush();
		const up = linkTo();
		act(() => fakeRemote.set(up.link));
		await press("ArrowUp");
		expect(up.send.mock.calls).toStrictEqual([[{ action: "volume", value: 60 }]]);
		const down = linkTo();
		act(() => fakeRemote.set(down.link));
		await press("ArrowDown");
		expect(down.send.mock.calls).toStrictEqual([[{ action: "volume", value: 50 }]]);
		// Nothing changed here.
		expect(fakeMpv.actions.setVolume).not.toHaveBeenCalled();
	});

	/** An episode of the series s9 on the other device. */
	const episode = (n: number): CatalogItem => ({
		id: `e${n}`,
		name: `Episode ${n}`,
		contentType: "series",
		group: "Drama",
		season: 1,
		episode: n,
		seriesId: "s9",
		logo: `http://img.example.com/e${n}.jpg`,
	});

	/** The player, with the link to a device playing episode 2 of three. */
	const playingEpisodeTwo = async () => {
		vi.mocked(tauri.remoteCatalog).mockResolvedValue({
			items: [episode(3), episode(1), episode(2)],
			next: null,
		});
		renderPlayer(null);
		await flush();
		const linked = linkTo(undefined, undefined, episode(2));
		act(() => fakeRemote.set(linked.link));
		await flush();
		return linked;
	};

	it("goes to the episode before or after there, by button or key", async () => {
		const { send } = await playingEpisodeTwo();
		expect(tauri.remoteCatalog).toHaveBeenCalledWith(
			1,
			expect.objectContaining({ kind: "episodes", seriesId: "s9" })
		);
		fireEvent.click(within(panel()!).getByRole("button", { name: "Next episode" }));
		await flush();
		expect(send).toHaveBeenLastCalledWith({ action: "load", itemId: "e3" });
		// It plays episode 3 there now, and the series is still known.
		fireEvent.click(within(panel()!).getByRole("button", { name: "Previous episode" }));
		await flush();
		expect(send).toHaveBeenLastCalledWith({ action: "load", itemId: "e2" });
		await press("p");
		expect(send).toHaveBeenLastCalledWith({ action: "load", itemId: "e1" });
		expect(tauri.remoteCatalog).toHaveBeenCalledTimes(1);
	});

	describe("an item it stopped partway through", () => {
		/** Has the other device keep a place of `seconds` under `key`. */
		const stoppedThere = (key: string, seconds: number) => {
			const others = tauri.remoteLibrary.getMockImplementation()!;
			tauri.remoteLibrary.mockImplementation(async (link, call) =>
				call.name === "playbackPosition"
					? ((call.key === key ? saved(key, seconds, 3600) : null) as never)
					: others(link, call)
			);
		};

		it("asks before the next episode, and resumes it there", async () => {
			const { send } = await playingEpisodeTwo();
			stoppedThere("series:episode 3:s1e3", 76);
			// A place saved here says nothing about the other device.
			remember(saved("series:episode 1:s1e1", 600, 3600));
			await press("n");
			expect(resumePrompt()).toHaveTextContent("Episode 3");
			expect(resumePrompt()).toHaveTextContent("1:16");
			expect(resumePrompt()!.querySelector("img")).toHaveAttribute(
				"src",
				"http://img.example.com/e3.jpg"
			);
			expect(send).not.toHaveBeenCalled();
			fireEvent.click(screen.getByRole("button", { name: "Resume from 1:16" }));
			await flush();
			expect(send.mock.calls).toStrictEqual([
				[{ action: "load", itemId: "e3", startAt: 76 }],
			]);
			expect(resumePrompt()).toBeNull();
			await press("p");
			expect(resumePrompt()).toBeNull();
			expect(fakeMpv.actions.load).not.toHaveBeenCalled();
		});

		it("starts it there from the beginning, and forgets no place here", async () => {
			const { send } = await playingEpisodeTwo();
			stoppedThere("series:episode 3:s1e3", 76);
			await press("n");
			fireEvent.click(screen.getByRole("button", { name: "Start over" }));
			await flush();
			expect(send.mock.calls).toStrictEqual([[{ action: "load", itemId: "e3" }]]);
			expect(tauri.deletePlaybackPosition).not.toHaveBeenCalled();
		});

		it("plays nothing, here or there, when the question is closed", async () => {
			const { send } = await playingEpisodeTwo();
			stoppedThere("series:episode 3:s1e3", 76);
			await press("n");
			await press("Escape");
			expect(resumePrompt()).toBeNull();
			expect(panel()).not.toBeNull();
			expect(send).not.toHaveBeenCalled();
			expect(fakeMpv.actions.play).not.toHaveBeenCalled();
		});

		it("asks about another movie picked in the info", async () => {
			const { send } = await controllingHeat();
			stoppedThere("movie:harbor lights", 600);
			await press("i");
			fireEvent.click(screen.getByRole("button", { name: "Play another movie" }));
			await flush();
			fireEvent.click(screen.getByRole("button", { name: "Resume from 10:00" }));
			await flush();
			expect(send.mock.calls).toStrictEqual([
				[{ action: "load", itemId: harborLights().id, startAt: 600 }],
			]);
		});

		it("drops the question when the link ends", async () => {
			const { send } = await playingEpisodeTwo();
			stoppedThere("series:episode 3:s1e3", 76);
			await press("n");
			expect(resumePrompt()).not.toBeNull();
			act(() => fakeRemote.set(null));
			expect(resumePrompt()).toBeNull();
			expect(send).not.toHaveBeenCalled();
		});

		it("plays what was picked last, and nothing once the page closed", async () => {
			const { send } = await playingEpisodeTwo();
			const slow = deferred<never>();
			tauri.remoteLibrary.mockReturnValueOnce(slow.promise);
			await press("n");
			await press("p");
			expect(send.mock.calls).toStrictEqual([[{ action: "load", itemId: "e1" }]]);
			await act(async () => slow.resolve(null as never));
			await flush();
			expect(send).toHaveBeenCalledTimes(1);
			const late = deferred<never>();
			tauri.remoteLibrary.mockReturnValueOnce(late.promise);
			await press("n");
			await goToPage("/");
			await act(async () => late.resolve(null as never));
			await flush();
			expect(send).toHaveBeenCalledTimes(1);
		});
	});

	it("says when the episode couldn't go to the other device", async () => {
		const { send } = await playingEpisodeTwo();
		send.mockRejectedValueOnce("link_not_connected");
		fireEvent.click(within(panel()!).getByRole("button", { name: "Next episode" }));
		await flush();
		expect(screen.getByRole("alert").textContent).toBe("Couldn't reach Den Mac.");
	});

	it("does nothing on the episode keys for what has none around it there", async () => {
		// This player has episodes on either side, which the keys leave alone.
		await openItem(ep2, { episodes: [ep1, ep2, ep3] });
		fakeMpv.actions.load.mockClear();
		const { link, send } = linkTo();
		act(() => fakeRemote.set(link));
		await flush();
		send.mockClear();
		await press("n");
		await press("p");
		expect(send).not.toHaveBeenCalled();
		expect(fakeMpv.actions.load).not.toHaveBeenCalled();
	});

	it("has no episode buttons for what names no series", async () => {
		renderPlayer(null);
		await flush();
		act(() => fakeRemote.set(linkTo().link));
		await flush();
		expect(within(panel()!).queryByRole("button", { name: "Next episode" })).toBeNull();
		expect(within(panel()!).queryByRole("button", { name: "Previous episode" })).toBeNull();
		expect(tauri.remoteCatalog).not.toHaveBeenCalled();
	});

	it("names the device as it's called now, after a rename there", async () => {
		renderPlayer(null);
		await flush();
		const { link, send } = linkTo();
		send.mockRejectedValue("link_not_connected");
		act(() => fakeRemote.set({ ...link, name: "Study Mac" }));
		await press(" ");
		expect(screen.getByRole("alert").textContent).toBe("Couldn't reach Study Mac.");
	});

	it("keeps its note when a cast starts later", async () => {
		await openItem(lanternKeeper());
		const { link, send } = linkTo();
		send.mockRejectedValue("link_not_connected");
		act(() => fakeRemote.set(link));
		await press(" ");
		expect(screen.getByRole("alert").textContent).toBe("Couldn't reach Den Mac.");
		act(() => {
			fakeRemote.set(null);
			fakeCast.set({
				receivers: [
					{ id: "cast:tv", name: "Hotel TV", model: "TV", status: null, available: true },
				],
				statuses: new Map([["cast:tv", { via: "direct" as const }]]),
			});
		});
		fireEvent.click(screen.getByRole("button", { name: "Cast" }));
		await flush();
		fireEvent.click(screen.getByRole("button", { name: /Hotel TV/ }));
		await flush();
		expect(fakeCast.get().send).toHaveBeenCalled();
		// It's not about a cast, so a cast that went leaves it.
		expect(screen.getByRole("alert").textContent).toBe("Couldn't reach Den Mac.");
	});

	it("shows no empty top bar over the view, with no name or Back to show", async () => {
		const view = renderPlayer(null);
		await flush();
		act(() => fakeRemote.set(linkTo().link));
		await flush();
		expect(panel()).not.toBeNull();
		expect(view.container.querySelector(".from-black\\/60")).toBeNull();
	});

	it("shows while the link reconnects, and not before it connects", async () => {
		renderPlayer(null);
		await flush();
		act(() => fakeRemote.set(linkTo({ phase: "connecting" }).link));
		expect(panel()).toBeNull();
		act(() => fakeRemote.set(linkTo({ phase: "reconnecting", attempt: 1 }).link));
		expect(panel()).not.toBeNull();
	});

	it("isn't there on a TV, which controls no one", async () => {
		env.os = "android";
		window.__CINETTE_TV__ = true;
		renderPlayer(null);
		await flush();
		act(() => fakeRemote.set(linkTo().link));
		expect(panel()).toBeNull();
	});

	it("stops it there and goes back to its catalog", async () => {
		renderPlayer(null);
		await flush();
		const { link, send } = linkTo();
		act(() => fakeRemote.set(link));
		fireEvent.click(within(panel()!).getByRole("button", { name: "Stop" }));
		await flush();
		expect(send).toHaveBeenLastCalledWith({ action: "stop" });
		expect(screen.getByText("Channel list")).toBeTruthy();
	});

	it("says when the other device can't be reached, and stays", async () => {
		renderPlayer(null);
		await flush();
		const { link, send } = linkTo();
		send.mockRejectedValue("link_not_connected");
		act(() => fakeRemote.set(link));
		fireEvent.click(within(panel()!).getByRole("button", { name: "Pause" }));
		await flush();
		expect(screen.getByRole("alert").textContent).toBe("Couldn't reach Den Mac.");
		fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
		fireEvent.click(within(panel()!).getByRole("button", { name: "Stop" }));
		await flush();
		expect(screen.getByRole("alert").textContent).toBe("Couldn't reach Den Mac.");
		expect(screen.queryByText("Channel list")).toBeNull();
	});

	/** The other device's library: `channels`, and `episodes` for any series. */
	const libraryHas = (channels: Channel[], episodes: Channel[] = []) =>
		vi
			.mocked(tauri.remoteLibrary)
			.mockImplementation(
				async (_link, call) =>
					(call.name === "seriesEpisodes" ? episodes : channels) as never
			);

	/** A movie of the other device's library, with a second source. */
	const heat = makeMovie({
		id: "m1",
		name: "Heat",
		url: "cinette-remote:m1",
		sources: ["cinette-remote:m1#1"],
	});

	/** The player, controlling a device that has paused `heat` 10 minutes in. */
	const controllingHeat = async () => {
		libraryHas([heat]);
		renderPlayer(null);
		await flush();
		const linked = linkTo(
			undefined,
			undefined,
			{ id: "m1", name: "Heat", contentType: "movie", group: "Films" },
			{
				status: "paused",
				position: 600,
				duration: 5400,
				capabilities: {
					pause: true,
					seek: true,
					volume: true,
					subtitles: false,
					audioTracks: false,
					resumeAt: true,
				},
			}
		);
		act(() => fakeRemote.set(linked.link));
		await flush();
		linked.send.mockClear();
		return linked;
	};

	it("shows the info of the movie there, by key or button", async () => {
		await controllingHeat();
		await press("i");
		expect(screen.getByRole("dialog", { name: "About Heat" })).toBeTruthy();
		await press("i");
		expect(screen.queryByRole("dialog", { name: "About Heat" })).toBeNull();
		fireEvent.click(within(panel()!).getByRole("button", { name: "Channel info" }));
		expect(screen.getByRole("dialog", { name: "About Heat" })).toBeTruthy();
	});

	it("plays another source of the movie there from where it is, from its info", async () => {
		const { send } = await controllingHeat();
		await press("i");
		fireEvent.click(screen.getByRole("button", { name: "Play the second source" }));
		await flush();
		expect(send.mock.calls).toStrictEqual([
			[{ action: "load", itemId: "m1", startAt: 600, source: 1 }],
		]);
		expect(screen.queryByRole("dialog", { name: "About Heat" })).toBeNull();
	});

	it("plays another movie there from the movie's info", async () => {
		const { send } = await controllingHeat();
		await press("i");
		fireEvent.click(screen.getByRole("button", { name: "Play another movie" }));
		await flush();
		expect(send.mock.calls).toStrictEqual([[{ action: "load", itemId: harborLights().id }]]);
	});

	it("switches the source there from the controls, and not to the one that plays", async () => {
		const { send } = await controllingHeat();
		pickSource(1);
		await flush();
		expect(send).not.toHaveBeenCalled();
		pickSource(2);
		await flush();
		expect(send.mock.calls).toStrictEqual([
			[{ action: "load", itemId: "m1", startAt: 600, source: 1 }],
		]);
	});

	it("shows the guide there for a live channel, and its other source from the start", async () => {
		libraryHas([
			makeChannel({
				id: "live-7",
				name: "News",
				url: "cinette-remote:live-7",
				sources: ["cinette-remote:live-7#1"],
			}),
		]);
		renderPlayer(null);
		await flush();
		const { link, send } = linkTo();
		act(() => fakeRemote.set(link));
		await flush();
		fireEvent.click(within(panel()!).getByRole("button", { name: "Channel info" }));
		expect(screen.getByRole("dialog", { name: "About News" })).toHaveTextContent(
			"Guide from remote:1"
		);
		pickSource(2);
		await flush();
		expect(send.mock.calls).toStrictEqual([[{ action: "load", itemId: "live-7", source: 1 }]]);
	});

	it("has no info or sources there until its library has what plays", async () => {
		renderPlayer(null);
		await flush();
		act(() => fakeRemote.set(linkTo().link));
		await flush();
		await press("i");
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(within(panel()!).queryByRole("button", { name: "Channel info" })).toBeNull();
		expect(within(panel()!).queryByRole("button", { name: "Source" })).toBeNull();
	});

	/** The player, controlling a device that plays episode 2 of a show
	 *  whose list there has it twice, with the show's episodes open. */
	const episodesOfEpisodeTwo = async () => {
		/** Episode `n` of the show in the other device's library. */
		const libraryEpisode = (n: number, id = `e${n}`) =>
			makeEpisode(1, n, `Part ${n}`, { id, url: `cinette-remote:${id}` });
		libraryHas(
			[],
			[libraryEpisode(3), libraryEpisode(1), libraryEpisode(2), libraryEpisode(2, "e2b")]
		);
		const linked = await playingEpisodeTwo();
		linked.send.mockClear();
		fireEvent.click(within(panel()!).getByRole("button", { name: "Channel info" }));
		return linked;
	};

	it("lists the show's episodes there, and plays another copy of this one", async () => {
		const { send } = await episodesOfEpisodeTwo();
		const episodes = screen.getByRole("dialog", { name: "Episodes of Show" });
		expect(
			within(episodes)
				.getAllByRole("button", { name: /^Play / })
				.map((button) => button.textContent)
		).toStrictEqual(["Play e1", "Play e2", "Play e2b", "Play e3"]);
		// The one that plays keeps playing.
		fireEvent.click(screen.getByRole("button", { name: "Play e2" }));
		await flush();
		expect(send).not.toHaveBeenCalled();
		await press("i");
		fireEvent.click(screen.getByRole("button", { name: "Play e2b" }));
		await flush();
		// As a source of the one that plays, where the other device lists it.
		expect(send.mock.calls).toStrictEqual([[{ action: "load", itemId: "e2", source: 1 }]]);
	});

	it("plays another episode there from the show's episodes", async () => {
		const { send } = await episodesOfEpisodeTwo();
		fireEvent.click(screen.getByRole("button", { name: "Play e3" }));
		await flush();
		expect(send.mock.calls).toStrictEqual([[{ action: "load", itemId: "e3" }]]);
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("says when what was picked in the info couldn't go to the other device", async () => {
		const { send } = await controllingHeat();
		send.mockRejectedValue("link_not_connected");
		await press("i");
		fireEvent.click(screen.getByRole("button", { name: "Play another movie" }));
		await flush();
		expect(screen.getByRole("alert").textContent).toBe("Couldn't reach Den Mac.");
	});

	describe("its subtitles", () => {
		/** A movie the other device plays, from its library. */
		const movie = (id: string, name: string): CatalogItem => ({
			id,
			name,
			contentType: "movie",
			group: "Films",
		});

		/** The other device's library, which has both movies. */
		const library = () =>
			tauri.remoteLibrary.mockImplementation(
				async (_link, call) =>
					(call.name === "channels"
						? [
								makeMovie({ id: "m1", name: "Heat" }),
								makeMovie({ id: "m2", name: "Ronin" }),
							]
						: []) as never
			);

		/** Searches subtitles by these details, as for Heat. */
		const heatDetails = () => tauri.fetchOmdbData.mockResolvedValue(lanternOmdb());

		/** The player, controlling a device that plays Heat and reports `patch`. */
		const playingHeat = async (patch: SnapshotPatch = {}) => {
			library();
			heatDetails();
			renderPlayer(null);
			await flush();
			const linked = linkTo(undefined, undefined, movie("m1", "Heat"), patch);
			act(() => fakeRemote.set(linked.link));
			await flush();
			return linked;
		};

		/** What sends `cues` with `delay` for Heat to show there. */
		const shown = (cues: { start: number; end: number; text: string }[], delay = 0) => ({
			action: "externalSubtitle",
			itemId: "m1",
			part: 0,
			last: true,
			cues,
			delay,
		});

		const lantern = [{ start: 1, end: 4, text: "Mind the lantern" }];

		const subtitlesButton = () => within(panel()!).getByRole("button", { name: "Subtitles" });

		it("searches for what plays there and sends the pick there to show", async () => {
			const { send } = await playingHeat({ capabilities: { externalSubtitles: true } });
			// Where the overlay here would show the pick, if it did.
			await setMpv({ state: paused(MOVIE_URL, 2, 3600) });
			expect(subtitlesButton()).not.toHaveClass("text-blue-400");
			fireEvent.click(subtitlesButton());
			const picker = screen.getByRole("dialog", { name: "Subtitle picker" });
			expect(picker).toHaveTextContent("Looking up tt9000001");
			expect(picker).toHaveTextContent("Shown elsewhere");

			fireEvent.click(within(picker).getByRole("button", { name: "Pick English" }));
			await flush();
			expect(send).toHaveBeenLastCalledWith(shown(lantern));
			expect(screen.queryByText("Mind the lantern")).toBeNull();
			expect(subtitlesButton()).toHaveClass("text-blue-400");
			// Each change to the delay goes there too, once the last set is in.
			fireEvent.click(within(picker).getByRole("button", { name: "Delay subtitles" }));
			await waitFor(() => expect(send).toHaveBeenLastCalledWith(shown(lantern, 1.5)));
			fireEvent.click(within(picker).getByRole("button", { name: "Pick none" }));
			await waitFor(() => expect(send).toHaveBeenLastCalledWith(shown([])));
			expect(subtitlesButton()).not.toHaveClass("text-blue-400");
		});

		it("leaves what shows there alone as it starts controlling, and keeps no pick here", async () => {
			heatDetails();
			await openItem(lanternKeeper());
			pickEnglishSubtitles();
			fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
			library();
			const { link, send } = linkTo(undefined, undefined, movie("m1", "Heat"), {
				capabilities: { externalSubtitles: true },
			});
			act(() => fakeRemote.set(link));
			await flush();
			expect(send).not.toHaveBeenCalled();
			expect(subtitlesButton()).not.toHaveClass("text-blue-400");
			// A pick for Heat isn't one for the movie that played here.
			pickEnglishSubtitles();
			await flush();
			expect(send).toHaveBeenCalledWith(shown(lantern));
			await goToPage("/");
			expect(readSubtitleSession()).toBeNull();
		});

		it("drops a pick still loading for what played here as it starts controlling", async () => {
			heatDetails();
			await openItem(lanternKeeper());
			fireEvent.click(screen.getByRole("button", { name: "Subtitles" }));
			fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
			expect(picker.pick!.latest()).toBe(true);
			// Before the library there says what plays.
			act(() => fakeRemote.set(linkTo(undefined, undefined, movie("m1", "Heat")).link));
			await flush();
			expect(picker.pick!.latest()).toBe(false);
		});

		it("doesn't bring back subtitles kept here for what plays there", async () => {
			heatDetails();
			await openItem(lanternKeeper());
			pickEnglishSubtitles();
			await goToPage("/");
			expect(readSubtitleSession()).toMatchObject({ fileId: 101 });
			library();
			const { link, send } = linkTo(undefined, undefined, movie("m1", "Heat"), {
				capabilities: { externalSubtitles: true },
			});
			act(() => fakeRemote.set(link));
			await goToPage("/player");
			expect(subtitlesButton()).not.toHaveClass("text-blue-400");
			fireEvent.click(subtitlesButton());
			expect(screen.getByText("Current subtitle none")).toBeInTheDocument();
			expect(send).not.toHaveBeenCalled();
		});

		it("drops them, and a pick still loading, when something else plays there", async () => {
			const { link } = await playingHeat({ capabilities: { externalSubtitles: true } });
			pickEnglishSubtitles();
			fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
			const forHeat = picker.pick!;
			expect(subtitlesButton()).toHaveClass("text-blue-400");
			act(() =>
				link.destination.receive(
					{
						epoch: "e1",
						version: 2,
						state: snapshot(movie("m2", "Ronin"), {
							capabilities: { externalSubtitles: true },
						}),
					},
					performance.now()
				)
			);
			await flush();
			expect(subtitlesButton()).not.toHaveClass("text-blue-400");
			expect(forHeat.latest()).toBe(false);
			// A pick for Ronin gives way once the link ends.
			fireEvent.click(subtitlesButton());
			fireEvent.click(screen.getByRole("button", { name: "Start a download" }));
			const forRonin = picker.pick!;
			expect(forRonin.latest()).toBe(true);
			act(() => fakeRemote.set(null));
			await flush();
			expect(forRonin.latest()).toBe(false);
		});

		it("lists the tracks there, with the one in use, and picks one there", async () => {
			const { send } = await playingHeat({
				capabilities: { subtitles: true },
				subtitles: [
					{ id: "0", label: "English" },
					{ id: "1", label: "Commentary" },
				],
				subtitleId: "1",
			});
			expect(subtitlesButton()).toHaveClass("text-blue-400");
			await press("s");
			const picker = screen.getByRole("dialog", { name: "Subtitle picker" });
			// It found details, but the device can't show a downloaded file.
			expect(picker).toHaveTextContent("Looking up nothing");
			expect(
				within(picker).getByRole("button", { name: "Track Commentary" })
			).toHaveAttribute("aria-pressed", "true");
			fireEvent.click(within(picker).getByRole("button", { name: "Track English" }));
			expect(send).toHaveBeenLastCalledWith({
				action: "subtitle",
				itemId: "m1",
				trackId: "0",
			});
			send.mockRejectedValueOnce("link_not_connected");
			fireEvent.click(within(picker).getByRole("button", { name: "No track" }));
			await flush();
			expect(screen.getByRole("alert").textContent).toBe("Couldn't reach Den Mac.");
		});

		it.each<[string, SnapshotPatch]>([
			[
				"tracks it can't pick",
				{ capabilities: { subtitles: false }, subtitles: [{ id: "0", label: "English" }] },
			],
			["no tracks", { capabilities: { subtitles: true } }],
		])(
			"has no subtitles button for a device with %s and no downloads to show",
			async (_, patch) => {
				await playingHeat(patch);
				expect(within(panel()!).queryByRole("button", { name: "Subtitles" })).toBeNull();
				await press("s");
				expect(screen.queryByRole("dialog", { name: "Subtitle picker" })).toBeNull();
			}
		);

		it("loads no subtitles for the next episode for what plays there", async () => {
			tauri.fetchOmdbData.mockImplementation(async (_id, title) =>
				title === "Heat" ? lanternOmdb() : showOmdb()
			);
			tauri.searchSubtitles.mockResolvedValue({
				languages: ["en"],
				entries: [{ fileId: 101, languageCode: "en", format: "srt" }],
			});
			await openItem(ep1, { episodes: [ep1, ep2] });
			pickEnglishSubtitles();
			fireEvent.click(screen.getByRole("button", { name: "Close subtitles" }));
			await press("n");
			expect(tauri.searchSubtitles).toHaveBeenLastCalledWith("tt9000002", 1, 2);
			library();
			act(() =>
				fakeRemote.set(
					linkTo(undefined, undefined, movie("m1", "Heat"), {
						capabilities: { externalSubtitles: true },
					}).link
				)
			);
			await flush();
			// It has Heat's details, and searches nothing with them.
			expect(tauri.fetchOmdbData).toHaveBeenLastCalledWith("m1", "Heat", "movie");
			expect(tauri.searchSubtitles.mock.calls.map(([imdbId]) => imdbId)).toEqual([
				"tt9000002",
			]);
		});
	});
});
