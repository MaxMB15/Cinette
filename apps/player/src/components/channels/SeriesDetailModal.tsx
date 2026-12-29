// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { AudioNote } from "@/components/downloads/AudioNote";
import { useStartDownload } from "@/components/downloads/StartDownload";
import { useState, useMemo, useEffect, useRef, type ReactNode } from "react";
import {
	X,
	Play,
	ChevronLeft,
	ChevronRight,
	MonitorPlay,
	LoaderCircle,
	Layers,
} from "lucide-react";
import type { Channel, OmdbData, WhatsonData, DownloadRecord } from "@/lib/types";
import {
	enqueueEpisodeDownload,
	enqueueEpisodesBatch,
	stopDownload,
	stopDownloads,
	removeDownload,
	removeDownloads,
	cacheSeriesEpisodes,
} from "@/lib/tauri";
import { mediaFacts } from "@/lib/media-facts";
import { RatingsRow } from "@/components/ui/ratings-row";
import { channelSources, withSource, describeSource } from "@/lib/sources";
import { dedupeEpisodes, episodeName, episodeTitle } from "@/lib/episodes";
import { formatCount } from "@/lib/format";
import { aggregateIconState, downloadIconState, isActiveDownload } from "@/lib/download-status";
import { useDownloads, aggregateForSeries } from "@/hooks/useDownloads";
import { useSheetDetails } from "@/hooks/useMediaDetails";
import { useSheetDrag } from "@/hooks/useSheetDrag";
import { useSetWatched, useWatchMarks } from "@/hooks/useWatchMarks";
import { PRESSABLE, usePressMenu } from "@/hooks/usePressMenu";
import { Chip, ChipCount } from "@/components/ui/chip";
import { WatchBar, WatchedButton, WatchedIcon } from "@/components/ui/watch-mark";
import type { PopoverAnchor } from "@/lib/popover";
import { timeLeft, type WatchMark } from "@/lib/watched";
import { cn } from "@/lib/utils";
import { DownloadButton } from "@/components/downloads/DownloadButton";
import { RetentionNote } from "@/components/downloads/RetentionNote";
import { ConfirmDialog } from "@/components/downloads/ConfirmDialog";
import { MarkButton, PlayButton, SMALL_BUTTON } from "./drawer-buttons";
import { InfoFavoriteButton } from "./InfoFavoriteButton";
import { OmdbKeyHint } from "./OmdbKeyHint";
import { WatchMenu } from "./WatchMenu";

interface SeriesDetailDrawerProps {
	showTitle: string;
	episodes: Channel[];
	/** Series card channel id — used to group episode download records so the
	 *  card/drawer aggregate state stays consistent. */
	seriesChannelId: string;
	onClose: () => void;
	/** `resume` goes on from where it was left without asking. */
	onPlay: (channel: Channel, resume: boolean) => void;
	/** What the player plays, when it was opened there. */
	currentUrl?: string;
	// Optional pre-fetched data from PlayerView to avoid double-fetch
	prefetchedOmdbData?: OmdbData | null;
	prefetchedWhatsonData?: WhatsonData | null;
}

/** Whether an episode already has a download in flight or done (not re-enqueued). */
const isCovered = (r: DownloadRecord | undefined): boolean =>
	!!r && (r.status === "completed" || isActiveDownload(r));

/**
 * What the download button of a season or of the whole series shows and acts
 * on. `records` holds the download `groupDownloads` keeps for each episode
 * that has one.
 */
const episodeGroupDownloads = (eps: Channel[], downloads: Map<string, DownloadRecord>) => {
	const records = eps.map((e) => downloads.get(e.id)).filter((r): r is DownloadRecord => !!r);
	return {
		records,
		state: aggregateIconState(aggregateForSeries(records, eps.length)),
		missing: eps.filter((e) => !isCovered(downloads.get(e.id))),
		activeIds: records.filter(isActiveDownload).map((r) => r.id),
		completedIds: records.filter((r) => r.status === "completed").map((r) => r.id),
	};
};

