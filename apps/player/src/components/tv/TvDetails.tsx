// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Play, Repeat, Undo2 } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { RatingsRow } from "@/components/ui/ratings-row";
import { useChannels } from "@/hooks/useChannels";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useSheetDetails } from "@/hooks/useMediaDetails";
import { useSetWatched, useWatchMarks } from "@/hooks/useWatchMarks";
import { WatchBar, WatchedIcon } from "@/components/ui/watch-mark";
import { dedupeEpisodes, episodeLabel, sortEpisodes } from "@/lib/episodes";
import { formatCount } from "@/lib/format";
import { mediaFacts } from "@/lib/media-facts";
import { playbackPositionsQuery } from "@/lib/queries";
import { channelSources, describeSource, withSource } from "@/lib/sources";
import { focusTvStart } from "@/lib/tv-focus";
import { cn } from "@/lib/utils";
import type { Channel, OmdbData, WhatsonData } from "@/lib/types";
import { markLine, timeLeft, watchMarks, watchedOf, type WatchMark } from "@/lib/watched";
import { TvFavoriteButton } from "./TvFavoriteButton";
import { TvList } from "./TvList";
import { TvWatchMenu } from "./TvWatchMenu";
import { TvButton, TvTextRow } from "./ui";
import { useRemembered } from "./tv-nav";

const ROW_HEIGHT = 2.75;
/** The episodes' rows, one less when a line about what's watched is above them. */
const LISTS_ROWS = 7;

export interface TvDetailsProps {
	item: Channel;
	onClose: () => void;
	/** `resume` goes on from where it was left without asking. */
	onPlay: (channel: Channel, episodes?: Channel[], resume?: boolean) => void;
	episodesOf: (show: Channel) => Promise<Channel[]>;
	/** What the movie's first button says. */
	playLabel?: string;
	/** The episode to open a show on, instead of where the viewer last was. */
	currentEpisode?: Channel;
	/** What the player already loaded. Unset to load it here. */
	omdbData?: OmdbData | null;
	whatsonData?: WhatsonData | null;
}

const seasonName = (season: number): string =>
	season === 0 ? "Other episodes" : `Season ${season}`;

/**
 * A movie or show on the whole screen. A movie opens on Play, and a show on
 * the episode to go on with, so OK starts watching right away. Back closes it.
 */
