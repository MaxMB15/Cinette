// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import {
	Play,
	Pause,
	Square,
	Volume2,
	VolumeX,
	Maximize,
	Minimize2,
	Info,
	SkipBack,
	SkipForward,
	Captions,
	Layers,
	Keyboard,
	Check,
	AudioLines,
	AudioWaveform,
	ChevronLeft,
	Ellipsis,
	ListVideo,
	PictureInPicture2,
	type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Slider } from "@/components/ui/slider";
import { cn } from "@/lib/utils";
import { formatTime } from "@/lib/format";
import { leaveSliderKeysToPlayer } from "@/lib/hotkeys";
import { describeSource } from "@/lib/sources";
import type { Track } from "@/lib/destination";
import type { PlayerState } from "@/lib/types";
import { LEVELING_CHOICES, levelingLabel } from "@/lib/playback-options";
import type { Leveling, SkipIntervals } from "@/lib/player-prefs";
import { useState, useEffect, useRef, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useChanged } from "@/hooks/useChanged";
import { CenterControls } from "./CenterControls";
import { SkipIcon } from "./SkipIcon";

interface ControlsProps {
	state: PlayerState;
	visible: boolean;
	isFullscreen?: boolean;
	onPlay: () => void;
	/** Leave out where playback can't pause, as on some TVs: there's no
	 *  Pause button then. */
	onPause?: () => void;
	onStop: () => void;
	onSeek: (position: number) => void;
	/** Called with true when the controls have to stay up, while a pointer
	 *  presses the seek bar or the volume or a menu is open, and with false
	 *  once that's over, even if the controls go away first. */
	onHold?: (held: boolean) => void;
	/** Leave out, with `onToggleMute`, where the volume can't be set: there's
	 *  no volume control then. */
	onVolumeChange?: (volume: number) => void;
	/** The top of the volume slider. mpv goes to 150; a TV to 100. */
	maxVolume?: number;
	onToggleMute?: () => void;
	onFullscreen?: () => void;
	/** Moves the video into a small window over other apps, or back. */
	onPip?: () => void;
	pipActive?: boolean;
	onInfo?: () => void;
	onPrevEpisode?: () => void;
	onNextEpisode?: () => void;
	autoplay?: boolean;
	onAutoplayChange?: (v: boolean) => void;
	onSubtitles?: () => void;
	hasSubtitles?: boolean;
	/** All stream URLs for the current item; the switcher shows when there are 2+. */
	sources?: string[];
	currentSource?: string | null;
	onSelectSource?: (url: string) => void;
	/** The audio tracks to pick from; the picker shows when there are 2+. */
	audioTracks?: Track[];
	audioId?: string | null;
	onSelectAudio?: (id: string) => void;
	/** How the volume is evened out. The picker shows with `onSelectLeveling`. */
	leveling?: Leveling;
	onSelectLeveling?: (mode: Leveling) => void;
	onShortcuts?: () => void;
	/** False on phones and tablets, where the hardware buttons set the volume. */
	showVolumeSlider?: boolean;
	/** Optional download control rendered in the right cluster. */
	downloadSlot?: React.ReactNode;
	/** Optional control for sending the item to a TV, before the download one. */
	castSlot?: React.ReactNode;
	/** How far the skip buttons jump. Leave out when the stream can't seek. */
	skip?: SkipIntervals;
	onSkip?: (seconds: number) => void;
	/**
	 * Phones and tablets. Play and pause and the skip buttons move to a row in
	 * the middle of the video. On a phone held upright, what's used less goes in
	 * a More menu, so the bottom bar fits on one line. On its side there's room
	 * for every button but little height, so the bar is lower there and the
	 * times go beside the seek bar.
	 */
	touchLayout?: boolean;
	/**
	 * Leaves out play, pause and skip while the stream is opening or has
	 * failed, when they have nothing to act on. On touch layouts that empties
	 * the middle row, and on desktop it takes them out of the bar.
	 */
	hideCenterControls?: boolean;
}