const seasonOf = (ep: Channel): number => ep.season ?? 0;

const seasonName = (season: number): string =>
	season === 0 ? "Unknown Season" : `Season ${season}`;

export const SeriesDetailModal = ({
	showTitle,
	episodes,
	seriesChannelId,
	onClose,
	onPlay,
	currentUrl,
	prefetchedOmdbData,
	prefetchedWhatsonData,
}: SeriesDetailDrawerProps) => {
	const [visible, setVisible] = useState(false);
	const [batchConfirm, setBatchConfirm] = useState<{
		count: number;
		onConfirm: () => void;
	} | null>(null);
	/** The episode whose sources show in place of the episodes. */
	const [sourceEp, setSourceEp] = useState<Channel | null>(null);
	/** The episode whose menu is open, and where. */
	const [menu, setMenu] = useState<{ episode: Channel; at: PopoverAnchor } | null>(null);
	const firstEp = episodes[0];
	const { omdbData, whatsonData, omdbLoading, hasOmdbKey, infoLoading } = useSheetDetails(
		firstEp ? { id: firstEp.id, title: showTitle, kind: "series" } : null,
		prefetchedOmdbData,
		prefetchedWhatsonData
	);
	const showLogoUrl = firstEp?.logoUrl;

	useEffect(() => {
		const id = requestAnimationFrame(() => setVisible(true));
		return () => cancelAnimationFrame(id);
	}, []);

	const handleClose = () => {
		setVisible(false);
		setTimeout(onClose, 300);
	};
	const { sheetRef, handleProps } = useSheetDrag({ onClose: handleClose, enabled: visible });

	const marks = useWatchMarks();
	const { bySeries } = useDownloads();
	const startDownload = useStartDownload();
	// Episode channelId → its download record, for this series.
	const episodeDownloadMap = useMemo(() => {
		const map = new Map<string, DownloadRecord>();
		for (const rec of bySeries.get(seriesChannelId) ?? []) {
			map.set(rec.channelId, rec);
		}
		return map;
	}, [bySeries, seriesChannelId]);

	// Persist the full episode list so the selector works offline once any
	// episode of this series has been downloaded.
	const persistEpisodeList = () => {
		void cacheSeriesEpisodes(seriesChannelId, episodes);
	};

	/** Enqueue a batch, prompting first when it's large (≥10 episodes). */
	const startBatch = (missing: Channel[]) => {
		if (missing.length === 0) return;
		const run = () => {
			persistEpisodeList();
			return startDownload({
				url: missing[0].url,
				many: missing.length > 1,
				start: (audio) => enqueueEpisodesBatch(missing, seriesChannelId, showTitle, audio),
			});
		};
		if (missing.length >= 10) {
			setBatchConfirm({
				count: missing.length,
				onConfirm: () => {
					setBatchConfirm(null);
					void run();
				},
			});
		} else {
			return run();
		}
	};

	const deduped = useMemo(() => dedupeEpisodes(episodes), [episodes]);

	const seasons = useMemo(() => {
		const map = new Map<number, Channel[]>();
		for (const ep of deduped) {
			const s = ep.season ?? 0;
			if (!map.has(s)) map.set(s, []);
			map.get(s)!.push(ep);
		}
		for (const [, eps] of map) {
			eps.sort((a, b) => (a.episode ?? 0) - (b.episode ?? 0));
		}
		return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
	}, [deduped]);

	const showMark = marks.ofShow(showTitle, deduped);
	const next = showMark?.show.next;
	const playing = deduped.find((ep) => channelSources(ep).some((url) => url === currentUrl));
	/** The episode that plays, or else the one to go on with, or the first. */
	const nextUp: Channel | undefined =
		playing ??
		// An episode without numbers is never the one to go on with.
		(next && deduped.find((ep) => ep.season === next.season && ep.episode === next.episode)) ??
		(seasons.find(([s]) => s > 0) ?? seasons[0])?.[1][0];
	// It stays on the season it opened with, whatever is marked meanwhile.
	const [picked, setPicked] = useState(() => nextUp && seasonOf(nextUp));
	const [selectedSeason, currentEpisodes] = seasons.find(([s]) => s === picked) ??
		seasons[0] ?? [0, []];

	// A long season opens with the episode to go on with in view.
	const listRef = useRef<HTMLDivElement>(null);
	useEffect(
		() => {
			const list = listRef.current!;
			const row = list.querySelector<HTMLElement>("[data-next]");
			if (row) list.scrollTop = row.offsetTop - list.clientHeight / 3;
		},
		// Stryker disable next-line ArrayDeclaration: any constant list runs the effect once, as an empty one does.
		[]
	);

	// The header's download control covers the whole series.
	const series = episodeGroupDownloads(deduped, episodeDownloadMap);

	/** Plays an episode, from its default source unless another was picked. */
	const handlePlay = (ep: Channel, resume = false) => {
		onPlay(ep, resume);
		handleClose();
	};
	const season = episodeGroupDownloads(currentEpisodes, episodeDownloadMap);

	// Derived display values
	const {
		poster: posterSrc,
		year,
		rated,
		genre,
		runtime,
		director,
		actors,
		plot,
	} = mediaFacts(omdbData, whatsonData, showLogoUrl);

	const truncatedActors = actors && actors.length > 60 ? actors.slice(0, 57) + "..." : actors;
	const genreRuntime = [
		genre,
		runtime && `${runtime}/ep`,
		deduped.length > 0 &&
			`${formatCount(seasons.length, "season")}, ${formatCount(deduped.length, "episode")}`,
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<div className="fixed inset-0 z-50">
			{/* Backdrop */}
			<div
				className={`absolute inset-0 bg-black/60 backdrop-blur-xs transition-opacity duration-300 ${
					visible ? "opacity-100" : "opacity-0"
				}`}
				onClick={handleClose}
			/>

			{/* Drawer */}
			<div
				ref={sheetRef}
				className={`absolute bottom-0 left-0 right-0 bg-card rounded-t-2xl shadow-2xl flex flex-col transition-[translate,max-height] duration-300 ease-out motion-reduce:transition-none ${
					visible ? "translate-y-0" : "translate-y-full"
				}`}
			>
				{/* Handle */}
				<div
					{...handleProps}
					className="flex justify-center pt-3 pb-1 shrink-0 select-none"
				>
					<div className="w-9 h-1 rounded-full bg-border" />
				</div>

				{/* Header row */}
				<div
					{...handleProps}
					className="flex items-center justify-between px-5 py-2 shrink-0 select-none"
				>
					{sourceEp ? (
						<button
							onClick={() => setSourceEp(null)}
							className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground transition-colors"
						>
							<ChevronLeft className="h-4 w-4" />
							{seasonName(seasonOf(sourceEp))}
						</button>
					) : (
						<RetentionNote records={series.records} compact />
					)}
					<div className="flex items-center gap-2 shrink-0 ml-auto pl-3">
						<InfoFavoriteButton channelId={seriesChannelId} />
						<button
							onClick={handleClose}
							aria-label="Close"
							className="text-muted-foreground hover:text-foreground transition-colors"
						>
							<X className="h-4 w-4" />
						</button>
					</div>
				</div>

				{!sourceEp && (
					<>
						<div className="flex flex-wrap gap-4 px-5 pb-4 shrink-0">
							{/* Poster */}
							<div className="w-20 h-28 rounded-xl bg-secondary overflow-hidden shrink-0 flex items-center justify-center">
								{posterSrc ? (
									<img
										src={posterSrc}
										alt=""
										className="h-full w-full object-cover"
										loading="lazy"
									/>
								) : (
									<MonitorPlay className="h-8 w-8 text-muted-foreground/30" />
								)}
							</div>

							{/* Show info — ~65% of remaining space */}
							<div className="flex flex-col justify-center gap-1.5 flex-2 min-w-0">
								{infoLoading ? (
									<div className="flex items-center gap-2 text-muted-foreground">
										<LoaderCircle className="h-3.5 w-3.5 animate-spin" />
										<span className="text-xs">Loading info…</span>
									</div>
								) : (
									<>
										{/* Title + year + rated */}
										<div className="flex items-baseline gap-1.5 flex-wrap">
											<p className="text-base font-semibold leading-tight line-clamp-2">
												{showTitle}
											</p>
											{year && (
												<span className="text-xs text-muted-foreground shrink-0">
													({year})
												</span>
											)}
											{rated && (
												<span className="text-[11px] font-semibold bg-secondary text-muted-foreground px-1.5 py-0.5 rounded shrink-0">
													{rated}
												</span>
											)}
										</div>

										{/* Ratings row */}
										<RatingsRow omdbData={omdbData} whatsonData={whatsonData} />

										{/* Genre + runtime */}
										{genreRuntime && (
											<p className="text-xs text-muted-foreground">
												{genreRuntime}
											</p>
										)}

										{/* Director / Created by */}
										{director && (
											<p className="text-xs text-muted-foreground truncate">
												Created by: {director}
											</p>
										)}

										{/* Cast */}
										{truncatedActors && (
											<p className="text-xs text-muted-foreground">
												Cast: {truncatedActors}
											</p>
										)}

										{/* Fallback: no OMDB data */}
										{!omdbData &&
											(hasOmdbKey ? (
												<p className="text-xs text-muted-foreground">
													Series · —
												</p>
											) : (
												<OmdbKeyHint onNavigate={onClose} />
											))}
									</>
								)}
							</div>

							{/* On a phone they get a full-width row under the details. */}
							{deduped.length > 0 && (
								<div className="flex min-w-0 flex-1 shrink-0 flex-col justify-center gap-2.5 max-sm:basis-full">
									{!currentUrl && nextUp && (
										<PlayButton
											mark={marks.ofItem(nextUp)}
											episode={episodeCode(nextUp)}
											onPlay={(resume) => handlePlay(nextUp, resume)}
										/>
									)}
									<div className="flex gap-2">
										<MarkButton
											items={deduped}
											watched={showMark?.done ?? false}
										/>
										<DownloadButton
											showLabel
											state={series.state}
											onStart={() => startBatch(series.missing)}
											onStop={() => void stopDownloads(series.activeIds)}
											stopCount={series.activeIds.length}
											onRemove={() => removeDownloads(series.completedIds)}
											removeSummary={formatCount(
												series.completedIds.length,
												"episode"
											)}
											className={SMALL_BUTTON}
										/>
									</div>
								</div>
							)}
						</div>

						{/* Plot — shown below the main row when available */}
						{plot && !omdbLoading && (
							<div className="px-5 pb-3 shrink-0">
								<p className="text-xs text-muted-foreground leading-relaxed line-clamp-3">
									{plot}
								</p>
							</div>
						)}

						<div className="border-t border-border mx-5 shrink-0" />
					</>
				)}

				{!sourceEp && seasons.length > 1 && (
					<div className="flex shrink-0 items-center gap-3 px-5 pt-3 pb-1">
						<div
							role="group"
							aria-label="Seasons"
							className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto scrollbar-hide"
						>
							{seasons.map(([s, eps]) => (
								<SeasonChip
									key={s}
									season={s}
									watched={eps.filter((ep) => marks.ofItem(ep)?.done).length}
									total={eps.length}
									active={s === selectedSeason}
									onSelect={() => setPicked(s)}
								/>
							))}
						</div>
						<DownloadButton
							showLabel={seasonName(selectedSeason)}
							itemId={String(selectedSeason)}
							state={season.state}
							onStart={() => startBatch(season.missing)}
							onStop={() => void stopDownloads(season.activeIds)}
							stopCount={season.activeIds.length}
							onRemove={() => removeDownloads(season.completedIds)}
							removeSummary={formatCount(season.completedIds.length, "episode")}
							className="shrink-0 rounded-md px-2 py-1 hover:bg-accent"
						/>
					</div>
				)}

				{!sourceEp && (
					<div
						ref={listRef}
						className="relative overflow-y-auto overscroll-y-none flex-1 px-3 py-2"
					>
						{currentEpisodes.map((ep) => {
							const epDl = episodeDownloadMap.get(ep.id);
							return (
								<EpisodeRow
									key={ep.id}
									episode={ep}
									mark={marks.ofItem(ep)}
									next={ep === nextUp}
									onPlay={() => handlePlay(ep)}
									onSources={() => setSourceEp(ep)}
									onMenu={(at) => setMenu({ episode: ep, at })}
								>
									{epDl && (
										<AudioNote record={epDl} compact className="shrink-0" />
									)}
									{epDl && (
										<RetentionNote
											records={[epDl]}
											compact
											className="shrink-0 px-1"
										/>
									)}
									<DownloadButton
										state={downloadIconState(epDl)}
										error={epDl?.error}
										onStart={() => {
											persistEpisodeList();
											return startDownload({
												url: ep.url,
												start: (audio) =>
													enqueueEpisodeDownload(
														ep,
														seriesChannelId,
														showTitle,
														audio
													),
											});
										}}
										onStop={() => epDl && void stopDownload(epDl.id)}
										onRemove={() => epDl && removeDownload(epDl.id)}
										className="shrink-0 h-8 w-8 justify-center rounded-md hover:bg-accent"
									/>
								</EpisodeRow>
							);
						})}
						{deduped.length === 0 && (
							<p className="text-sm text-muted-foreground text-center py-8">
								No episodes found
							</p>
						)}
					</div>
				)}

				{sourceEp && (
					<div className="flex flex-col flex-1 overflow-hidden">
						<div className="px-5 pb-3 shrink-0">
							<p className="text-sm font-semibold truncate">
								{episodeTitle(sourceEp.name)}
							</p>
							<p className="text-xs text-muted-foreground mt-0.5">
								Choose a source to play
							</p>
						</div>
						<div className="border-t border-border mx-4 shrink-0" />
						<div className="overflow-y-auto overscroll-y-none flex-1 py-2 px-3">
							{channelSources(sourceEp).map((src, idx) => {
								const detail = describeSource(src);
								return (
									<button
										key={src}
										className="w-full flex items-center gap-3 px-3 py-3 rounded-xl hover:bg-accent transition-colors text-left"
										onClick={() =>
											handlePlay(
												src === sourceEp.url
													? sourceEp
													: withSource(sourceEp, src)
											)
										}
									>
										<div
											className={
												idx === 0
													? "w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center shrink-0"
													: "w-8 h-8 rounded-lg bg-secondary flex items-center justify-center shrink-0"
											}
										>
											<Play
												className={
													idx === 0
														? "h-3.5 w-3.5 text-primary ml-0.5"
														: "h-3.5 w-3.5 text-muted-foreground ml-0.5"
												}
											/>
										</div>
										<div className="flex-1 min-w-0">
											<p className="text-sm font-medium">Source {idx + 1}</p>
											<p className="text-xs text-muted-foreground truncate">
												{[
													idx === 0 ? "Default" : null,
													src === currentUrl ? "Playing" : null,
													detail,
												]
													.filter(Boolean)
													.join(" · ")}
											</p>
										</div>
										<ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
									</button>
								);
							})}
						</div>
					</div>
				)}

				<div className="shrink-0 pb-2" />
			</div>

			{menu && (
				<WatchMenu
					title={episodeName(menu.episode)}
					at={menu.at}
					mark={marks.ofItem(menu.episode)}
					items={async () => [menu.episode]}
					upToHere={currentEpisodes.slice(0, currentEpisodes.indexOf(menu.episode) + 1)}
					onPlay={(resume) => handlePlay(menu.episode, resume)}
					onClose={() => setMenu(null)}
				/>
			)}

			<ConfirmDialog
				open={batchConfirm !== null}
				title="Download episodes?"
				message={`Download ${batchConfirm?.count ?? 0} episodes? This may use significant disk space and bandwidth.`}
				confirmLabel="Download"
				onConfirm={() => batchConfirm?.onConfirm()}
				onCancel={() => setBatchConfirm(null)}
			/>
		</div>
	);
};

