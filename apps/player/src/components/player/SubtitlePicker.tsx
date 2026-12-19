// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState, useEffect, useRef, useCallback } from "react";
import { Check, LoaderCircle, X, Settings, ArrowLeft } from "lucide-react";
import type { SubtitleEntry } from "@/lib/types";
import { getDelayStep, getDelayInterval } from "@/lib/subtitle-delay";
import {
	addSubtitleDelay,
	FONT_FAMILIES,
	formatSubtitleDelay,
	stepSubtitleSize,
} from "@/lib/subtitle-style";
import { cn } from "@/lib/utils";
import { hasOpenFocusTrap } from "@/hooks/useFocusTrap";
import { useSubtitleSearch, type SubtitleSearchOptions } from "@/hooks/useSubtitleSearch";

// ─── Props ─────────────────────────────────────────────────────────────────
interface SubtitlePickerProps extends SubtitleSearchOptions {
	// State from VideoPlayer (persists across remounts)
	currentSelectedEntry?: SubtitleEntry | null;
	subtitleFontSize?: number;
	subtitleFontFamily?: string;
	subtitleDelay?: number;
	onFontSizeChange?: (size: number) => void;
	onFontFamilyChange?: (family: string) => void;
	onDelayChange?: (delay: number) => void;
	onSettingsModeChange?: (active: boolean) => void;
}