interface ChoiceList {
	id: "source" | "audio" | "leveling";
	/** The button's name and the list's heading. */
	label: string;
	icon: LucideIcon;
	choices: { key: string; title: React.ReactNode; detail?: string | null }[];
	/** The choice in use, which is checked. */
	current?: string | null;
	/** The choice in use in a few words, for its row in the More menu. */
	value?: string;
	/** Called with a choice other than the one in use. */
	onPick: (key: string) => void;
}

interface OpenProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

const ITEM = cn("text-white hover:bg-white/10 focus-visible:bg-white/10 pointer-coarse:min-h-11");

/** A button's size on the touch bar, where seven fit on the smallest phone. */
const TOUCH_BUTTON = cn("h-11 w-10 min-[360px]:w-11");

/** The width from which every button fits on the touch bar, which any phone
 *  on its side has. */
const WIDE_TOUCH = 640;

const onResize = (changed: () => void) => {
	window.addEventListener("resize", changed);
	return () => window.removeEventListener("resize", changed);
};
const isWide = () => window.innerWidth >= WIDE_TOUCH;

/** The choices of a list, with the one in use checked. */
const Choices = ({ choices, current, onPick }: ChoiceList) =>
	choices.map(({ key, title, detail }) => {
		const active = key === current;
		return (
			<MenuItem
				key={key}
				checked={active}
				onSelect={() => {
					if (!active) onPick(key);
				}}
				className={cn(ITEM, active && "bg-white/10")}
			>
				<span className="w-3.5 shrink-0">
					{active && <Check className="h-3.5 w-3.5 text-blue-400" />}
				</span>
				<span className="min-w-0 flex-1">
					<span className="block text-xs font-medium pointer-coarse:text-sm">
						{title}
					</span>
					{detail && (
						<span className="block truncate text-[10px] text-white/50 pointer-coarse:text-xs">
							{detail}
						</span>
					)}
				</span>
			</MenuItem>
		);
	});

/** A button on the bar that opens a list to pick one of, as the sources. */
const ChoiceMenu = ({
	list,
	className,
	...menu
}: OpenProps & { list: ChoiceList; className?: string }) => (
	<Menu
		{...menu}
		trigger={(props) => (
			<Button
				{...props}
				variant="ghost"
				size="icon"
				className={cn(className, menu.open && "bg-white/20")}
				aria-label={list.label}
				title={list.label}
			>
				<list.icon className="h-5 w-5" />
			</Button>
		)}
		className="bottom-full right-0 mb-2 w-60 max-h-72 border border-white/10 bg-black/90 backdrop-blur-xs"
	>
		<p className="px-2.5 pt-1.5 pb-1 text-[10px] font-medium uppercase tracking-wide text-white/40">
			{list.label}
		</p>
		<Choices {...list} />
	</Menu>
);

interface MoreRow {
	label: string;
	icon: LucideIcon;
	value?: string;
	onSelect: () => void;
}

/**
 * The last button of a narrow touch bar, for what's used less. A list, such
 * as the sources, takes the menu's place when its row is picked.
 */