export const TvDetails = ({
	item,
	onClose,
	onPlay,
	episodesOf,
	playLabel = "Play",
	currentEpisode,
	omdbData: prefetchedOmdbData,
	whatsonData: prefetchedWhatsonData,
}: TvDetailsProps) => {
	const isShow = item.contentType === "series";
	const { channels, toggleFavorite } = useChannels();
	const { omdbData, whatsonData } = useSheetDetails(
		{ id: item.id, title: item.name, kind: isShow ? "series" : "movie" },
		prefetchedOmdbData,
		prefetchedWhatsonData
	);
	const facts = mediaFacts(omdbData, whatsonData, item.logoUrl);
	const favorite = channels.find((c) => c.id === item.id)?.isFavorite ?? item.isFavorite;

	const marks = useWatchMarks();
	const { episodes, failed, start } = useEpisodes(isShow ? item : null, episodesOf);
	const mark = isShow ? episodes && marks.ofShow(item.name, episodes) : marks.ofItem(item);
	// A show's buttons are as wide as its poster, which is tight for their longer
	// labels. In a wider font than most, they go on to a second line.
	const buttonClassName = isShow
		? "gap-[0.5rem] px-[0.75rem] text-left text-[0.875rem] leading-[1.1rem] whitespace-normal"
		: undefined;

	const buttons = (
		<>
			<TvFavoriteButton
				isFavorite={favorite}
				onToggle={() => void toggleFavorite(item.id)}
				className={buttonClassName}
			/>
			<WatchedButton
				items={isShow ? episodes : [item]}
				watched={mark?.done ?? false}
				className={buttonClassName}
			/>
		</>
	);

	return (
		<Dialog
			label={item.name}
			onClose={onClose}
			overlayClassName="bg-background"
			className={`flex size-full gap-[2rem] p-[2rem] text-foreground ${isShow ? "" : "items-center"}`}
		>
			<div
				className={`flex shrink-0 flex-col gap-[1rem] ${isShow ? "w-[13rem]" : "w-[17rem]"}`}
			>
				<Poster url={facts.poster} name={item.name} />
				{isShow && buttons}
			</div>
			<div className="flex min-w-0 flex-1 flex-col">
				<h2 className="line-clamp-2 text-[2rem] leading-[2.5rem] font-semibold">
					{item.name}
				</h2>
				<Facts values={[facts.year, facts.rated, facts.genre, facts.runtime]} />
				<div className="mt-[0.5rem]">
					<RatingsRow omdbData={omdbData} whatsonData={whatsonData} />
				</div>
				{facts.plot && (
					<p
						className={`mt-[0.75rem] max-w-[42rem] text-base ${isShow ? "line-clamp-2" : "line-clamp-6"}`}
					>
						{facts.plot}
					</p>
				)}
				{mark && (isShow || !mark.done) && <Progress mark={mark} />}
				{!isShow ? (
					<>
						{facts.director && <Credit label="Directed by" names={facts.director} />}
						{facts.actors && <Credit label="With" names={facts.actors} />}
						<MovieActions movie={item} playLabel={playLabel} onPlay={onPlay}>
							{buttons}
						</MovieActions>
					</>
				) : episodes && episodes.length > 0 ? (
					<Episodes
						show={item}
						episodes={episodes}
						start={currentEpisode ?? start}
						rows={mark ? LISTS_ROWS - 1 : LISTS_ROWS}
						onPlay={onPlay}
					/>
				) : (
					<p className="mt-[1rem] text-base opacity-70">
						{failed
							? "This provider didn't send the episodes. Press Back and try again."
							: episodes === null
								? "Loading episodes"
								: "This show has no episodes yet."}
					</p>
				)}
			</div>
		</Dialog>
	);
};

/** Where an episode sits, by its numbers. */
type EpisodePlace = Pick<Channel, "season" | "episode">;

/**
 * A show's episodes, in order and each once, and the one to go on with.
 * Nothing loads for a movie, which is null here.
 */
const useEpisodes = (show: Channel | null, episodesOf: TvDetailsProps["episodesOf"]) => {
	const queryClient = useQueryClient();
	const [loaded, setLoaded] = useState<{
		episodes: Channel[] | null;
		failed: boolean;
		start?: EpisodePlace;
	}>({ episodes: null, failed: false });
	// The player passes a new function each time it renders, and a new show
	// object too, so only another show loads again.
	const loadRef = useLatestRef(async () => {
		if (!show) return null;
		const [list, positions] = await Promise.all([
			episodesOf(show),
			// Stryker disable next-line ArrayDeclaration: a text in it is no place, so it marks nothing either.
			queryClient.fetchQuery(playbackPositionsQuery()).catch(() => []),
		]);
		const episodes = sortEpisodes(dedupeEpisodes(list));
		const next = watchMarks(positions).ofShow(show.name, episodes)?.show.next;
		return { episodes, failed: false, start: next ?? undefined };
	});
	const id = show?.id;
	useEffect(() => {
		let live = true;
		loadRef
			.current()
			.then((result) => {
				if (live && result) setLoaded(result);
			})
			.catch(() => {
				if (live) setLoaded({ episodes: null, failed: true });
			});
		return () => {
			live = false;
		};
	}, [id, loadRef]);
	return loaded;
};

/** How far a movie or show is, in words and as a bar. */
const Progress = ({ mark }: { mark: WatchMark }) => {
	const { share, show } = mark;
	return (
		<div className="mt-[1rem] max-w-[44rem]">
			<p className="flex items-baseline gap-[0.9rem] text-base font-semibold">
				{markLine(mark)}
				{show?.total && !mark.done && (
					<span className="text-[0.9rem] font-normal opacity-70">
						{watchedOf(show.watched, show.total)}
					</span>
				)}
			</p>
			{/* Its episodes are loaded by now, so a show's is known too. */}
			<WatchBar share={share!} className="mt-[0.5rem] h-[0.3rem]" />
		</div>
	);
};