/** Such as "S2 E5", or nothing for an episode without numbers. */
const episodeCode = ({ season, episode }: Channel): string | undefined =>
	season == null || episode == null ? undefined : `S${season} E${episode}`;

const SeasonChip = ({
	season,
	watched,
	total,
	active,
	onSelect,
}: {
	season: number;
	/** How many of its episodes are watched, of how many there are. */
	watched: number;
	total: number;
	active: boolean;
	onSelect: () => void;
}) => (
	<Chip active={active} aria-pressed={active} onClick={onSelect}>
		{seasonName(season)}
		{watched === total ? (
			<WatchedIcon className="-mr-0.5 ml-1.5 size-3 opacity-70" />
		) : (
			<ChipCount>{watched > 0 ? `${watched} of ${total}` : total}</ChipCount>
		)}
	</Chip>
);

const EpisodeRow = ({
	episode,
	mark,
	next,
	onPlay,
	onSources,
	onMenu,
	children,
}: {
	episode: Channel;
	mark: WatchMark | null;
	/** It's the one to go on with. */
	next: boolean;
	onPlay: () => void;
	onSources: () => void;
	onMenu: (at: PopoverAnchor) => void;
	/** Its download, at the end of the row. */
	children: ReactNode;
}) => {
	const press = usePressMenu(onMenu);
	const setWatched = useSetWatched();
	const watched = mark?.done ?? false;
	const sources = channelSources(episode).length;
	return (
		<div
			data-next={next || undefined}
			className={cn(
				"group flex items-center gap-1 pr-2 rounded-xl hover:bg-accent transition-colors",
				PRESSABLE,
				next && "bg-accent/70"
			)}
			{...press}
		>
			<button
				onClick={onPlay}
				className="flex-1 min-w-0 flex items-center gap-3 px-3 py-2 text-left"
			>
				<span className="w-8 h-8 rounded-lg bg-secondary flex items-center justify-center shrink-0 text-[11px] font-bold text-muted-foreground tabular-nums">
					{episode.episode ?? "?"}
				</span>
				<span
					className={cn(
						"flex-1 min-w-0 text-sm truncate",
						watched && "text-muted-foreground",
						next && "font-medium"
					)}
				>
					{episodeName(episode)}
				</span>
				{mark && !watched && (
					<span className="flex shrink-0 items-center gap-2.5 text-xs font-medium text-secondary-foreground">
						<WatchBar share={mark.share!} className="w-14 sm:w-24" />
						{timeLeft(mark.left)}
					</span>
				)}
				{watched && !setWatched && (
					<WatchedIcon className="h-4 w-4 text-muted-foreground" />
				)}
			</button>
			{sources > 1 && (
				<button
					onClick={onSources}
					title="Choose source"
					aria-label={`Choose from ${sources} sources`}
					className="flex items-center gap-1 px-2 py-1 rounded-full bg-secondary/80 hover:bg-secondary text-[10px] font-medium text-muted-foreground hover:text-foreground shrink-0 transition-colors"
				>
					<Layers className="h-3 w-3" />
					{sources}
					<span className="max-sm:hidden">sources</span>
					<ChevronRight className="h-3 w-3 max-sm:hidden" />
				</button>
			)}
			{setWatched && (
				<WatchedButton
					plain
					watched={watched}
					onToggle={() => {
						setWatched([episode], !watched).catch(console.error);
					}}
				/>
			)}
			{children}
		</div>
	);
};
