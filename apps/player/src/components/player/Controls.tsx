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
import type { SkipIntervals } from "@/lib/player-prefs";
import { useState, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { useChanged } from "@/hooks/useChanged";
import { useLatestRef } from "@/hooks/useLatestRef";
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
	/** Called with true when a pointer presses the seek bar, and with false
	 *  when that press ends, even if the bar goes away first. */
	onSeekPress?: (pressed: boolean) => void;
	/** Leave out, with `onToggleMute`, where the volume can't be set: there's
	 *  no volume control then. */
	onVolumeChange?: (volume: number) => void;
	/** The top of the volume slider. mpv goes to 150; a TV to 100. */
	maxVolume?: number;
	onToggleMute?: () => void;
	onFullscreen?: () => void;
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
	/** Called on each move of the pointer that the seek bar follows. */
	onSeekMove?: () => void;
	/**
	 * Phones and tablets. Play and pause and the skip buttons move to a row in
	 * the middle of the video, which leaves the bottom bar room for the rest.
	 */
	touchLayout?: boolean;
	/**
	 * Leaves out play, pause and skip while the stream is opening or has
	 * failed, when they have nothing to act on. On touch layouts that empties
	 * the middle row, and on desktop it takes them out of the bar.
	 */
	hideCenterControls?: boolean;
}

interface ChoiceMenuProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** The button's name and the list's heading. */
	label: string;
	icon: LucideIcon;
	choices: { key: string; title: React.ReactNode; detail?: string | null }[];
	/** The choice in use, which is checked. */
	current?: string | null;
	/** Called with a choice other than the one in use. */
	onPick: (key: string) => void;
}