const MoreMenu = ({
	rows,
	list,
	onBack,
	...menu
}: OpenProps & {
	rows: MoreRow[];
	/** The list that's open instead of the rows. */
	list?: ChoiceList;
	onBack: () => void;
}) => (
	<Menu
		{...menu}
		view={list?.id}
		trigger={(props) => (
			<Button
				{...props}
				variant="ghost"
				size="icon"
				className={cn(
					TOUCH_BUTTON,
					"text-white hover:bg-white/20",
					menu.open && "bg-white/20"
				)}
				aria-label="More"
			>
				<Ellipsis className="h-5 w-5" />
			</Button>
		)}
		className="bottom-full right-0 mb-2 w-62 max-h-[min(18rem,60dvh)] rounded-2xl border border-border bg-card p-2"
	>
		{list ? (
			<>
				<MenuItem onSelect={onBack} className={cn(ITEM, "text-sm font-medium")}>
					<ChevronLeft className="h-5 w-5 text-white/60" aria-hidden />
					<span>
						<span className="sr-only">Back from</span> {list.label}
					</span>
				</MenuItem>
				<Choices {...list} />
			</>
		) : (
			rows.map(({ label, icon: Icon, value, onSelect }) => (
				<MenuItem
					key={label}
					onSelect={onSelect}
					className={cn(ITEM, "min-h-12 gap-3 text-sm font-medium")}
				>
					<Icon className="h-5 w-5 shrink-0 text-white/60" aria-hidden />
					<span className="flex-1">{label}</span>
					<span className="truncate font-normal text-white/60">{value}</span>
				</MenuItem>
			))
		)}
	</Menu>
);