export const SubtitlePicker = ({
	imdbId,
	season,
	episode,
	onClose,
	startPick,
	onSubtitleSelected,
	currentSelectedId = null,
	currentSelectedEntry = null,
	subtitleFontSize = 18,
	subtitleFontFamily = "system-ui, sans-serif",
	subtitleDelay = 0,
	onFontSizeChange,
	onFontFamilyChange,
	onDelayChange,
	onSettingsModeChange,
	elsewhere = false,
	embedded,
}: SubtitlePickerProps) => {
	const {
		loading,
		result,
		grouped,
		selectedFileId,
		downloadingId,
		error,
		handleSelect,
		handleNone,
		handleTrack,
	} = useSubtitleSearch({
		imdbId,
		season,
		episode,
		onClose,
		startPick,
		onSubtitleSelected,
		currentSelectedId,
		elsewhere,
		embedded,
	});

	// ── Local UI state ──────────────────────────────────────────────────────
	const [showSettings, setShowSettings] = useState(false);
	const [delayHovered, setDelayHovered] = useState(false);

	// ── Refs ────────────────────────────────────────────────────────────────
	const pickerRef = useRef<HTMLDivElement>(null);
	const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const holdStartRef = useRef<number>(0);
	const holdDirectionRef = useRef<1 | -1>(1);
	// Whether the delay stepped since the last press, so the click after it knows.
	// Stryker disable next-line BooleanLiteral: a click with a press count always follows a press, which sets it first.
	const steppedRef = useRef(false);
	// The hold timer outlives the render that started it, so it reads the delay
	// from here. Each step writes an absolute value, so a stale one would repeat.
	const delayRef = useRef(subtitleDelay);
	useEffect(() => {
		delayRef.current = subtitleDelay;
	}, [subtitleDelay]);

	// ── Click-outside to close ──────────────────────────────────────────────
	useEffect(() => {
		const handleMouseDown = (e: MouseEvent) => {
			if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
				onClose();
			}
		};
		document.addEventListener("mousedown", handleMouseDown);
		return () => document.removeEventListener("mousedown", handleMouseDown);
	}, [onClose]);

	// ── Notify parent when settings pane opens/closes ──────────────────────
	useEffect(() => {
		onSettingsModeChange?.(showSettings);
	}, [showSettings, onSettingsModeChange]);

	// ── Arrow keys ←/→ for delay when delay row is hovered ─────────────────
	useEffect(() => {
		if (!delayHovered) return;
		const handleKey = (e: KeyboardEvent) => {
			if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
			// A modal open over the picker, such as a confirm, keeps its keys.
			if (hasOpenFocusTrap()) return;
			e.preventDefault();
			e.stopPropagation();
			const delta = e.key === "ArrowRight" ? 0.1 : -0.1;
			onDelayChange?.(addSubtitleDelay(subtitleDelay, delta));
		};
		// The root element hears the key before the document, where the
		// player's subtitle nudge listens, so stopping it here keeps the
		// subtitles from moving as well.
		const root = document.documentElement;
		root.addEventListener("keydown", handleKey);
		return () => root.removeEventListener("keydown", handleKey);
	}, [delayHovered, subtitleDelay, onDelayChange]);

	// ── Stop a hold the buttons never hear end ──────────────────────────────
	const clearHoldTimer = useCallback(() => {
		if (holdTimerRef.current !== null) {
			clearTimeout(holdTimerRef.current);
			holdTimerRef.current = null;
		}
	}, []);

	// A release outside the window, or switching apps mid-hold, sends the button
	// no pointerup, so the window's pointerup and blur end the hold too. The
	// browser cancels a touch it takes over, such as to scroll the panel.
	useEffect(() => {
		window.addEventListener("pointerup", clearHoldTimer);
		window.addEventListener("pointercancel", clearHoldTimer);
		window.addEventListener("blur", clearHoldTimer);
		return () => {
			window.removeEventListener("pointerup", clearHoldTimer);
			window.removeEventListener("pointercancel", clearHoldTimer);
			window.removeEventListener("blur", clearHoldTimer);
			clearHoldTimer();
		};
	}, [clearHoldTimer]);

	// ─── Hold-to-accelerate delay buttons ──────────────────────────────────
	const stepDelay = (delta: number) => {
		const next = addSubtitleDelay(delayRef.current, delta);
		delayRef.current = next;
		steppedRef.current = true;
		onDelayChange?.(next);
	};

	/** Waits for the next step of a hold that started `elapsed` ms ago. */
	const scheduleNextStep = (elapsed: number) => {
		const step = getDelayStep(elapsed);
		const interval = getDelayInterval(elapsed);
		holdTimerRef.current = setTimeout(() => {
			stepDelay(holdDirectionRef.current * step);
			scheduleNextStep(Date.now() - holdStartRef.current);
		}, interval);
	};

	// Pointer events, unlike mouse events, start the hold as soon as a finger
	// touches the button. A finger that starts to scroll the panel can land on
	// a button too, so a touch steps once held or when it lifts, not on the press.
	const startHold = (e: React.PointerEvent, direction: 1 | -1) => {
		// Only the main button holds. A right click opens the menu and never sends pointerup.
		if (e.button !== 0) return;
		clearHoldTimer();
		holdDirectionRef.current = direction;
		holdStartRef.current = Date.now();
		steppedRef.current = false;
		if (e.pointerType === "mouse") stepDelay(direction * getDelayStep(0));
		scheduleNextStep(0);
	};

	const stopHold = () => clearHoldTimer();

	// A mouse press steps in startHold, and so does a held finger. A tap steps
	// here, as does a click with no press behind it, which comes from Enter,
	// Space or a screen reader.
	const stepOnClick = (e: React.MouseEvent, direction: 1 | -1) => {
		if (e.detail === 0 || !steppedRef.current) stepDelay(direction * getDelayStep(0));
	};

	const tracks = embedded?.tracks ?? [];
	const found = !!result?.entries.length;
	const noneChecked = selectedFileId === null && !embedded?.selected;

	const panelClass =
		"rounded-xl bg-black/90 backdrop-blur-xs border border-white/10 shadow-2xl text-white text-sm";

	// ─── Render ─────────────────────────────────────────────────────────────
	return (
		// Outer wrapper anchors both panels; pickerRef covers the whole area for click-outside.
		<div ref={pickerRef} className="absolute bottom-20 right-4 z-50 flex items-end gap-2">
			{/* ── Settings panel (floats to the left of the list) ── */}
			{showSettings && (
				<div className={cn(panelClass, "w-64 max-h-[60vh] overflow-y-auto")}>
					<div className="flex items-center justify-between px-3 py-2.5 border-b border-white/10 sticky top-0 bg-black/90 backdrop-blur-xs">
						<span className="font-semibold text-xs tracking-wide uppercase text-white/70">
							Subtitle Settings
						</span>
						<button
							onClick={() => setShowSettings(false)}
							className="p-1 rounded text-white/50 hover:text-white hover:bg-white/10"
							aria-label="Close settings"
						>
							<ArrowLeft className="h-4 w-4" />
						</button>
					</div>

					<div className="px-3 py-3 space-y-4">
						{/* Font */}
						{!elsewhere && (
							<div className="space-y-2">
								<div className="text-[10px] uppercase tracking-wide text-white/40 font-medium">
									Font
								</div>
								<select
									value={subtitleFontFamily}
									onChange={(e) => onFontFamilyChange?.(e.target.value)}
									className="w-full bg-white/10 border border-white/10 rounded px-2 py-1 text-xs text-white focus:outline-hidden focus:border-white/30"
								>
									{FONT_FAMILIES.map((f) => (
										<option key={f.value} value={f.value} className="bg-black">
											{f.label}
										</option>
									))}
								</select>
								<div className="flex items-center justify-between">
									<span className="text-[10px] text-white/40">Size</span>
									<div className="flex items-center gap-2">
										<button
											onClick={() =>
												onFontSizeChange?.(
													stepSubtitleSize(subtitleFontSize, -1)
												)
											}
											className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white text-xs font-bold"
											aria-label="Smaller subtitles"
										>
											A−
										</button>
										<span className="text-white/60 text-xs w-10 text-center">
											{subtitleFontSize}px
										</span>
										<button
											onClick={() =>
												onFontSizeChange?.(
													stepSubtitleSize(subtitleFontSize, 1)
												)
											}
											className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white text-sm font-bold"
											aria-label="Larger subtitles"
										>
											A+
										</button>
									</div>
								</div>
							</div>
						)}

						{/* Delay */}
						<div
							className="space-y-1.5"
							onMouseEnter={() => setDelayHovered(true)}
							onMouseLeave={() => setDelayHovered(false)}
						>
							<div className="text-[10px] uppercase tracking-wide text-white/40 font-medium">
								Delay
							</div>
							<div className="flex items-center gap-2">
								<button
									className="px-3 py-1 rounded bg-white/10 hover:bg-white/20 text-white text-xs select-none"
									onPointerDown={(e) => startHold(e, -1)}
									onPointerUp={stopHold}
									onPointerLeave={stopHold}
									onClick={(e) => stepOnClick(e, -1)}
									aria-label="Decrease subtitle delay"
								>
									−
								</button>
								<span className="flex-1 text-center text-white/80 text-xs tabular-nums">
									{formatSubtitleDelay(subtitleDelay)}
								</span>
								<button
									className="px-3 py-1 rounded bg-white/10 hover:bg-white/20 text-white text-xs select-none"
									onPointerDown={(e) => startHold(e, 1)}
									onPointerUp={stopHold}
									onPointerLeave={stopHold}
									onClick={(e) => stepOnClick(e, 1)}
									aria-label="Increase subtitle delay"
								>
									+
								</button>
							</div>
							<p className="text-[10px] text-white/30">
								Hold for faster
								{/* A phone or tablet usually has no arrow keys. */}
								<span className="pointer-coarse:hidden"> · ←/→ keys for ±0.1s</span>
							</p>
						</div>

						{/* Position */}
						{!elsewhere && (
							<div className="space-y-1">
								<div className="text-[10px] uppercase tracking-wide text-white/40 font-medium">
									Position
								</div>
								<p className="text-[10px] text-white/40 leading-relaxed">
									Drag the subtitle text on screen
									<span className="pointer-coarse:hidden">
										, or use ↑ ↓ ← → arrow keys to reposition
									</span>
									.
								</p>
							</div>
						)}
					</div>
				</div>
			)}

			{/* ── Main subtitle list panel ── */}
			{/* A portrait phone has room for one panel, so the settings take the list's place. */}
			<div
				className={cn(
					panelClass,
					"w-80 max-h-[60vh] overflow-y-auto",
					showSettings && "max-sm:hidden"
				)}
			>
				{/* Header */}
				<div className="flex items-center justify-between px-3 py-2.5 border-b border-white/10 sticky top-0 bg-black/90 backdrop-blur-xs z-10">
					<span className="font-semibold text-xs tracking-wide uppercase text-white/70">
						Subtitles
					</span>
					<div className="flex items-center gap-1">
						{/* The settings are for a downloaded file. */}
						{imdbId !== null && (
							<button
								onClick={() => setShowSettings((v) => !v)}
								className={cn(
									"p-1 rounded text-white/50 hover:text-white hover:bg-white/10",
									showSettings && "text-white bg-white/10"
								)}
								aria-label="Subtitle settings"
							>
								<Settings className="h-4 w-4" />
							</button>
						)}
						<button
							onClick={onClose}
							className="p-1 rounded text-white/50 hover:text-white hover:bg-white/10"
							aria-label="Close"
						>
							<X className="h-4 w-4" />
						</button>
					</div>
				</div>

				{/* Subtitle list */}
				{(tracks.length > 0 || found) && (
					<div className="p-1">
						{/* Pinned active subtitle (at very top) */}
						{selectedFileId !== null && currentSelectedEntry && (
							<div className="mb-1">
								<div className="px-3 py-1 text-[10px] uppercase tracking-wide text-white/40 font-medium">
									Active
								</div>
								<div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/5 text-xs">
									<Check className="h-3 w-3 shrink-0 text-blue-400" />
									<span className="truncate text-white font-medium">
										{currentSelectedEntry.releaseName ??
											`Subtitle ${currentSelectedEntry.fileId}`}
									</span>
									<span className="text-white/30 shrink-0 ml-auto">
										{currentSelectedEntry.languageCode}
									</span>
								</div>
							</div>
						)}

						{/* None option */}
						<button
							onClick={handleNone}
							className={cn(
								"w-full text-left px-3 py-1.5 rounded-lg text-xs hover:bg-white/10 flex items-center gap-1.5",
								noneChecked && "text-white font-medium"
							)}
						>
							{noneChecked ? (
								<Check className="h-3 w-3 shrink-0" />
							) : (
								<span className="w-3 shrink-0" />
							)}
							None
						</button>

						{/* The video's own tracks */}
						{tracks.length > 0 && (
							<div>
								<div className="px-3 py-1 text-[10px] uppercase tracking-wide text-white/40 font-medium mt-1">
									In the video
								</div>
								{tracks.map((track) => (
									<button
										key={track.id}
										onClick={() => handleTrack(track.id)}
										className="w-full text-left px-3 py-1.5 rounded-lg text-xs hover:bg-white/10 flex items-center gap-1.5"
									>
										{embedded!.selected === track.id ? (
											<Check className="h-3 w-3 shrink-0 text-blue-400" />
										) : (
											<span className="w-3 shrink-0" />
										)}
										<span className="truncate">{track.label}</span>
										{track.language && (
											<span className="text-white/30 shrink-0">
												{track.language}
											</span>
										)}
									</button>
								))}
							</div>
						)}

						{/* Language-grouped entries */}
						{grouped.map(({ lang, entries }) => (
							<div key={lang}>
								<div className="px-3 py-1 text-[10px] uppercase tracking-wide text-white/40 font-medium mt-1">
									{lang} ({entries.length})
								</div>
								{entries.map((entry) => (
									<button
										key={entry.fileId}
										onClick={() => handleSelect(entry)}
										disabled={downloadingId !== null}
										className="w-full text-left px-3 py-1.5 rounded-lg text-xs hover:bg-white/10 disabled:opacity-50 flex items-center gap-1.5"
									>
										{downloadingId === entry.fileId ? (
											<LoaderCircle className="h-3 w-3 animate-spin shrink-0" />
										) : selectedFileId === entry.fileId ? (
											<Check className="h-3 w-3 shrink-0 text-blue-400" />
										) : (
											<span className="w-3 shrink-0" />
										)}
										<span className="truncate">
											{entry.releaseName ?? `Subtitle ${entry.fileId}`}
										</span>
										<span className="text-white/30 shrink-0">
											.{entry.format}
										</span>
									</button>
								))}
							</div>
						))}
					</div>
				)}

				{/* Search loading */}
				{loading && (
					<div className="flex items-center gap-2 p-3 text-white/60">
						<LoaderCircle className="h-4 w-4 animate-spin" />
						<span>Searching…</span>
					</div>
				)}

				{!loading && !found && tracks.length === 0 && (
					<div className="p-3 text-white/50 text-xs">No subtitles found</div>
				)}

				{/* Error */}
				{error && (
					<div className="px-3 py-2 text-xs text-red-400 border-t border-white/10">
						{error}
					</div>
				)}
			</div>
		</div>
	);
};
