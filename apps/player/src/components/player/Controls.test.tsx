// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import {
	describe,
	it,
	expect,
	vi,
	afterEach,
	beforeEach,
	beforeAll,
	afterAll,
	onTestFinished,
} from "vitest";
import type { ComponentProps } from "react";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { platform as osPlatform } from "@tauri-apps/plugin-os";
import { installPointerEvent } from "@/test/pointer-event";
import { Controls } from "./Controls";
import type { PlayerState } from "@/lib/types";

vi.mock("@tauri-apps/plugin-os", () => ({ platform: vi.fn() }));

const noop = () => {};

const playing: PlayerState = {
	isPlaying: true,
	isPaused: false,
	currentUrl: "http://example.com/episode.mkv",
	volume: 100,
	position: 120,
	duration: 1800,
};

type ControlsProps = ComponentProps<typeof Controls>;

/** The desktop bar for an episode that's playing. Override what a test needs. */
const renderControls = (overrides: Partial<ControlsProps> = {}) => {
	const controls = (props: Partial<ControlsProps>) => (
		<Controls
			state={playing}
			visible
			onPlay={noop}
			onPause={noop}
			onStop={noop}
			onSeek={noop}
			onVolumeChange={noop}
			skip={{ back: 10, forward: 10 }}
			onSkip={vi.fn()}
			onPrevEpisode={noop}
			onNextEpisode={noop}
			{...props}
		/>
	);
	const view = render(controls(overrides));
	return {
		...view,
		/** Renders again with `next` on top of the first overrides. */
		rerender: (next: Partial<ControlsProps>) =>
			view.rerender(controls({ ...overrides, ...next })),
	};
};