/** Marks a movie or a whole show as watched, or as not watched. */
const WatchedButton = ({
	items,
	watched,
	className,
}: {
	/** Null while a show's episodes load. */
	items: readonly Channel[] | null;
	watched: boolean;
	className?: string;
}) => {
	const setWatched = useSetWatched()!;
	const Icon = watched ? Undo2 : Check;
	return (
		<TvButton
			className={className}
			onClick={() => {
				if (items) setWatched(items, !watched).catch(console.error);
			}}
		>
			<Icon aria-hidden className="size-[1.25rem]" />
			{watched ? "Mark as not watched" : "Mark as watched"}
		</TvButton>
	);
};

/** The poster, or the name's first letter when there's none. */
export const Poster = ({
	url,
	name,
	className,
}: {
	url: string | null;
	name: string;
	className?: string;
}) => (
	<div
		className={cn(
			"flex aspect-2/3 w-full shrink-0 items-center justify-center overflow-clip rounded-[0.5rem] bg-[hsl(220_14%_14%)]",
			className
		)}
	>
		{url ? (
			<img src={url} alt="" className="size-full object-cover" />
		) : (
			<span className="text-[4rem] font-semibold">{name.charAt(0).toUpperCase()}</span>
		)}
	</div>
);

/** The year, rating and the like, the ones that are known, on one line. */
export const Facts = ({
	values,
	className,
}: {
	values: readonly (string | null)[];
	className?: string;
}) => (
	<p className={cn("mt-[0.25rem] flex flex-wrap gap-x-[1rem] text-base opacity-70", className)}>
		{values.filter(Boolean).map((value) => (
			<span key={value}>{value}</span>
		))}
	</p>
);

const Credit = ({ label, names }: { label: string; names: string }) => (
	<p className="mt-[0.5rem] max-w-[42rem] truncate text-[0.875rem] leading-[1.25rem]">
		<span className="opacity-70">{label} </span>
		{names}
	</p>
);

/** Play, the buttons a show has too, and the source, which OK steps through when the movie has several. */
const MovieActions = ({
	movie,
	playLabel,
	children,
	onPlay,
}: {
	movie: Channel;
	playLabel: string;
	/** The buttons after Play. */
	children: ReactNode;
	onPlay: (channel: Channel) => void;
}) => {
	const sources = channelSources(movie);
	const [source, setSource] = useRemembered(`source:${movie.id}`, 0);
	const detail = describeSource(sources[source] ?? movie.url);
	return (
		<div className="mt-[1.5rem] flex flex-wrap gap-[0.75rem]">
			<TvButton
				onClick={() => {
					const url = sources[source] ?? movie.url;
					onPlay(url === movie.url ? movie : withSource(movie, url));
				}}
			>
				<Play aria-hidden className="size-[1.25rem] fill-current" />
				{playLabel}
			</TvButton>
			{children}
			{sources.length > 1 && (
				<TvButton
					className="min-w-0"
					onClick={() => setSource((source + 1) % sources.length)}
				>
					<Repeat aria-hidden className="size-[1.25rem] shrink-0" />
					Source {source + 1} of {sources.length}
					{detail && <span className="min-w-0 truncate opacity-70">{detail}</span>}
				</TvButton>
			)}
		</div>
	);
};

const seasonOf = (ep: EpisodePlace): number => ep.season ?? 0;

/** Where an episode sits in the seasons and in its own season's list. */
const placeOf = (episodes: readonly Channel[], at: EpisodePlace) => {
	const seasons = [...new Set(episodes.map(seasonOf))];
	const inSeason = episodes.filter((ep) => seasonOf(ep) === seasonOf(at));
	return {
		season: Math.max(0, seasons.indexOf(seasonOf(at))),
		episode: Math.max(
			0,
			inSeason.findIndex((ep) => ep.episode === at.episode)
		),
		inSeasons: false,
	};
};