export const Controls = ({
	state,
	visible,
	isFullscreen,
	onPlay,
	onPause,
	onStop,
	onSeek,
	onHold,
	onVolumeChange,
	onToggleMute,
	onFullscreen,
	onPip,
	pipActive = false,
	onInfo,
	onPrevEpisode,
	onNextEpisode,
	autoplay,
	onAutoplayChange,
	onSubtitles,
	hasSubtitles,
	sources,
	currentSource,
	onSelectSource,
	audioTracks,
	audioId,
	onSelectAudio,
	leveling = "off",
	onSelectLeveling,
	onShortcuts,
	showVolumeSlider = true,
	maxVolume = 150,
	downloadSlot,
	castSlot,
	skip,
	onSkip,
	touchLayout = false,
	hideCenterControls = false,
}: ControlsProps) => {
	// Set while a pointer presses the seek bar. `pointerId` is that pointer,
	// so another finger's release doesn't end the press. `to` is where a drag
	// has moved the bar, and the seek happens on release. A press that doesn't
	// move the bar doesn't seek. `dropped` is set when the stream changes
	// mid-drag.
	const pressRef = useRef<{ pointerId: number; to: number | null; dropped: boolean } | null>(
		null
	);
	// Where the bar shows during a drag. Playback carries on underneath.
	const [dragPos, setDragPos] = useState<number | null>(null);
	// The pointer over the seek bar, as a fraction of its width.
	const [pointerAt, setPointerAt] = useState<number | null>(null);
	const wideTouch = useSyncExternalStore(onResize, isWide) && touchLayout;
	const hasMore = touchLayout && !wideTouch;
	// The menu that's open. The lists open inside More where that's there.
	const [openMenu, setOpenMenu] = useState<"more" | ChoiceList["id"] | null>(null);
	// Whether a pointer presses the seek bar or the volume.
	const [pressed, setPressed] = useState(false);
	const hasSourceChoice = !!onSelectSource && (sources?.length ?? 0) > 1;
	const hasAudioChoice = !!onSelectAudio && (audioTracks?.length ?? 0) > 1;

	// Hiding the controls closes the menu with them, and so does turning the
	// phone, which takes its button away.
	const turned = useChanged(hasMore);
	if ((!visible || turned) && openMenu) setOpenMenu(null);
	const held = openMenu !== null || pressed;
	useEffect(() => {
		if (!held || !onHold) return;
		onHold(true);
		return () => onHold(false);
	}, [held, onHold]);

	const hasDuration = state.duration > 0;
	// A new stream starts from its own position, and a drag that began on the
	// last one doesn't seek it. When the bar goes away mid-drag, its release
	// never arrives, and when it goes away under the pointer, neither does the
	// pointer leaving it.
	const urlChanged = useChanged(state.currentUrl);
	const durationChanged = useChanged(hasDuration);
	if (urlChanged || durationChanged) {
		setDragPos(null);
		setPointerAt(null);
		// A press gets no release when its bar goes away, so it ends here.
		if (!hasDuration) setPressed(false);
	}
	useEffect(() => {
		const press = pressRef.current;
		if (press) pressRef.current = hasDuration ? { ...press, to: null, dropped: true } : null;
	}, [state.currentUrl, hasDuration]);

	// The slider only passes on a press it follows.
	const startPress = (e: React.PointerEvent) => {
		pressRef.current = { pointerId: e.pointerId, to: null, dropped: false };
		setPressed(true);
	};
	const endPress = (e: React.PointerEvent, seek: boolean) => {
		const press = pressRef.current;
		if (press?.pointerId !== e.pointerId) return;
		pressRef.current = null;
		setDragPos(null);
		setPressed(false);
		if (seek && press && !press.dropped && press.to !== null) onSeek(press.to);
	};
	// The arrow keys move the bar too, and those seek straight away.
	const handleSeekChange = (position: number) => {
		const press = pressRef.current;
		if (!press) onSeek(position);
		else if (!press.dropped) {
			press.to = position;
			setDragPos(position);
		}
	};

	const shownPos = dragPos ?? state.position;

	// The time over the pointer follows a mouse or trackpad over the bar, and a
	// finger or pen dragging it. While one pointer presses the bar, others
	// don't move it.
	const isOtherPointer = (e: React.PointerEvent): boolean => {
		const press = pressRef.current;
		return press !== null && press.pointerId !== e.pointerId;
	};
	const trackPointer = (e: React.PointerEvent<HTMLElement>) => {
		if (isOtherPointer(e)) return;
		const { left, width } = e.currentTarget.getBoundingClientRect();
		const at = Math.min(Math.max((e.clientX - left) / width, 0), 1);
		// React renders a pointer move in a later task, which can paint the
		// time a frame behind the pointer. Rendering it now keeps them together.
		flushSync(() => setPointerAt(at));
	};
	const leaveBar = (e: React.PointerEvent) => {
		if (!isOtherPointer(e)) setPointerAt(null);
	};
	// The slider maps the bar's width onto the duration, then rounds to its
	// whole-second steps without passing the end, so this is where a press
	// that far along the bar seeks to.
	const timeAt = (fraction: number): number =>
		Math.min(Math.round(fraction * state.duration), state.duration);

	const paused = state.isPaused || !state.isPlaying;
	const skipButtons = skip && onSkip ? { skip, onSkip } : null;
	const playbackInBar = !touchLayout && !hideCenterControls;
	const muted = state.volume === 0;
	const toggleMute = onVolumeChange && (onToggleMute ?? (() => onVolumeChange(muted ? 100 : 0)));
	// Only series have the episode buttons, and autoplay is for those.
	const toggleAutoplay =
		onAutoplayChange && (onPrevEpisode || onNextEpisode)
			? () => onAutoplayChange(!autoplay)
			: undefined;

	const lists: ChoiceList[] = [];
	if (hasSourceChoice)
		lists.push({
			id: "source",
			label: "Source",
			icon: Layers,
			choices: sources!.map((url, idx) => ({
				key: url,
				title: (
					<>
						Source {idx + 1}
						{idx === 0 && <span className="text-white/40 font-normal"> (default)</span>}
					</>
				),
				detail: describeSource(url),
			})),
			current: currentSource,
			value: `${
				Math.max(
					sources!.findIndex((url) => url === currentSource),
					0
				) + 1
			} of ${sources!.length}`,
			onPick: onSelectSource!,
		});
	if (hasAudioChoice)
		lists.push({
			id: "audio",
			label: "Audio",
			icon: AudioLines,
			choices: audioTracks!.map((track) => ({
				key: track.id,
				title: track.label,
				detail: track.language,
			})),
			current: audioId,
			value: audioTracks!.find((track) => track.id === audioId)?.label,
			onPick: onSelectAudio!,
		});
	if (onSelectLeveling)
		lists.push({
			id: "leveling",
			label: "Volume leveling",
			icon: AudioWaveform,
			choices: LEVELING_CHOICES.map(({ value, label, detail }) => ({
				key: value,
				title: label,
				detail,
			})),
			current: leveling,
			value: levelingLabel(leveling),
			onPick: (key) => onSelectLeveling(key as Leveling),
		});

	// The hardware buttons set the volume where there's no slider, so there
	// the sound is only turned off and on, from the More menu.
	const soundInMenu = hasMore && !showVolumeSlider;
	const moreRows: MoreRow[] = hasMore
		? lists.map(({ id, label, icon, value }) => ({
				label,
				icon,
				value,
				onSelect: () => setOpenMenu(id),
			}))
		: [];
	if (hasMore && toggleAutoplay)
		moreRows.push({
			label: "Autoplay",
			icon: ListVideo,
			value: autoplay ? "On" : "Off",
			onSelect: toggleAutoplay,
		});
	const pipLabel = pipActive ? "Exit picture in picture" : "Picture in picture";
	if (hasMore && onPip)
		moreRows.push({ label: pipLabel, icon: PictureInPicture2, onSelect: onPip });
	if (soundInMenu && toggleMute)
		moreRows.push({
			label: "Sound",
			icon: muted ? VolumeX : Volume2,
			value: muted ? "Off" : "On",
			onSelect: toggleMute,
		});
	const barButton = cn("text-white hover:bg-white/20", touchLayout && TOUCH_BUTTON);

	return (
		<>
			{touchLayout && (
				<CenterControls
					visible={visible}
					paused={paused}
					onPlay={onPlay}
					onPause={onPause}
					skip={skip}
					onSkip={onSkip}
					hideButtons={hideCenterControls}
				/>
			)}
			<div
				className={cn(
					"absolute bottom-0 left-0 right-0 bg-linear-to-t from-black/80 to-transparent p-4 pt-12 pb-[calc(1rem+env(safe-area-inset-bottom))] pl-[calc(1rem+env(safe-area-inset-left))] pr-[calc(1rem+env(safe-area-inset-right))] transition-opacity duration-300",
					// Nothing sits in the middle, where the home indicator is, so the
					// bar doesn't need its inset. iOS 26 can also still report the
					// taller one of an upright phone after it turns.
					wideTouch && "pt-8 pb-2",
					visible ? "opacity-100" : "opacity-0 pointer-events-none"
				)}
			>
				{state.duration > 0 && (
					<div
						className={cn(
							"grid gap-y-1 text-xs text-white/60 tabular-nums",
							wideTouch
								? "mb-1 grid-cols-[auto_1fr_auto] items-center gap-x-3"
								: "mb-3 grid-cols-2"
						)}
					>
						{/* The release is handled here, after the slider's own handlers. */}
						<div
							className={cn(
								"@container relative",
								wideTouch ? "col-start-2 row-start-1" : "col-span-2"
							)}
							onPointerMove={trackPointer}
							onPointerLeave={leaveBar}
							onPointerUp={(e) => endPress(e, true)}
							// A canceled touch doesn't seek.
							onPointerCancel={(e) => endPress(e, false)}
						>
							<Slider
								value={shownPos}
								min={0}
								max={state.duration}
								step={1}
								onPointerDown={startPress}
								onValueChange={handleSeekChange}
								onKeyDown={leaveSliderKeysToPlayer}
								aria-label="Seek"
								aria-valuetext={`${formatTime(shownPos)} of ${formatTime(state.duration)}`}
							/>
							{pointerAt !== null && (
								<div
									aria-hidden
									className="pointer-events-none absolute bottom-full mb-3 rounded bg-black/90 px-2 py-1 text-xs font-medium text-white tabular-nums"
									// Centered over the pointer, and kept inside the bar
									// near its ends. `cqw` is a hundredth of the bar's
									// width, and a percentage in `translate` is the
									// label's own width.
									style={{
										left: `${pointerAt * 100}%`,
										translate: `clamp(${-pointerAt * 100}cqw, -50%, ${(1 - pointerAt) * 100}cqw - 100%)`,
									}}
								>
									{formatTime(timeAt(pointerAt))}
								</div>
							)}
						</div>
						<span>{formatTime(shownPos)}</span>
						<span className="text-right">{formatTime(state.duration)}</span>
					</div>
				)}

				{/* The controls keep their size. When they don't fit, as in a narrow
				    window, the rest go on to another line, which ends at the right
				    like the first. */}
				<div
					className={cn(
						"flex flex-wrap items-center justify-end",
						!touchLayout && "gap-2"
					)}
				>
					{/* Info button — leftmost */}
					{onInfo && (
						<Button
							variant="ghost"
							size="icon"
							className={barButton}
							onClick={onInfo}
							aria-label="Channel info"
						>
							<Info className="h-5 w-5" />
						</Button>
					)}

					{onInfo && !touchLayout && (
						<div className="w-px h-4 bg-white/20 mx-0.5 shrink-0" />
					)}

					{/* Playback controls. The touch layout has them in the middle of the
					    video, and neither layout shows them while the stream can't play. */}
					{playbackInBar && skipButtons && (
						<Button
							variant="ghost"
							size="icon"
							onClick={() => skipButtons.onSkip(-skipButtons.skip.back)}
							className={barButton}
							aria-label={`Skip back ${skipButtons.skip.back} seconds`}
							title={`Skip back ${skipButtons.skip.back} seconds`}
						>
							<SkipIcon
								direction="back"
								seconds={skipButtons.skip.back}
								className="h-6 w-6"
								labelClassName="text-[8px]"
							/>
						</Button>
					)}

					{playbackInBar &&
						(paused ? (
							<Button
								variant="ghost"
								size="icon"
								onClick={onPlay}
								className={barButton}
								aria-label="Play"
							>
								<Play className="h-5 w-5" />
							</Button>
						) : (
							onPause && (
								<Button
									variant="ghost"
									size="icon"
									onClick={onPause}
									className={barButton}
									aria-label="Pause"
								>
									<Pause className="h-5 w-5" />
								</Button>
							)
						))}

					{playbackInBar && skipButtons && (
						<Button
							variant="ghost"
							size="icon"
							onClick={() => skipButtons.onSkip(skipButtons.skip.forward)}
							className={barButton}
							aria-label={`Skip forward ${skipButtons.skip.forward} seconds`}
							title={`Skip forward ${skipButtons.skip.forward} seconds`}
						>
							<SkipIcon
								direction="forward"
								seconds={skipButtons.skip.forward}
								className="h-6 w-6"
								labelClassName="text-[8px]"
							/>
						</Button>
					)}

					<Button
						variant="ghost"
						size="icon"
						onClick={onStop}
						className={barButton}
						aria-label="Stop"
					>
						<Square className="h-4 w-4" />
					</Button>

					{/* Volume */}
					{onVolumeChange && !soundInMenu && (
						<div className="flex items-center gap-2 ml-2">
							<Button
								variant="ghost"
								size="icon"
								onClick={toggleMute}
								className={barButton}
								aria-label={muted ? "Unmute" : "Mute"}
							>
								{muted ? (
									<VolumeX className="h-5 w-5" />
								) : (
									<Volume2 className="h-5 w-5" />
								)}
							</Button>
							{showVolumeSlider && (
								<div className="w-24">
									<Slider
										value={state.volume}
										min={0}
										max={maxVolume}
										step={1}
										onValueChange={onVolumeChange}
										onPointerDown={() => setPressed(true)}
										onPointerUp={() => setPressed(false)}
										// A cancelled touch sends no pointerup.
										onLostPointerCapture={() => setPressed(false)}
										onKeyDown={leaveSliderKeysToPlayer}
										aria-label="Volume"
										aria-valuetext={`${state.volume}%`}
									/>
								</div>
							)}
						</div>
					)}

					<div className="flex-1" />

					{/* Episode navigation — right side */}
					{onPrevEpisode && (
						<Button
							variant="ghost"
							size="icon"
							className={barButton}
							onClick={onPrevEpisode}
							aria-label="Previous episode"
						>
							<SkipBack className="h-5 w-5" />
						</Button>
					)}

					{onNextEpisode && (
						<Button
							variant="ghost"
							size="icon"
							className={barButton}
							onClick={onNextEpisode}
							aria-label="Next episode"
						>
							<SkipForward className="h-5 w-5" />
						</Button>
					)}

					{/* Autoplay toggle, only shown for series. */}
					{toggleAutoplay && !hasMore && (
						<button
							onClick={toggleAutoplay}
							aria-label={autoplay ? "Autoplay on" : "Autoplay off"}
							className={cn(
								"flex items-center gap-1.5 px-1.5 py-1 rounded hover:bg-white/10 transition-colors",
								touchLayout && "h-11 px-2.5"
							)}
						>
							<span
								className={cn(
									"text-[10px] font-medium uppercase tracking-wide",
									autoplay ? "text-white/70" : "text-white/30"
								)}
							>
								Auto
							</span>
							{/* Pill toggle */}
							<div
								className={cn(
									"relative w-7 h-3.5 rounded-full transition-colors duration-200",
									autoplay ? "bg-blue-500" : "bg-white/20"
								)}
							>
								<div
									className={cn(
										"absolute top-0.5 w-2.5 h-2.5 rounded-full bg-white shadow-sm transition-transform duration-200",
										autoplay ? "translate-x-[14px]" : "translate-x-0.5"
									)}
								/>
							</div>
						</button>
					)}

					{!hasMore &&
						lists.map((list) => (
							<ChoiceMenu
								key={list.id}
								list={list}
								className={barButton}
								open={openMenu === list.id}
								onOpenChange={(open) => setOpenMenu(open ? list.id : null)}
							/>
						))}

					{onSubtitles && (
						<Button
							variant="ghost"
							size="icon"
							className={cn(barButton, hasSubtitles && "text-blue-400")}
							onClick={onSubtitles}
							aria-label="Subtitles"
						>
							<Captions className="h-5 w-5" />
						</Button>
					)}

					{castSlot}
					{/* The download button renders nothing where there are no
					    downloads, as on iOS, and then the box takes no room. */}
					{downloadSlot && (
						<div className="flex items-center justify-center h-9 w-9 text-white empty:hidden">
							{downloadSlot}
						</div>
					)}
					{onShortcuts && (
						<Button
							variant="ghost"
							size="icon"
							className={barButton}
							onClick={onShortcuts}
							aria-label="Keyboard shortcuts"
							title="Keyboard shortcuts (?)"
						>
							<Keyboard className="h-5 w-5" />
						</Button>
					)}

					{onPip && !hasMore && (
						<Button
							variant="ghost"
							size="icon"
							className={cn(barButton, pipActive && "text-blue-400")}
							onClick={onPip}
							aria-label={pipLabel}
							title={pipLabel}
						>
							<PictureInPicture2 className="h-5 w-5" />
						</Button>
					)}

					{onFullscreen && (
						<Button
							variant="ghost"
							size="icon"
							className={barButton}
							onClick={onFullscreen}
							aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
						>
							{isFullscreen ? (
								<Minimize2 className="h-5 w-5" />
							) : (
								<Maximize className="h-5 w-5" />
							)}
						</Button>
					)}

					{moreRows.length > 0 && (
						<MoreMenu
							rows={moreRows}
							list={lists.find((list) => list.id === openMenu)}
							open={openMenu !== null}
							// Stryker disable next-line StringLiteral: any name that isn't a list's shows the rows.
							onOpenChange={(open) => setOpenMenu(open ? "more" : null)}
							// Stryker disable next-line StringLiteral: any name that isn't a list's shows the rows.
							onBack={() => setOpenMenu("more")}
						/>
					)}
				</div>
			</div>
		</>
	);
};