describe("Controls", () => {
	afterEach(cleanup);

	it("moves play and the skip buttons to the middle row on touch layouts", () => {
		renderControls({ touchLayout: true });
		const pause = screen.getByRole("button", { name: "Pause" });
		const middleRow = pause.parentElement!;
		expect(screen.getAllByRole("button", { name: "Pause" })).toHaveLength(1);
		expect(middleRow).toContainElement(
			screen.getByRole("button", { name: "Skip back 10 seconds" })
		);
	});

	it("keeps the episode buttons out of the middle row, where a double-tap skips", () => {
		renderControls({ touchLayout: true });
		const middleRow = screen.getByRole("button", { name: "Pause" }).parentElement!;
		for (const name of ["Previous episode", "Next episode"]) {
			const button = screen.getByRole("button", { name });
			expect(middleRow).not.toContainElement(button);
		}
	});

	it("leaves out play, pause and skip while the stream can't play", () => {
		for (const touchLayout of [true, false]) {
			renderControls({ touchLayout, hideCenterControls: true });
			expect(screen.queryByRole("button", { name: /^(Play|Pause)$/ })).toBeNull();
			expect(screen.queryByRole("button", { name: /^Skip/ })).toBeNull();
			// Stop still works, to give up on a stream that won't open.
			expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
			cleanup();
		}
	});

	it("shows the episode buttons in the bar on desktop", () => {
		renderControls();
		expect(screen.getByRole("button", { name: "Previous episode" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Next episode" })).toBeInTheDocument();
	});

	it("shows only skip, play, stop and mute by default", () => {
		renderControls({ onPrevEpisode: undefined, onNextEpisode: undefined });
		const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
		expect(names).toEqual([
			"Skip back 10 seconds",
			"Pause",
			"Skip forward 10 seconds",
			"Stop",
			"Mute",
		]);
	});

	it("lets taps through to the video while the controls are hidden", () => {
		const view = renderControls({ visible: false });
		const bar = view.container.firstElementChild;
		expect(bar).toHaveClass("pointer-events-none");
		view.rerender({ visible: true });
		expect(bar).not.toHaveClass("pointer-events-none");
	});

	it("shows play in the bar while paused or stopped, and plays when pressed", () => {
		for (const state of [
			{ ...playing, isPaused: true },
			{ ...playing, isPlaying: false },
		]) {
			const onPlay = vi.fn();
			const onPause = vi.fn();
			renderControls({ state, onPlay, onPause });
			expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "Play" }));
			expect(onPlay).toHaveBeenCalledTimes(1);
			expect(onPause).not.toHaveBeenCalled();
			cleanup();
		}
	});

	it("pauses from the bar while playing", () => {
		const onPlay = vi.fn();
		const onPause = vi.fn();
		renderControls({ onPlay, onPause });
		fireEvent.click(screen.getByRole("button", { name: "Pause" }));
		expect(onPause).toHaveBeenCalledTimes(1);
		expect(onPlay).not.toHaveBeenCalled();
	});

	it("skips back and forward by the set lengths from the bar", () => {
		const onSkip = vi.fn();
		renderControls({ skip: { back: 5, forward: 30 }, onSkip });
		fireEvent.click(screen.getByRole("button", { name: "Skip back 5 seconds" }));
		expect(onSkip).toHaveBeenLastCalledWith(-5);
		fireEvent.click(screen.getByRole("button", { name: "Skip forward 30 seconds" }));
		expect(onSkip).toHaveBeenLastCalledWith(30);
		expect(onSkip).toHaveBeenCalledTimes(2);
	});

	it("leaves out the skip buttons when the stream can't seek", () => {
		renderControls({ skip: undefined });
		expect(screen.queryByRole("button", { name: /^Skip/ })).toBeNull();
		expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
	});

	it("stops playback", () => {
		const onStop = vi.fn();
		renderControls({ onStop });
		fireEvent.click(screen.getByRole("button", { name: "Stop" }));
		expect(onStop).toHaveBeenCalledTimes(1);
	});

	it("mutes and unmutes through the volume when there's no mute handler", () => {
		const onVolumeChange = vi.fn();
		const view = renderControls({ onVolumeChange });
		fireEvent.click(screen.getByRole("button", { name: "Mute" }));
		expect(onVolumeChange).toHaveBeenLastCalledWith(0);
		view.rerender({ state: { ...playing, volume: 0 } });
		fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
		expect(onVolumeChange).toHaveBeenLastCalledWith(100);
	});

	it("leaves muting to the mute handler when there is one", () => {
		const onToggleMute = vi.fn();
		const onVolumeChange = vi.fn();
		renderControls({ onToggleMute, onVolumeChange });
		fireEvent.click(screen.getByRole("button", { name: "Mute" }));
		expect(onToggleMute).toHaveBeenCalledTimes(1);
		expect(onVolumeChange).not.toHaveBeenCalled();
	});

	it("leaves out the volume slider on devices whose buttons set the volume", () => {
		renderControls({ showVolumeSlider: false });
		expect(screen.queryByRole("slider", { name: "Volume" })).toBeNull();
		expect(screen.getByRole("button", { name: "Mute" })).toBeInTheDocument();
	});

	it("opens the channel info from the first button in the bar", () => {
		const onInfo = vi.fn();
		renderControls({ onInfo });
		const info = screen.getByRole("button", { name: "Channel info" });
		expect(screen.getAllByRole("button")[0]).toBe(info);
		fireEvent.click(info);
		expect(onInfo).toHaveBeenCalledTimes(1);
	});

	it("moves to the previous and next episode", () => {
		const onPrevEpisode = vi.fn();
		const onNextEpisode = vi.fn();
		renderControls({ onPrevEpisode, onNextEpisode });
		fireEvent.click(screen.getByRole("button", { name: "Previous episode" }));
		expect(onPrevEpisode).toHaveBeenCalledTimes(1);
		expect(onNextEpisode).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Next episode" }));
		expect(onNextEpisode).toHaveBeenCalledTimes(1);
	});

	it("opens the subtitles and marks the button while they're on", () => {
		const onSubtitles = vi.fn();
		const view = renderControls({ onSubtitles });
		const subtitles = () => screen.getByRole("button", { name: "Subtitles" });
		expect(subtitles()).not.toHaveClass("text-blue-400");
		fireEvent.click(subtitles());
		expect(onSubtitles).toHaveBeenCalledTimes(1);
		view.rerender({ hasSubtitles: true });
		expect(subtitles()).toHaveClass("text-blue-400");
	});

	it("shows the download control it's given", () => {
		renderControls({ downloadSlot: <button type="button">Download</button> });
		expect(screen.getByRole("button", { name: "Download" })).toBeInTheDocument();
	});

	it("opens the keyboard shortcuts and names the key for them", () => {
		const onShortcuts = vi.fn();
		renderControls({ onShortcuts });
		const shortcuts = screen.getByRole("button", { name: "Keyboard shortcuts" });
		expect(shortcuts).toHaveAttribute("title", "Keyboard shortcuts (?)");
		fireEvent.click(shortcuts);
		expect(onShortcuts).toHaveBeenCalledTimes(1);
	});

	it("enters fullscreen and leaves it from the same button", () => {
		const onFullscreen = vi.fn();
		const view = renderControls({ onFullscreen });
		fireEvent.click(screen.getByRole("button", { name: "Fullscreen" }));
		expect(onFullscreen).toHaveBeenCalledTimes(1);
		view.rerender({ isFullscreen: true });
		expect(screen.queryByRole("button", { name: "Fullscreen" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Exit fullscreen" }));
		expect(onFullscreen).toHaveBeenCalledTimes(2);
	});
});

describe("Controls autoplay toggle", () => {
	const autoplayToggle = () => screen.queryByRole("button", { name: /^Autoplay/ });

	it("turns autoplay on and off", () => {
		const onAutoplayChange = vi.fn();
		const view = renderControls({ autoplay: false, onAutoplayChange });
		fireEvent.click(screen.getByRole("button", { name: "Autoplay off" }));
		expect(onAutoplayChange).toHaveBeenLastCalledWith(true);
		view.rerender({ autoplay: true });
		fireEvent.click(screen.getByRole("button", { name: "Autoplay on" }));
		expect(onAutoplayChange).toHaveBeenLastCalledWith(false);
	});

	it("shows the toggle only for series, which have episode buttons", () => {
		const view = renderControls({
			onAutoplayChange: vi.fn(),
			onPrevEpisode: undefined,
			onNextEpisode: undefined,
		});
		expect(autoplayToggle()).toBeNull();
		// The first episode has no previous one, and the last has no next one.
		view.rerender({ onNextEpisode: noop });
		expect(autoplayToggle()).toBeInTheDocument();
		view.rerender({ onNextEpisode: undefined, onPrevEpisode: noop });
		expect(autoplayToggle()).toBeInTheDocument();
	});

	it("leaves out the toggle when autoplay can't be changed", () => {
		renderControls({ autoplay: true });
		expect(autoplayToggle()).toBeNull();
	});
});

describe("Controls source menu", () => {
	const sources = [
		"http://main.example.com/live/news.m3u8",
		"http://backup.example.com/live/news.ts",
	];
	const sourceButton = () => screen.getByRole("button", { name: "Source" });
	const openMenu = () => fireEvent.click(sourceButton());

	it("offers a choice only with two or more sources and a way to switch", () => {
		const view = renderControls({ onSelectSource: vi.fn() });
		expect(screen.queryByRole("button", { name: "Source" })).toBeNull();
		view.rerender({ sources: [sources[0]] });
		expect(screen.queryByRole("button", { name: "Source" })).toBeNull();
		view.rerender({ sources });
		expect(sourceButton()).toBeInTheDocument();
		view.rerender({ onSelectSource: undefined });
		expect(screen.queryByRole("button", { name: "Source" })).toBeNull();
	});

	it("lists the sources in order, marking the default and the one playing", () => {
		renderControls({ sources, currentSource: sources[1], onSelectSource: vi.fn() });
		expect(sourceButton()).toHaveAttribute("aria-expanded", "false");
		openMenu();
		expect(sourceButton()).toHaveAttribute("aria-expanded", "true");
		const [first, second] = screen.getAllByRole("menuitemradio");
		expect(first).toHaveTextContent("Source 1 (default)");
		expect(first).toHaveTextContent("main.example.com · M3U8");
		expect(first).toHaveAttribute("aria-checked", "false");
		expect(second).toHaveTextContent("Source 2");
		expect(second).not.toHaveTextContent("(default)");
		expect(second).toHaveTextContent("backup.example.com · TS");
		expect(second).toHaveAttribute("aria-checked", "true");
		// The check mark is on the one playing only.
		expect(first.querySelector(".lucide-check")).toBeNull();
		expect(second.querySelector(".lucide-check")).not.toBeNull();
	});

	it("never shows the login an address carries", () => {
		const xtream = "http://xtream.example.com:8080/live/alice/hunter2/1001.ts";
		renderControls({ sources: [sources[0], xtream], onSelectSource: vi.fn() });
		openMenu();
		const menu = screen.getByRole("menu");
		expect(menu).toHaveTextContent("xtream.example.com · TS");
		expect(menu).not.toHaveTextContent("alice");
		expect(menu).not.toHaveTextContent("hunter2");
		// Nor in a tooltip or a label that screen readers read out.
		expect(menu.outerHTML).not.toMatch(/alice|hunter2/);
	});

	it("switches to the chosen source and closes the menu", () => {
		const onSelectSource = vi.fn();
		renderControls({ sources, currentSource: sources[0], onSelectSource });
		openMenu();
		fireEvent.click(screen.getByRole("menuitemradio", { name: /^Source 2/ }));
		expect(onSelectSource).toHaveBeenCalledTimes(1);
		expect(onSelectSource).toHaveBeenCalledWith(sources[1]);
		expect(screen.queryByRole("menu")).toBeNull();
		expect(sourceButton()).toHaveAttribute("aria-expanded", "false");
	});

	it("closes the menu without reloading when the playing source is chosen", () => {
		const onSelectSource = vi.fn();
		renderControls({ sources, currentSource: sources[0], onSelectSource });
		openMenu();
		fireEvent.click(screen.getByRole("menuitemradio", { name: /^Source 1/ }));
		expect(onSelectSource).not.toHaveBeenCalled();
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("closes the menu on a press outside it but not on one inside it", () => {
		renderControls({ sources, onSelectSource: vi.fn() });
		openMenu();
		fireEvent.pointerDown(screen.getByRole("menu"));
		expect(screen.getByRole("menu")).toBeInTheDocument();
		fireEvent.pointerDown(screen.getByRole("button", { name: "Stop" }));
		expect(screen.queryByRole("menu")).toBeNull();
		expect(sourceButton()).toHaveAttribute("aria-expanded", "false");
	});

	it("closes the menu when the source button is pressed again", () => {
		renderControls({ sources, onSelectSource: vi.fn() });
		openMenu();
		fireEvent.pointerDown(sourceButton());
		fireEvent.click(sourceButton());
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("closes the menu when the controls hide, and keeps it closed when they come back", () => {
		const view = renderControls({ sources, onSelectSource: vi.fn() });
		openMenu();
		view.rerender({ visible: false });
		expect(screen.queryByRole("menu")).toBeNull();
		view.rerender({ visible: true });
		expect(screen.queryByRole("menu")).toBeNull();
		expect(sourceButton()).toHaveAttribute("aria-expanded", "false");
	});
});

describe("Controls audio menu", () => {
	const audioTracks = [
		{ id: "a1", label: "English 5.1", language: "eng" },
		{ id: "a2", label: "Commentary" },
	];
	const audioButton = () => screen.getByRole("button", { name: "Audio" });

	it("offers a choice only with two or more tracks and a way to switch", () => {
		const view = renderControls({ onSelectAudio: vi.fn() });
		expect(screen.queryByRole("button", { name: "Audio" })).toBeNull();
		view.rerender({ audioTracks: [audioTracks[0]] });
		expect(screen.queryByRole("button", { name: "Audio" })).toBeNull();
		view.rerender({ audioTracks });
		expect(audioButton()).toBeInTheDocument();
		view.rerender({ onSelectAudio: undefined });
		expect(screen.queryByRole("button", { name: "Audio" })).toBeNull();
	});

	it("lists the tracks with their language and marks the one playing", () => {
		renderControls({ audioTracks, audioId: "a2", onSelectAudio: vi.fn() });
		fireEvent.click(audioButton());
		expect(screen.getByRole("menu")).toHaveTextContent(/^Audio/);
		const [first, second] = screen.getAllByRole("menuitemradio");
		expect(first).toHaveTextContent("English 5.1eng");
		expect(first).toHaveAttribute("aria-checked", "false");
		expect(second).toHaveTextContent(/^Commentary$/);
		// No empty line where a track has no language.
		expect(first.querySelectorAll(".block")).toHaveLength(2);
		expect(second.querySelectorAll(".block")).toHaveLength(1);
		expect(second).toHaveAttribute("aria-checked", "true");
	});

	it("switches to the chosen track, but not to the one playing", () => {
		const onSelectAudio = vi.fn();
		renderControls({ audioTracks, audioId: "a1", onSelectAudio });
		fireEvent.click(audioButton());
		fireEvent.click(screen.getByRole("menuitemradio", { name: /^English/ }));
		expect(onSelectAudio).not.toHaveBeenCalled();
		expect(screen.queryByRole("menu")).toBeNull();
		fireEvent.click(audioButton());
		fireEvent.click(screen.getByRole("menuitemradio", { name: /^Commentary/ }));
		expect(onSelectAudio).toHaveBeenCalledTimes(1);
		expect(onSelectAudio).toHaveBeenCalledWith("a2");
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("keeps one menu open at a time and closes it as the controls hide", () => {
		const sources = ["http://main.example.com/a.m3u8", "http://backup.example.com/a.ts"];
		const view = renderControls({
			sources,
			onSelectSource: vi.fn(),
			audioTracks,
			onSelectAudio: vi.fn(),
		});
		fireEvent.click(screen.getByRole("button", { name: "Source" }));
		fireEvent.click(audioButton());
		expect(screen.getAllByRole("menu")).toHaveLength(1);
		expect(screen.getByRole("button", { name: "Source" })).toHaveAttribute(
			"aria-expanded",
			"false"
		);
		expect(audioButton()).toHaveAttribute("aria-expanded", "true");
		view.rerender({ visible: false });
		expect(screen.queryByRole("menu")).toBeNull();
		view.rerender({ visible: true });
		expect(audioButton()).toHaveAttribute("aria-expanded", "false");
	});
});

/** An iPhone's width, held upright and on its side. */
const UPRIGHT = 393;
const ON_ITS_SIDE = 852;
const setWidth = (width: number) => {
	vi.stubGlobal("innerWidth", width);
	fireEvent(window, new Event("resize"));
};

describe("Controls on a phone on its side", () => {
	beforeEach(() => setWidth(ON_ITS_SIDE));
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	const sources = ["http://main.example.com/a.m3u8", "http://backup.example.com/a.ts"];
	const everything: Partial<ControlsProps> = {
		touchLayout: true,
		showVolumeSlider: false,
		onInfo: noop,
		onSubtitles: noop,
		sources,
		currentSource: sources[1],
		onSelectSource: noop,
		audioTracks: [
			{ id: "a1", label: "English" },
			{ id: "a2", label: "Commentary" },
		],
		audioId: "a1",
		onSelectAudio: noop,
		autoplay: true,
		onAutoplayChange: noop,
	};
	const names = (container: HTMLElement) =>
		[...container.lastElementChild!.querySelectorAll("button")].map((b) =>
			b.getAttribute("aria-label")
		);

	it("puts every button on the bar, with no More menu", () => {
		const view = renderControls(everything);
		expect(names(view.container)).toEqual([
			"Channel info",
			"Stop",
			"Mute",
			"Previous episode",
			"Next episode",
			"Autoplay on",
			"Source",
			"Audio",
			"Subtitles",
		]);
	});

	it("makes every button as big as a finger needs", () => {
		renderControls(everything);
		for (const name of ["Stop", "Mute", "Source", "Audio", "Subtitles", "Autoplay on"])
			expect(screen.getByRole("button", { name })).toHaveClass("h-11");
	});

	it("opens a list right above its button", () => {
		const onSelectSource = vi.fn();
		renderControls({ ...everything, onSelectSource });
		fireEvent.click(screen.getByRole("button", { name: "Source" }));
		fireEvent.click(screen.getByRole("menuitemradio", { name: /^Source 1/ }));
		expect(onSelectSource).toHaveBeenCalledExactlyOnceWith(sources[0]);
	});

	it("sits lower than upright, with the times beside the seek bar", () => {
		const view = renderControls({ ...everything, state: { ...playing, duration: 600 } });
		const bar = () => view.container.lastElementChild!;
		const seek = () =>
			screen.getByRole("slider", { name: "Seek" }).closest("[class*='@container']")!;
		expect(bar()).toHaveClass("pb-2", "pt-8");
		expect(seek()).toHaveClass("col-start-2", "row-start-1");
		expect(seek().parentElement).toHaveClass("grid-cols-[auto_1fr_auto]");
		act(() => setWidth(UPRIGHT));
		expect(bar()).not.toHaveClass("pb-2");
		expect(bar()).toHaveClass("pt-12");
		expect(seek()).toHaveClass("col-span-2");
		expect(seek().parentElement).toHaveClass("grid-cols-2");
	});

	it("changes at the width where every button fits", () => {
		renderControls(everything);
		const more = () => screen.queryByRole("button", { name: "More" });
		act(() => setWidth(639));
		expect(more()).not.toBeNull();
		act(() => setWidth(640));
		expect(more()).toBeNull();
	});

	it("closes an open menu when the phone turns, and lets the controls go", () => {
		const onHold = vi.fn();
		renderControls({ ...everything, onHold });
		fireEvent.click(screen.getByRole("button", { name: "Audio" }));
		expect(onHold.mock.calls).toEqual([[true]]);
		act(() => setWidth(UPRIGHT));
		expect(screen.queryByRole("menu")).toBeNull();
		expect(onHold.mock.calls).toEqual([[true], [false]]);
		fireEvent.click(screen.getByRole("button", { name: "More" }));
		act(() => setWidth(ON_ITS_SIDE));
		expect(screen.queryByRole("menu")).toBeNull();
		expect(onHold.mock.calls).toEqual([[true], [false], [true], [false]]);
	});

	it("leaves the desktop's bar as it is at any width", () => {
		const view = renderControls({ ...everything, touchLayout: false });
		const wide = view.container.innerHTML;
		act(() => setWidth(UPRIGHT));
		expect(view.container.innerHTML).toBe(wide);
		expect(view.container.lastElementChild).toHaveClass("pt-12");
		expect(screen.getByRole("button", { name: "Autoplay on" })).not.toHaveClass("h-11");
	});

	it("stops listening for the width once it's gone", () => {
		const removed = vi.spyOn(window, "removeEventListener");
		renderControls(everything).unmount();
		expect(removed).toHaveBeenCalledWith("resize", expect.any(Function));
		removed.mockRestore();
	});
});

describe("Controls volume leveling", () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it("lists the modes with what each does, and the one in use checked", () => {
		const onSelectLeveling = vi.fn();
		const view = renderControls({ onSelectLeveling });
		const open = () => fireEvent.click(screen.getByRole("button", { name: "Volume leveling" }));
		open();
		expect(screen.getAllByRole("menuitemradio").map((i) => i.textContent)).toEqual([
			"OffThe sound as it comes",
			"Same volumeChannels and videos about as loud",
			"Clear speechLouder speech, softer effects",
		]);
		expect(screen.getByRole("menuitemradio", { name: /^Off/ })).toBeChecked();
		fireEvent.click(screen.getByRole("menuitemradio", { name: /^Same volume/ }));
		expect(onSelectLeveling).toHaveBeenCalledExactlyOnceWith("same");
		view.rerender({ leveling: "same" });
		open();
		expect(screen.getByRole("menuitemradio", { name: /^Same volume/ })).toBeChecked();
	});

	it("closes with the controls, and stays closed when they come back", () => {
		const view = renderControls({ onSelectLeveling: noop });
		fireEvent.click(screen.getByRole("button", { name: "Volume leveling" }));
		view.rerender({ visible: false });
		view.rerender({ visible: true });
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("is in the More menu on an upright phone, with the mode in use", () => {
		setWidth(UPRIGHT);
		renderControls({ touchLayout: true, leveling: "speech", onSelectLeveling: noop });
		fireEvent.click(screen.getByRole("button", { name: "More" }));
		expect(screen.getByRole("menuitem", { name: /^Volume leveling/ })).toHaveTextContent(
			"Volume levelingClear speech"
		);
	});

	it("isn't there where the sound plays on a TV", () => {
		renderControls({ leveling: "same" });
		expect(screen.queryByRole("button", { name: "Volume leveling" })).toBeNull();
	});
});

describe("Controls More menu on touch layouts", () => {
	beforeEach(() => setWidth(UPRIGHT));
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	const sources = ["http://main.example.com/a.m3u8", "http://backup.example.com/a.ts"];
	const audioTracks = [
		{ id: "a1", label: "English 5.1", language: "eng" },
		{ id: "a2", label: "Commentary" },
	];
	const renderTouch = (overrides: Partial<ControlsProps> = {}) =>
		renderControls({ touchLayout: true, showVolumeSlider: false, ...overrides });
	const more = () => screen.getByRole("button", { name: "More" });
	const row = (name: RegExp) => screen.getByRole("menuitem", { name });
	const rows = () => screen.getAllByRole("menuitem").map((item) => item.textContent);

	it("keeps what's used most on the bar and puts the rest in More", () => {
		const view = renderTouch({
			onInfo: noop,
			onSubtitles: noop,
			sources,
			currentSource: sources[1],
			onSelectSource: noop,
			audioTracks,
			audioId: "a1",
			onSelectAudio: noop,
			autoplay: true,
			onAutoplayChange: noop,
		});
		const bar = [...view.container.lastElementChild!.querySelectorAll("button")];
		expect(bar.map((b) => b.getAttribute("aria-label"))).toEqual([
			"Channel info",
			"Stop",
			"Previous episode",
			"Next episode",
			"Subtitles",
			"More",
		]);
		fireEvent.click(more());
		expect(rows()).toEqual(["Source2 of 2", "AudioEnglish 5.1", "AutoplayOn", "SoundOn"]);
	});

	it("leaves out More when there's nothing to put in it, and on desktop", () => {
		const view = renderTouch({ onVolumeChange: undefined });
		expect(screen.queryByRole("button", { name: "More" })).toBeNull();
		view.rerender({ touchLayout: false, onVolumeChange: noop });
		expect(screen.queryByRole("button", { name: "More" })).toBeNull();
	});

	it("sets the info button apart on desktop only", () => {
		const view = renderControls({ onInfo: noop });
		const info = () => screen.getByRole("button", { name: "Channel info" });
		expect(info().nextElementSibling).not.toHaveAttribute("aria-label");
		view.rerender({ touchLayout: true });
		expect(info().nextElementSibling).toHaveAccessibleName("Stop");
		view.rerender({ onInfo: undefined });
		const bar = screen.getByRole("button", { name: "Skip back 10 seconds" }).parentElement!;
		expect(bar.firstElementChild).toHaveAccessibleName("Skip back 10 seconds");
	});

	it("names the audio track that's playing", () => {
		renderTouch({ audioTracks, audioId: "a2", onSelectAudio: noop });
		fireEvent.click(more());
		expect(row(/^Audio/)).toHaveTextContent(/^AudioCommentary$/);
	});

	it("counts the first source as playing until it's known which one is", () => {
		renderTouch({ sources, currentSource: null, onSelectSource: noop });
		fireEvent.click(more());
		expect(row(/^Source/)).toHaveTextContent("1 of 2");
	});

	it("opens a list in the menu's place, and goes back from it", () => {
		renderTouch({ sources, currentSource: sources[1], onSelectSource: noop });
		fireEvent.click(more());
		expect(row(/^Source/)).toHaveFocus();
		fireEvent.click(row(/^Source/));
		expect(screen.getAllByRole("menu")).toHaveLength(1);
		// The focus goes on to the source that's playing.
		expect(screen.getByRole("menuitemradio", { name: /^Source 2/ })).toHaveFocus();
		fireEvent.click(row(/^Back from Source$/));
		expect(rows()).toEqual(["Source2 of 2", "SoundOn"]);
		expect(row(/^Source/)).toHaveFocus();
	});

	it("switches from a list and closes the menu", () => {
		const onSelectAudio = vi.fn();
		renderTouch({ audioTracks, audioId: "a1", onSelectAudio });
		fireEvent.click(more());
		fireEvent.click(row(/^Audio/));
		fireEvent.click(screen.getByRole("menuitemradio", { name: /^Commentary/ }));
		expect(onSelectAudio).toHaveBeenCalledExactlyOnceWith("a2");
		expect(screen.queryByRole("menu")).toBeNull();
		// It opens on the rows again.
		fireEvent.click(more());
		expect(row(/^Audio/)).toBeInTheDocument();
	});

	it("goes back to the rows when the open list goes away", () => {
		const view = renderTouch({ audioTracks, audioId: "a1", onSelectAudio: noop });
		fireEvent.click(more());
		fireEvent.click(row(/^Audio/));
		view.rerender({ audioTracks: [] });
		expect(rows()).toEqual(["SoundOn"]);
	});

	it("turns autoplay on and off, for series only", () => {
		const onAutoplayChange = vi.fn();
		const view = renderTouch({ autoplay: false, onAutoplayChange });
		fireEvent.click(more());
		expect(row(/^Autoplay/)).toHaveTextContent("Off");
		fireEvent.click(row(/^Autoplay/));
		expect(onAutoplayChange).toHaveBeenCalledExactlyOnceWith(true);
		view.rerender({ onPrevEpisode: undefined, onNextEpisode: undefined });
		fireEvent.click(more());
		expect(rows()).toEqual(["SoundOn"]);
	});

	it("turns the sound off and on", () => {
		const onToggleMute = vi.fn();
		const view = renderTouch({ onToggleMute });
		fireEvent.click(more());
		fireEvent.click(row(/^Sound/));
		expect(onToggleMute).toHaveBeenCalledTimes(1);
		view.rerender({ state: { ...playing, volume: 0 } });
		fireEvent.click(more());
		expect(row(/^Sound/)).toHaveTextContent("Off");
	});

	it("has picture in picture on an upright phone, and on the bar with more room", () => {
		const onPip = vi.fn();
		const view = renderTouch({ onPip });
		expect(screen.queryByRole("button", { name: "Picture in picture" })).toBeNull();
		fireEvent.click(more());
		fireEvent.click(row(/^Picture in picture$/));
		expect(onPip).toHaveBeenCalledTimes(1);
		view.rerender({ pipActive: true });
		fireEvent.click(more());
		expect(row(/^Exit picture in picture$/)).toBeInTheDocument();
		view.rerender({ onPip: undefined });
		expect(screen.queryByRole("menuitem", { name: /picture/ })).toBeNull();
	});

	it("keeps the volume on the bar where it has a slider, as for a TV", () => {
		renderTouch({ showVolumeSlider: true });
		expect(screen.getByRole("button", { name: "Mute" })).toBeInTheDocument();
		expect(screen.getByRole("slider", { name: "Volume" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "More" })).toBeNull();
	});
});

describe("Controls that have to stay up", () => {
	beforeEach(() => setWidth(UPRIGHT));
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it("says so while a menu is open", () => {
		const onHold = vi.fn();
		renderControls({ touchLayout: true, showVolumeSlider: false, onHold });
		fireEvent.click(screen.getByRole("button", { name: "More" }));
		expect(onHold.mock.calls).toEqual([[true]]);
		fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
		expect(onHold.mock.calls).toEqual([[true], [false]]);
	});
});

describe("Controls seek bar", () => {
	const renderSeekBar = (
		overrides: Partial<PlayerState> = {},
		onHold?: (pressed: boolean) => void
	) => {
		const onSeek = vi.fn();
		const onVolumeChange = vi.fn();
		const controls = (state: PlayerState) => (
			<Controls
				state={state}
				visible
				onPlay={noop}
				onPause={noop}
				onStop={noop}
				onSeek={onSeek}
				onHold={onHold}
				onVolumeChange={onVolumeChange}
			/>
		);
		const view = render(controls({ ...playing, ...overrides }));
		const thumb = () => screen.getByRole("slider", { name: "Seek" });
		// Radix puts the thumb in a positioned wrapper, after the track and its fill.
		const root = () => thumb().parentElement!.parentElement!;
		const track = () => root().firstElementChild!;
		return {
			onSeek,
			onVolumeChange,
			thumb,
			volume: () => screen.getByRole("slider", { name: "Volume" }),
			root,
			track,
			/** The slider's parent, which follows the pointer and takes the release. */
			wrapper: () => root().parentElement!,
			/** The time shown over the pointer, after the slider. */
			pointerTime: () => root().nextElementSibling as HTMLElement | null,
			valueNow: () => Number(thumb().getAttribute("aria-valuenow")),
			percent: (style: string) => Number(/(-?[\d.]+)%/.exec(style)?.[1]),
			thumbLeft: () => thumb().parentElement!.style.left,
			fillRight: () => (track().firstElementChild as HTMLElement).style.right,
			rerender: (next: Partial<PlayerState>) =>
				view.rerender(controls({ ...playing, ...overrides, ...next })),
			unmount: view.unmount,
		};
	};

	// jsdom has no pointer capture, so captures are kept here by pointer. As in browsers, a touch or pen press captures its pointer
	// before any handler runs, and the release lets it go after them.
	const captured = new Set<number>();
	const captureOnPress = (e: PointerEvent) => {
		if (e.pointerType === "touch" || e.pointerType === "pen") captured.add(e.pointerId);
	};
	const releaseAfterRelease = (e: PointerEvent) => void captured.delete(e.pointerId);
	installPointerEvent();
	const saved = {
		setPointerCapture: Element.prototype.setPointerCapture,
		hasPointerCapture: Element.prototype.hasPointerCapture,
		releasePointerCapture: Element.prototype.releasePointerCapture,
	};
	beforeAll(() => {
		Element.prototype.setPointerCapture = (id: number) => void captured.add(id);
		Element.prototype.hasPointerCapture = (id: number) => captured.has(id);
		Element.prototype.releasePointerCapture = (id: number) => void captured.delete(id);
		window.addEventListener("pointerdown", captureOnPress, true);
		window.addEventListener("pointerup", releaseAfterRelease);
		window.addEventListener("pointercancel", releaseAfterRelease);
	});
	afterAll(() => {
		window.removeEventListener("pointerdown", captureOnPress, true);
		window.removeEventListener("pointerup", releaseAfterRelease);
		window.removeEventListener("pointercancel", releaseAfterRelease);
		Object.assign(Element.prototype, {
			setPointerCapture: saved.setPointerCapture,
			hasPointerCapture: saved.hasPointerCapture,
			releasePointerCapture: saved.releasePointerCapture,
		});
	});

	afterEach(() => {
		cleanup();
		captured.clear();
		vi.restoreAllMocks();
	});

	/** Gives the bar a width of 1000px from `left`, so clientX `left + 500` is the middle. */
	const withWidth = (root: HTMLElement, left = 0) =>
		vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
			left,
			right: left + 1000,
			width: 1000,
			top: 0,
			bottom: 16,
			height: 16,
			x: left,
			y: 0,
			toJSON: () => ({}),
		});

	const press = (target: Element, init: PointerEventInit = {}) =>
		fireEvent.pointerDown(target, { pointerId: 1, button: 0, ...init });
	const release = (target: Element, init: PointerEventInit = {}) =>
		fireEvent.pointerUp(target, { pointerId: 1, ...init });

	/** Focuses the thumb the way Tab does, without a press. */
	const tabTo = (thumb: HTMLElement) =>
		act(() => {
			fireEvent.keyDown(document.activeElement ?? document.body, { key: "Tab" });
			thumb.focus();
			fireEvent.keyUp(thumb, { key: "Tab" });
		});
	/**
	 * Moves focus away and gives it back without Tab, the way an overlay such
	 * as the shortcuts list does when it closes.
	 */
	const giveFocusBack = (thumb: HTMLElement) =>
		act(() => {
			screen.getByRole("button", { name: "Stop" }).focus();
			fireEvent.keyDown(document.activeElement!, { key: "Escape" });
			thumb.focus();
		});
	/** Presses and releases the thumb, which focuses it without moving the bar. */
	const clickThumb = (thumb: HTMLElement) => {
		press(thumb);
		release(thumb);
	};

	// jsdom gives every element a size of 0, so Radix adds no edge offset to
	// the thumb here. These tests check that both are drawn from one value.
	it("draws the thumb where the fill ends, between whole seconds too", () => {
		const bar = renderSeekBar({ position: 450.6 });
		// jsdom keeps four decimals of a percentage.
		const percent = (450.6 / 1800) * 100;
		expect(bar.percent(bar.thumbLeft())).toBeCloseTo(percent, 3);
		expect(100 - bar.percent(bar.fillRight())).toBeCloseTo(percent, 3);
	});

	it("keeps the thumb and fill together at the end when the position runs past the duration", () => {
		const bar = renderSeekBar({ position: 1805 });
		expect(bar.percent(bar.thumbLeft())).toBe(100);
		expect(bar.percent(bar.fillRight())).toBe(0);
	});

	it("follows the duration when it changes", () => {
		const bar = renderSeekBar({ position: 900 });
		bar.rerender({ duration: 3600 });
		expect(bar.percent(bar.thumbLeft())).toBe(25);
		expect(bar.percent(bar.fillRight())).toBe(75);
	});

	it("names the position and volume for screen readers", () => {
		const bar = renderSeekBar();
		expect(bar.thumb()).toHaveAttribute("aria-valuetext", "2:00 of 30:00");
		expect(screen.getByRole("slider", { name: "Volume" })).toHaveAttribute(
			"aria-valuetext",
			"100%"
		);
	});

	describe("with the keyboard", () => {
		it("seeks one second per arrow on a bar reached with Tab", () => {
			const bar = renderSeekBar();
			tabTo(bar.thumb());
			expect(bar.thumb()).toHaveAttribute("data-focus-source", "keyboard");
			fireEvent.keyDown(bar.thumb(), { key: "ArrowRight" });
			expect(bar.onSeek).toHaveBeenCalledWith(121);
			// The key seeks at once and leaves no drag behind, so the bar
			// carries on following playback.
			bar.rerender({ position: 125 });
			expect(bar.valueNow()).toBe(125);
		});

		it("keeps its keys from the player's other handlers when reached with Tab", () => {
			const bar = renderSeekBar();
			tabTo(bar.thumb());
			const onWindowKey = vi.fn();
			window.addEventListener("keydown", onWindowKey);
			try {
				fireEvent.keyDown(bar.thumb(), { key: "ArrowUp" });
				expect(onWindowKey).not.toHaveBeenCalled();
				// Keys the slider doesn't use still reach the player.
				fireEvent.keyDown(bar.thumb(), { key: "f" });
				expect(onWindowKey).toHaveBeenCalledTimes(1);
			} finally {
				window.removeEventListener("keydown", onWindowKey);
			}
		});

		it("leaves the arrows to the player after a click", () => {
			const bar = renderSeekBar();
			const onWindowKey = vi.fn();
			window.addEventListener("keydown", onWindowKey);
			try {
				clickThumb(bar.thumb());
				expect(bar.thumb()).toHaveFocus();
				expect(bar.thumb()).toHaveAttribute("data-focus-source", "pointer");
				const notCanceled = fireEvent.keyDown(bar.thumb(), { key: "ArrowRight" });
				expect(notCanceled).toBe(false);
				expect(onWindowKey).toHaveBeenCalledTimes(1);
				expect(bar.onSeek).not.toHaveBeenCalled();
			} finally {
				window.removeEventListener("keydown", onWindowKey);
			}
		});

		it("turns the volume up one step per arrow when reached with Tab", () => {
			const bar = renderSeekBar();
			tabTo(bar.volume());
			fireEvent.keyDown(bar.volume(), { key: "ArrowRight" });
			expect(bar.onVolumeChange).toHaveBeenCalledExactlyOnceWith(101);
		});

		it("lets the volume go up to 150%", () => {
			const bar = renderSeekBar();
			expect(bar.volume()).toHaveAttribute("aria-valuemax", "150");
			tabTo(bar.volume());
			fireEvent.keyDown(bar.volume(), { key: "End" });
			expect(bar.onVolumeChange).toHaveBeenLastCalledWith(150);
		});

		it("leaves the arrows to the player after a click on the volume", () => {
			const bar = renderSeekBar();
			const onWindowKey = vi.fn();
			window.addEventListener("keydown", onWindowKey);
			try {
				clickThumb(bar.volume());
				expect(bar.volume()).toHaveFocus();
				fireEvent.keyDown(bar.volume(), { key: "ArrowRight" });
				expect(onWindowKey).toHaveBeenCalledTimes(1);
				expect(bar.onVolumeChange).not.toHaveBeenCalled();
			} finally {
				window.removeEventListener("keydown", onWindowKey);
			}
		});

		it("ignores End after a click, so it doesn't jump to the end", () => {
			const bar = renderSeekBar();
			clickThumb(bar.thumb());
			fireEvent.keyDown(bar.thumb(), { key: "End" });
			expect(bar.onSeek).not.toHaveBeenCalled();
			expect(bar.valueNow()).toBe(120);
		});

		it("leaves its keys to the player when focus comes back to it after a click", () => {
			const bar = renderSeekBar();
			clickThumb(bar.thumb());
			giveFocusBack(bar.thumb());
			expect(bar.thumb()).toHaveFocus();
			expect(bar.thumb()).toHaveAttribute("data-focus-source", "pointer");
			fireEvent.keyDown(bar.thumb(), { key: "End" });
			fireEvent.keyDown(bar.thumb(), { key: "ArrowRight" });
			expect(bar.onSeek).not.toHaveBeenCalled();
		});

		it("leaves its keys to the player when focus comes back after a click on the focused bar", () => {
			const bar = renderSeekBar();
			tabTo(bar.thumb());
			clickThumb(bar.thumb());
			expect(bar.thumb()).toHaveAttribute("data-focus-source", "pointer");
			giveFocusBack(bar.thumb());
			expect(bar.thumb()).toHaveAttribute("data-focus-source", "pointer");
		});

		it("keeps its keys when focus comes back to it after Tab", () => {
			const bar = renderSeekBar();
			tabTo(bar.thumb());
			giveFocusBack(bar.thumb());
			expect(bar.thumb()).toHaveAttribute("data-focus-source", "keyboard");
			fireEvent.keyDown(bar.thumb(), { key: "ArrowRight" });
			expect(bar.onSeek).toHaveBeenCalledWith(121);
		});

		it("leaves its keys to the player when focus comes back after Tab was let go", () => {
			const bar = renderSeekBar();
			clickThumb(bar.thumb());
			act(() => {
				fireEvent.keyDown(bar.thumb(), { key: "Tab" });
				screen.getByRole("button", { name: "Stop" }).focus();
				fireEvent.keyUp(document.activeElement!, { key: "Tab" });
			});
			// Focus comes back with no key down, as a screen reader gives it.
			act(() => bar.thumb().focus());
			expect(bar.thumb()).toHaveAttribute("data-focus-source", "pointer");
		});

		it("leaves its keys to the player when focus comes back after another key", () => {
			const bar = renderSeekBar();
			clickThumb(bar.thumb());
			act(() => {
				fireEvent.keyDown(bar.thumb(), { key: "Tab" });
				screen.getByRole("button", { name: "Stop" }).focus();
			});
			giveFocusBack(bar.thumb());
			expect(bar.thumb()).toHaveAttribute("data-focus-source", "pointer");
		});

		it("counts focus after a click as the click's, even with Tab still down", () => {
			const bar = renderSeekBar();
			tabTo(bar.thumb());
			clickThumb(bar.thumb());
			act(() => {
				screen.getByRole("button", { name: "Stop" }).focus();
				bar.thumb().focus();
			});
			expect(bar.thumb()).toHaveAttribute("data-focus-source", "pointer");
		});

		it("takes its keys back once Tab returns to it", () => {
			const bar = renderSeekBar();
			clickThumb(bar.thumb());
			act(() => bar.thumb().blur());
			expect(bar.thumb()).not.toHaveAttribute("data-focus-source");
			tabTo(bar.thumb());
			fireEvent.keyDown(bar.thumb(), { key: "ArrowLeft" });
			expect(bar.onSeek).toHaveBeenCalledWith(119);
		});
	});

	describe("with a pointer", () => {
		it("shows the drag while playback moves on, then seeks once on release", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());

			press(bar.track(), { clientX: 500 });
			fireEvent.pointerMove(bar.track(), { pointerId: 1, clientX: 750 });
			expect(bar.valueNow()).toBe(1350);
			bar.rerender({ position: 130 });
			expect(bar.valueNow()).toBe(1350);
			expect(bar.onSeek).not.toHaveBeenCalled();

			release(bar.track(), { clientX: 750 });
			expect(bar.onSeek).toHaveBeenCalledTimes(1);
			expect(bar.onSeek).toHaveBeenCalledWith(1350);
			expect(bar.valueNow()).toBe(130);
		});

		it("seeks to a spot pressed on the track without a drag", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			press(bar.track(), { clientX: 500 });
			release(bar.track(), { clientX: 500 });
			expect(bar.onSeek).toHaveBeenCalledTimes(1);
			expect(bar.onSeek).toHaveBeenCalledWith(900);
		});

		it("doesn't seek when the thumb is pressed and let go while playback moves on", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			press(bar.thumb(), { clientX: 67 });
			bar.rerender({ position: 121 });
			release(bar.thumb(), { clientX: 67 });
			expect(bar.onSeek).not.toHaveBeenCalled();
			expect(bar.valueNow()).toBe(121);
		});

		it("drops the drag without seeking when the touch is canceled", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			press(bar.track(), { clientX: 500 });
			fireEvent.pointerCancel(bar.track(), { pointerId: 1 });
			expect(bar.onSeek).not.toHaveBeenCalled();
			expect(bar.valueNow()).toBe(120);
		});

		it("ignores buttons other than the primary one", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			press(bar.track(), { clientX: 500, button: 2 });
			release(bar.track(), { clientX: 500, button: 2 });
			expect(bar.onSeek).not.toHaveBeenCalled();
			expect(bar.valueNow()).toBe(120);
		});

		it("ignores a Control-click, which opens the context menu on a Mac", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			press(bar.track(), { clientX: 500, ctrlKey: true });
			release(bar.track(), { clientX: 500, ctrlKey: true });
			expect(bar.onSeek).not.toHaveBeenCalled();
			expect(bar.valueNow()).toBe(120);
		});

		it("takes a Control-click on Linux and Windows, where it opens no menu", () => {
			for (const os of ["linux", "windows"] as const) {
				vi.mocked(osPlatform).mockReturnValue(os);
				onTestFinished(() => void vi.mocked(osPlatform).mockReset());
				const bar = renderSeekBar();
				withWidth(bar.root());
				press(bar.track(), { clientX: 500, ctrlKey: true });
				release(bar.track(), { clientX: 500, ctrlKey: true });
				expect(bar.onSeek).toHaveBeenCalledWith(900);
				cleanup();
			}
		});

		it("takes a touch with Control held, as from a keyboard on an iPad", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			const touch = { pointerType: "touch", ctrlKey: true };
			press(bar.track(), { ...touch, clientX: 500 });
			release(bar.track(), { ...touch, clientX: 500 });
			expect(bar.onSeek).toHaveBeenCalledWith(900);
		});

		it("follows only the first finger on the bar", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			const touch = { pointerType: "touch" };
			press(bar.track(), { ...touch, clientX: 500 });
			press(bar.track(), { ...touch, pointerId: 2, isPrimary: false, clientX: 100 });
			fireEvent.pointerMove(bar.track(), { ...touch, pointerId: 1, clientX: 750 });
			release(bar.track(), { ...touch, clientX: 750 });
			expect(bar.onSeek).toHaveBeenCalledTimes(1);
			expect(bar.onSeek).toHaveBeenCalledWith(1350);

			// The second finger was never pressing the bar, so it doesn't seek
			// once the first one lets go.
			fireEvent.pointerMove(bar.track(), { ...touch, pointerId: 2, clientX: 250 });
			release(bar.track(), { ...touch, pointerId: 2, clientX: 250 });
			expect(bar.onSeek).toHaveBeenCalledTimes(1);
		});

		it("keeps the first finger's drag when a second finger taps the bar", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			const touch = { pointerType: "touch" };
			press(bar.track(), { ...touch, clientX: 500 });
			press(bar.track(), { ...touch, pointerId: 2, isPrimary: false, clientX: 100 });
			release(bar.track(), { ...touch, pointerId: 2, clientX: 100 });
			expect(bar.onSeek).not.toHaveBeenCalled();
			expect(bar.valueNow()).toBe(900);

			fireEvent.pointerMove(bar.track(), { ...touch, pointerId: 1, clientX: 750 });
			expect(bar.onSeek).not.toHaveBeenCalled();
			release(bar.track(), { ...touch, clientX: 750 });
			expect(bar.onSeek).toHaveBeenCalledTimes(1);
			expect(bar.onSeek).toHaveBeenCalledWith(1350);
		});

		it("takes a tap while a thumb rests elsewhere on the screen", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			// The resting thumb is the primary pointer, so the tap isn't.
			const tap = { pointerType: "touch", pointerId: 2, isPrimary: false, clientX: 250 };
			press(bar.track(), tap);
			release(bar.track(), tap);
			expect(bar.onSeek).toHaveBeenCalledWith(450);
		});

		it("ignores a pen while a finger is down, though both are primary", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			press(bar.track(), { pointerType: "touch", clientX: 500 });
			const pen = { pointerType: "pen", pointerId: 2 };
			press(bar.track(), { ...pen, clientX: 100 });
			fireEvent.pointerMove(bar.track(), { ...pen, clientX: 200 });
			release(bar.track(), { ...pen, clientX: 200 });
			expect(bar.onSeek).not.toHaveBeenCalled();
			release(bar.track(), { pointerType: "touch", clientX: 500 });
			expect(bar.onSeek).toHaveBeenCalledWith(900);
		});

		it("takes a new press when the last one's release never arrived", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			const touch = { pointerType: "touch" };
			press(bar.track(), { ...touch, clientX: 500 });
			// The capture went away with no release, as when its element is removed.
			captured.delete(1);
			press(bar.track(), { ...touch, pointerId: 3, clientX: 250 });
			release(bar.track(), { ...touch, pointerId: 3, clientX: 250 });
			expect(bar.onSeek).toHaveBeenCalledTimes(1);
			expect(bar.onSeek).toHaveBeenCalledWith(450);
		});

		it("drops a drag when the stream changes under it", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			press(bar.track(), { clientX: 500 });
			bar.rerender({ currentUrl: "http://example.com/next.mkv", position: 5 });
			expect(bar.valueNow()).toBe(5);
			fireEvent.pointerMove(bar.track(), { pointerId: 1, clientX: 750 });
			expect(bar.valueNow()).toBe(5);
			release(bar.track(), { clientX: 750 });
			expect(bar.onSeek).not.toHaveBeenCalled();
			// The release ended the dropped drag, so the arrows seek again once
			// Tab brings focus back. The press left it on the thumb.
			act(() => screen.getByRole("button", { name: "Stop" }).focus());
			tabTo(bar.thumb());
			fireEvent.keyDown(bar.thumb(), { key: "ArrowRight" });
			expect(bar.onSeek).toHaveBeenCalledWith(6);
		});

		it("starts clean when the bar comes back after going away mid-drag", () => {
			const bar = renderSeekBar();
			withWidth(bar.root());
			press(bar.track(), { clientX: 500 });
			// A stream that loses its duration hides the bar, so no release arrives.
			bar.rerender({ duration: 0 });
			expect(screen.queryByRole("slider", { name: "Seek" })).toBeNull();
			bar.rerender({ position: 200 });
			expect(bar.valueNow()).toBe(200);
			// No drag is left over, so the arrows seek straight away.
			tabTo(bar.thumb());
			fireEvent.keyDown(bar.thumb(), { key: "ArrowRight" });
			expect(bar.onSeek).toHaveBeenCalledWith(201);
		});

		it("says when a press starts and when it's let go or cancelled", () => {
			const onHold = vi.fn();
			const bar = renderSeekBar({}, onHold);
			withWidth(bar.root());
			press(bar.track(), { clientX: 500 });
			expect(onHold.mock.calls).toEqual([[true]]);
			fireEvent.pointerMove(bar.track(), { pointerId: 1, clientX: 750 });
			release(bar.track(), { clientX: 750 });
			expect(onHold.mock.calls).toEqual([[true], [false]]);

			press(bar.track(), { pointerType: "touch", clientX: 500 });
			fireEvent.pointerCancel(bar.track(), { pointerId: 1, pointerType: "touch" });
			expect(onHold.mock.calls).toEqual([[true], [false], [true], [false]]);
		});

		it("keeps a press going when only the stream changes under it", () => {
			const onHold = vi.fn();
			const bar = renderSeekBar({}, onHold);
			press(bar.track(), { clientX: 500 });
			bar.rerender({ currentUrl: "http://example.com/next.mkv" });
			expect(onHold.mock.calls).toEqual([[true]]);
			release(bar.track(), { clientX: 500 });
			expect(onHold.mock.calls).toEqual([[true], [false]]);
		});

		it("says when the volume is pressed and when it's let go or cancelled", () => {
			const onHold = vi.fn();
			renderSeekBar({}, onHold);
			const volume = screen.getByRole("slider", { name: "Volume" });
			press(volume);
			expect(onHold.mock.calls).toEqual([[true]]);
			release(volume);
			expect(onHold.mock.calls).toEqual([[true], [false]]);

			press(volume, { pointerType: "touch" });
			fireEvent.lostPointerCapture(volume, { pointerId: 1 });
			expect(onHold.mock.calls).toEqual([[true], [false], [true], [false]]);
		});

		it("ends a press when the bar goes away under it", () => {
			const onHold = vi.fn();
			const bar = renderSeekBar({}, onHold);
			press(bar.track(), { clientX: 500 });
			bar.rerender({ duration: 0 });
			expect(onHold.mock.calls).toEqual([[true], [false]]);
			// Nothing pressed the bar that comes back, so nothing ends.
			bar.rerender({ duration: 1800 });
			expect(onHold).toHaveBeenCalledTimes(2);

			// The whole bar goes away when the player stops showing it.
			press(bar.track(), { clientX: 500 });
			bar.unmount();
			expect(onHold.mock.calls).toEqual([[true], [false], [true], [false]]);
		});
	});

	describe("time over the pointer", () => {
		/** A bar 1000px wide, 100px from the left, so clientX 350 is a quarter of the way. */
		const renderWideBar = (overrides: Partial<PlayerState> = {}) => {
			const bar = renderSeekBar(overrides);
			withWidth(bar.root(), 100);
			withWidth(bar.wrapper(), 100);
			return bar;
		};
		const move = (target: Element, clientX: number, init: PointerEventInit = {}) =>
			fireEvent.pointerMove(target, { pointerId: 1, clientX, ...init });

		it("shows the time under a mouse over the bar until it leaves", () => {
			const bar = renderWideBar();
			expect(bar.pointerTime()).toBeNull();

			move(bar.track(), 350);
			const time = bar.pointerTime()!;
			expect(time).toHaveTextContent("7:30");
			// The thumb already tells screen readers the position.
			expect(time).toHaveAttribute("aria-hidden", "true");
			expect(time.style.left).toBe("25%");
			// Centered on the pointer unless that would take it past an end.
			expect(time.style.translate).toBe("clamp(-25cqw, -50%, -100% + 75cqw)");

			move(bar.track(), 600);
			expect(bar.pointerTime()).toHaveTextContent("15:00");
			expect(bar.pointerTime()!.style.left).toBe("50%");

			fireEvent.pointerLeave(bar.wrapper(), { pointerId: 1 });
			expect(bar.pointerTime()).toBeNull();
		});

		it("draws the time in the event that moved the pointer", () => {
			const bar = renderWideBar();
			// Outside act(), React would render the move in a later task.
			const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
			const inAct = env.IS_REACT_ACT_ENVIRONMENT;
			env.IS_REACT_ACT_ENVIRONMENT = false;
			onTestFinished(() => void (env.IS_REACT_ACT_ENVIRONMENT = inAct));

			bar.track().dispatchEvent(
				new PointerEvent("pointermove", { bubbles: true, pointerId: 1, clientX: 350 })
			);
			expect(bar.pointerTime()).toHaveTextContent("7:30");
		});

		it("shows the whole second a press there seeks to", () => {
			// A quarter of the way is 450.5 seconds, which the slider rounds up.
			const bar = renderWideBar({ duration: 1802 });
			move(bar.track(), 350);
			expect(bar.pointerTime()).toHaveTextContent("7:31");
			press(bar.track(), { clientX: 350 });
			release(bar.track(), { clientX: 350 });
			expect(bar.onSeek).toHaveBeenCalledWith(451);
		});

		it("stops at the ends while a drag goes past them, and keeps the time inside the bar", () => {
			// The last whole second rounds up past the end, where the slider stops.
			const bar = renderWideBar({ duration: 1800.6 });
			press(bar.track(), { clientX: 600 });

			move(bar.track(), 20);
			expect(bar.pointerTime()).toHaveTextContent("0:00");
			expect(bar.pointerTime()!.style.left).toBe("0%");
			expect(bar.pointerTime()!.style.translate).toBe("clamp(0cqw, -50%, -100% + 100cqw)");

			move(bar.track(), 1300);
			expect(bar.pointerTime()).toHaveTextContent("30:00");
			expect(bar.pointerTime()!.style.left).toBe("100%");
			expect(bar.pointerTime()!.style.translate).toBe("clamp(-100cqw, -50%, -100% + 0cqw)");

			release(bar.track(), { clientX: 1300 });
			expect(bar.onSeek).toHaveBeenCalledWith(1800.6);
		});

		it("follows only the finger pressing the bar, and goes when it lifts", () => {
			const bar = renderWideBar();
			const touch = { pointerType: "touch" };
			press(bar.track(), { ...touch, clientX: 600 });
			move(bar.track(), 350, touch);
			expect(bar.pointerTime()).toHaveTextContent("7:30");

			// A second finger on the bar neither moves the time nor takes it away.
			const second = { ...touch, pointerId: 2, isPrimary: false };
			press(bar.track(), { ...second, clientX: 850 });
			move(bar.track(), 850, second);
			release(bar.track(), { ...second, clientX: 850 });
			fireEvent.pointerLeave(bar.wrapper(), second);
			expect(bar.pointerTime()).toHaveTextContent("7:30");

			// A touch leaves the bar as it lifts.
			release(bar.track(), { ...touch, clientX: 350 });
			fireEvent.pointerLeave(bar.wrapper(), { ...touch, pointerId: 1 });
			expect(bar.pointerTime()).toBeNull();
		});

		it("goes when the stream changes or the bar goes away under the pointer", () => {
			const bar = renderWideBar();
			move(bar.track(), 350);
			// No leave arrives from a bar that's gone.
			bar.rerender({ duration: 0 });
			bar.rerender({ duration: 1800 });
			expect(bar.pointerTime()).toBeNull();

			withWidth(bar.wrapper(), 100);
			move(bar.track(), 350);
			expect(bar.pointerTime()).toHaveTextContent("7:30");
			bar.rerender({ currentUrl: "http://example.com/next.mkv" });
			expect(bar.pointerTime()).toBeNull();
		});
	});
});

describe("Controls picture in picture on the bar", () => {
	afterEach(cleanup);

	it("moves the video out and back, and is blue while it's out", () => {
		const onPip = vi.fn();
		const view = renderControls({ onPip });
		const out = screen.getByRole("button", { name: "Picture in picture" });
		expect(out).not.toHaveClass("text-blue-400");
		expect(out).toHaveAttribute("title", "Picture in picture");
		fireEvent.click(out);
		expect(onPip).toHaveBeenCalledTimes(1);
		view.rerender({ pipActive: true });
		expect(screen.getByRole("button", { name: "Exit picture in picture" })).toHaveClass(
			"text-blue-400"
		);
	});

	it("is left out where there's none", () => {
		renderControls();
		expect(screen.queryByRole("button", { name: /picture in picture/i })).toBeNull();
	});
});