/** A show's seasons and the episodes of the season the cursor is on. */
const Episodes = ({
	show,
	episodes,
	start,
	rows,
	onPlay,
}: {
	show: Channel;
	episodes: Channel[];
	/** The episode to open on, instead of where the viewer last was. */
	start?: EpisodePlace;
	/** How many rows the lists show. */
	rows: number;
	onPlay: TvDetailsProps["onPlay"];
}) => {
	const [place, setPlace] = useRemembered(
		`episodes:${show.id}`,
		{ season: 0, episode: 0, inSeasons: false },
		start && placeOf(episodes, start)
	);
	/** The episode whose menu is open, by its place in the season, or -1. */
	const [menuAt, setMenuAt] = useState(-1);
	const marks = useWatchMarks();
	const listsRef = useRef<HTMLDivElement>(null);

	// Xtream providers hand episodes out on request, so the focus comes here
	// from the favorite button once they're in.
	useEffect(
		() => {
			focusTvStart(listsRef.current!);
		},
		// Stryker disable next-line ArrayDeclaration: any constant list runs the effect once, as an empty one does.
		[]
	);

	const seasons = useMemo(
		() =>
			[...new Set(episodes.map(seasonOf))].map((season) => {
				const inSeason = episodes.filter((ep) => seasonOf(ep) === season);
				return {
					season,
					episodes: inSeason,
					watched: inSeason.filter((ep) => marks.ofItem(ep)?.done).length,
				};
			}),
		[episodes, marks]
	);
	const season = seasons[Math.min(place.season, seasons.length - 1)];
	const height = ROW_HEIGHT * rows;
	const menuFor: Channel | undefined = season.episodes[menuAt];

	return (
		<div ref={listsRef} className="mt-auto flex gap-[1rem]">
			{seasons.length > 1 && (
				<TvList
					className="w-[11rem] shrink-0"
					items={seasons}
					label="Seasons"
					itemKey={(s) => String(s.season)}
					active={place.season}
					onActiveChange={(i) => setPlace({ season: i, episode: 0, inSeasons: true })}
					rowHeight={ROW_HEIGHT}
					height={height}
					start={place.inSeasons}
					itemClassName="rounded-[0.5rem]"
					renderItem={(s) => {
						const total = s.episodes.length;
						const done = s.watched === total;
						return (
							<TvTextRow
								label={seasonName(s.season)}
								watched={done}
								end={
									done ? (
										<WatchedIcon className="size-[1.25rem]" />
									) : s.watched > 0 ? (
										`${s.watched} of ${total}`
									) : (
										formatCount(total, "episode")
									)
								}
							/>
						);
					}}
				/>
			)}
			<TvList
				className="min-w-0 flex-1"
				items={season.episodes}
				label={seasonName(season.season)}
				itemKey={(ep) => ep.id}
				active={place.episode}
				onActiveChange={(i) => setPlace({ ...place, episode: i, inSeasons: false })}
				onSelect={(ep, i) => {
					// Also when the cursor never moved from where the show opened.
					setPlace({ ...place, episode: i, inSeasons: false });
					onPlay(ep, episodes);
				}}
				onMenu={(_ep, i) => setMenuAt(i)}
				rowHeight={ROW_HEIGHT}
				height={height}
				start={!place.inSeasons}
				itemClassName="rounded-[0.5rem]"
				renderItem={(ep) => {
					const mark = marks.ofItem(ep);
					return (
						<TvTextRow
							label={episodeLabel(ep)}
							mark={mark}
							end={mark && !mark.done ? timeLeft(mark.left) : undefined}
						/>
					);
				}}
			/>
			{menuFor && (
				<TvWatchMenu
					title={episodeLabel(menuFor)}
					subtitle={[show.name, episodeNumber(menuFor)].filter(Boolean).join(", ")}
					mark={marks.ofItem(menuFor)}
					items={async () => [menuFor]}
					upToHere={season.episodes.slice(0, menuAt + 1)}
					onPlay={(resume) => onPlay(menuFor, episodes, resume)}
					onClose={() => setMenuAt(-1)}
				/>
			)}
		</div>
	);
};

const episodeNumber = ({ season, episode }: Channel): string | null =>
	season != null && episode != null ? `season ${season}, episode ${episode}` : null;