/** A button on the bar that opens a list to pick one of, as the sources. */
const ChoiceMenu = ({
	open,
	onOpenChange,
	label,
	icon: Icon,
	choices,
	current,
	onPick,
}: ChoiceMenuProps) => (
	<Menu
		open={open}
		onOpenChange={onOpenChange}
		trigger={(props) => (
			<Button
				{...props}
				variant="ghost"
				size="icon"
				className={cn("text-white hover:bg-white/20", open && "bg-white/20")}
				aria-label={label}
				title={label}
			>
				<Icon className="h-5 w-5" />
			</Button>
		)}
		className="bottom-full right-0 mb-2 w-60 max-h-72 border border-white/10 bg-black/90 backdrop-blur-xs"
	>
		<p className="px-2.5 pt-1.5 pb-1 text-[10px] font-medium uppercase tracking-wide text-white/40">
			{label}
		</p>
		{choices.map(({ key, title, detail }) => {
			const active = key === current;
			return (
				<MenuItem
					key={key}
					checked={active}
					onSelect={() => {
						if (!active) onPick(key);
					}}
					className={cn(
						"text-white hover:bg-white/10 focus-visible:bg-white/10",
						active && "bg-white/10"
					)}
				>
					<span className="w-3.5 shrink-0">
						{active && <Check className="h-3.5 w-3.5 text-blue-400" />}
					</span>
					<span className="min-w-0 flex-1">
						<span className="block text-xs font-medium">{title}</span>
						{detail && (
							<span className="block truncate text-[10px] text-white/50">
								{detail}
							</span>
						)}
					</span>
				</MenuItem>
			);
		})}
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
	onSeekPress,
	onVolumeChange,
	onToggleMute,
	onFullscreen,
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
	onShortcuts,
	showVolumeSlider = true,
	maxVolume = 150,
	downloadSlot,
	castSlot,
	skip,
	onSkip,
	onSeekMove,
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
	// The source or audio menu, whichever is open.
	const [openMenu, setOpenMenu] = useState<"source" | "audio" | null>(null);
	const hasSourceChoice = !!onSelectSource && (sources?.length ?? 0) > 1;
	const hasAudioChoice = !!onSelectAudio && (audioTracks?.length ?? 0) > 1;

	// Hiding the controls closes the menu with them.
	if (!visible && openMenu) setOpenMenu(null);
	const menuProps = (menu: "source" | "audio") => ({
		open: openMenu === menu,
		onOpenChange: (open: boolean) => setOpenMenu(open ? menu : null),
	});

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
	}
	useEffect(() => {
		const press = pressRef.current;
		if (press) pressRef.current = hasDuration ? { ...press, to: null, dropped: true } : null;
	}, [state.currentUrl, hasDuration]);
	// A press gets no release when its bar goes away, alone or with the rest
	// of the controls, so it ends here.
	const onSeekPressRef = useLatestRef(onSeekPress);
	useEffect(
		() => () => {
			if (pressRef.current) onSeekPressRef.current?.(false);
		},
		[hasDuration, onSeekPressRef]
	);

	// The slider only passes on a press it follows.
	const startPress = (e: React.PointerEvent) => {
		pressRef.current = { pointerId: e.pointerId, to: null, dropped: false };
		onSeekPress?.(true);
	};
	const endPress = (e: React.PointerEvent, seek: boolean) => {
		const press = pressRef.current;
		if (press?.pointerId !== e.pointerId) return;
		pressRef.current = null;
		setDragPos(null);
		onSeekPress?.(false);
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
		onSeekMove?.();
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
					visible ? "opacity-100" : "opacity-0 pointer-events-none"
				)}
			>
				{state.duration > 0 && (
					<div className="mb-3">
						{/* The release is handled here, after the slider's own handlers. */}
						<div
							className="@container relative"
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
						<div className="flex justify-between text-xs text-white/60 mt-1">
							<span>{formatTime(shownPos)}</span>
							<span>{formatTime(state.duration)}</span>
						</div>
					</div>
				)}

				{/* The controls keep their size. When they don't fit, as on a phone
				    in portrait, the rest go on to another line, which ends at the
				    right like the first. */}
				<div className="flex flex-wrap items-center justify-end gap-2">
					{/* Info button — leftmost */}
					{onInfo && (
						<Button
							variant="ghost"
							size="icon"
							className="text-white hover:bg-white/20"
							onClick={onInfo}
							aria-label="Channel info"
						>
							<Info className="h-5 w-5" />
						</Button>
					)}

					{onInfo && <div className="w-px h-4 bg-white/20 mx-0.5 shrink-0" />}

					{/* Playback controls. The touch layout has them in the middle of the
					    video, and neither layout shows them while the stream can't play. */}
					{playbackInBar && skipButtons && (
						<Button
							variant="ghost"
							size="icon"
							onClick={() => skipButtons.onSkip(-skipButtons.skip.back)}
							className="text-white hover:bg-white/20"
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
								className="text-white hover:bg-white/20"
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
									className="text-white hover:bg-white/20"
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
							className="text-white hover:bg-white/20"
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
						className="text-white hover:bg-white/20"
						aria-label="Stop"
					>
						<Square className="h-4 w-4" />
					</Button>

					{/* Volume */}
					{onVolumeChange && (
						<div className="flex items-center gap-2 ml-2">
							<Button
								variant="ghost"
								size="icon"
								onClick={
									onToggleMute ??
									(() => onVolumeChange(state.volume > 0 ? 0 : 100))
								}
								className="text-white hover:bg-white/20"
								aria-label={state.volume === 0 ? "Unmute" : "Mute"}
							>
								{state.volume === 0 ? (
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
							className="text-white hover:bg-white/20"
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
							className="text-white hover:bg-white/20"
							onClick={onNextEpisode}
							aria-label="Next episode"
						>
							<SkipForward className="h-5 w-5" />
						</Button>
					)}

					{/* Autoplay toggle — only shown for series (when episode nav is available) */}
					{onAutoplayChange !== undefined &&
						(onPrevEpisode !== undefined || onNextEpisode !== undefined) && (
							<button
								onClick={() => onAutoplayChange(!autoplay)}
								aria-label={autoplay ? "Autoplay on" : "Autoplay off"}
								className="flex items-center gap-1.5 px-1.5 py-1 rounded hover:bg-white/10 transition-colors"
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

					{hasSourceChoice && (
						<ChoiceMenu
							{...menuProps("source")}
							label="Source"
							icon={Layers}
							choices={sources!.map((url, idx) => ({
								key: url,
								title: (
									<>
										Source {idx + 1}
										{idx === 0 && (
											<span className="text-white/40 font-normal">
												{" "}
												(default)
											</span>
										)}
									</>
								),
								detail: describeSource(url),
							}))}
							current={currentSource}
							onPick={onSelectSource!}
						/>
					)}

					{hasAudioChoice && (
						<ChoiceMenu
							{...menuProps("audio")}
							label="Audio"
							icon={AudioLines}
							choices={audioTracks!.map((track) => ({
								key: track.id,
								title: track.label,
								detail: track.language,
							}))}
							current={audioId}
							onPick={onSelectAudio!}
						/>
					)}

					{onSubtitles && (
						<Button
							variant="ghost"
							size="icon"
							className={cn(
								"text-white hover:bg-white/20",
								hasSubtitles && "text-blue-400"
							)}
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
							className="text-white hover:bg-white/20"
							onClick={onShortcuts}
							aria-label="Keyboard shortcuts"
							title="Keyboard shortcuts (?)"
						>
							<Keyboard className="h-5 w-5" />
						</Button>
					)}

					{onFullscreen && (
						<Button
							variant="ghost"
							size="icon"
							className="text-white hover:bg-white/20"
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
				</div>
			</div>
		</>
	);
};
