// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useDeferredValue, useMemo, useRef, useState } from "react";
import { Clock, Mic, Search } from "lucide-react";
import { useWatchHistory } from "@/hooks/useWatchHistory";
import { useCardMarks } from "@/hooks/useWatchMarks";
import { titleKey } from "@/lib/channels";
import { isFireTv } from "@/lib/platform";
import { addRecentSearch, readRecentSearches } from "@/lib/recent-searches";
import { searchByName } from "@/lib/search";
import { NO_CORRECTIONS } from "@/lib/text-input";
import { TV_START_ATTRIBUTE, focusTvStart } from "@/lib/tv-focus";
import type { Channel, WatchHistoryEntry } from "@/lib/types";
import { TvField } from "./TvField";
import { TvGroupList } from "./TvGroups";
import { MISSING_TEXT } from "./TvHistory";
import type { TvKind } from "./TvKinds";
import { TvList } from "./TvList";
import { POSTER_ROW, POSTERS_BESIDE, POSTERS_WIDE, TvPosterCell, TvPosterGrid } from "./TvPosters";
import { COLUMN_HEIGHT, TvChannelRow, TvEmpty, TvHeader, TvTextRow } from "./ui";
import { useRemembered } from "./tv-nav";

/** The most results of one kind. */
const MAX_RESULTS = 200;
const CHANNEL_ROW = 3.4;
const RECENT_ROW = 2.75;
/** What the heading over a column takes of it. */
const ABOVE_COLUMN = 1.8;

/** `kind` is the one the viewer picked, by name. */
// Stryker disable next-line BooleanLiteral: with no text there are no results to be in, and typing sets it.
const START = { text: "", kind: null as string | null, item: 0, inResults: false };

const HISTORY_LIMIT = 40;

/** What a history entry shows as: an episode as its show, and anything else as itself. */
const titleOf = (entry: WatchHistoryEntry): string => entry.seriesTitle ?? entry.channelName;

/** The newest movies and shows of the history, each show once, as many as the page shows. */
const watchedLately = (entries: readonly WatchHistoryEntry[]): WatchHistoryEntry[] => {
	const titles = new Map<string, WatchHistoryEntry>();
	for (const entry of entries) {
		if (entry.contentType !== "movie" && entry.contentType !== "series") continue;
		const key = `${entry.contentType}:${titleKey(titleOf(entry))}`;
		if (!titles.has(key)) titles.set(key, entry);
	}
	return [...titles.values()].slice(0, 2 * POSTERS_WIDE);
};

const Heading = ({ children }: { children: string }) => (
	<p className="h-[1.8rem] px-[0.75rem] pt-[0.4rem] text-[0.7rem] leading-[0.9rem] font-semibold tracking-[0.09em] uppercase opacity-60">
		{children}
	</p>
);

/** What an empty search offers: what was searched for before, beside what was watched. */
const Before = ({
	onSearch,
	onOpenEntry,
	missingId,
}: {
	onSearch: (text: string) => void;
	onOpenEntry: (entry: WatchHistoryEntry) => void;
	missingId: string | null;
}) => {
	const markOf = useCardMarks();
	const [recent] = useState(readRecentSearches);
	const { entries } = useWatchHistory(
		HISTORY_LIMIT,
		undefined,
		"[TvSearch] failed to fetch history:"
	);
	const lately = useMemo(() => watchedLately(entries), [entries]);
	const [recentAt, setRecentAt] = useState(0);
	const [latelyAt, setLatelyAt] = useState(0);
	return (
		<>
			{recent.length > 0 && (
				<div className="w-[13rem] shrink-0">
					<Heading>Searched before</Heading>
					<TvList
						items={recent}
						label="Searched before"
						// Stryker disable next-line ArrowFunction: without keys React goes by the place, which gives the same rows.
						itemKey={(text) => text}
						active={recentAt}
						onActiveChange={setRecentAt}
						onSelect={onSearch}
						rowHeight={RECENT_ROW}
						height={COLUMN_HEIGHT - ABOVE_COLUMN}
						itemClassName="rounded-[0.5rem]"
						renderItem={(text) => (
							<TvTextRow
								lead={
									<Clock
										aria-hidden
										className="size-[0.95rem] shrink-0 opacity-60"
									/>
								}
								label={text}
							/>
						)}
					/>
				</div>
			)}
			{lately.length > 0 && (
				<div className="min-w-0 flex-1">
					<Heading>Watched lately</Heading>
					<TvPosterGrid
						items={lately}
						label="Watched lately"
						itemKey={(entry) => entry.channelId}
						active={latelyAt}
						onActiveChange={setLatelyAt}
						onSelect={(entry) => onOpenEntry(entry)}
						height={2 * POSTER_ROW}
						columns={recent.length > 0 ? POSTERS_BESIDE : POSTERS_WIDE}
						renderItem={(entry) => (
							<TvPosterCell
								mark={markOf({
									name: titleOf(entry),
									contentType: entry.contentType,
								})}
								channel={{
									name: titleOf(entry),
									logoUrl: entry.channelLogo ?? undefined,
								}}
							/>
						)}
					/>
					<p role="status" className="mt-[0.5rem] px-[0.75rem] text-base opacity-70">
						{lately[latelyAt]?.channelId === missingId && MISSING_TEXT}
					</p>
				</div>
			)}
		</>
	);
};

/**
 * Search: a field in the title's place, which OK opens the system's keyboard
 * and microphone on. The kinds and their results are columns below it, as on
 * the other pages, so nothing on the way between the results and the rail
 * crosses the field, and Left and Right are free to move its caret.
 */
export const TvSearch = ({
	kinds,
	loadingRest,
	onOpen,
	onMenu,
	onOpenEntry,
	missingId = null,
}: {
	/** The channels, the movies and the shows. */
	kinds: readonly TvKind[];
	/** The movies and shows aren't there yet. */
	loadingRest: boolean;
	onOpen: (item: Channel) => void;
	/** Opens a movie's or show's menu. */
	onMenu: (item: Channel) => void;
	onOpenEntry: (entry: WatchHistoryEntry) => void;
	/** The history entry that had nothing to open when OK was pressed on it. */
	missingId?: string | null;
}) => {
	const [place, setPlace] = useRemembered("search", START);
	const markOf = useCardMarks();
	const resultsRef = useRef<HTMLDivElement>(null);
	const deferred = useDeferredValue(place.text);
	const found = useMemo(() => {
		const search = (typos: boolean) =>
			kinds
				.map((kind) => ({
					name: kind.name,
					items: searchByName(kind.items, deferred, typos).slice(0, MAX_RESULTS),
				}))
				.filter((kind) => kind.items.length > 0);
		// Not kind by kind, so what's only a movie doesn't bring up channels
		// that are spelled a little like it.
		const exact = search(false);
		return exact.length > 0 ? exact : search(true);
	}, [kinds, deferred]);
	// A new search stays on the kind the viewer picked. While that kind has no
	// results, the first one with some shows, and the pick comes back later.
	const kindAt = Math.max(
		found.findIndex((kind) => kind.name === place.kind),
		0
	);
	const kind = found[kindAt];
	const searching = place.text.trim() !== "";
	const inResults = place.inResults && kind !== undefined;
	const results = kind && {
		items: kind.items,
		label: kind.name,
		itemKey: (item: Channel) => item.id,
		active: place.item,
		onActiveChange: (item: number) =>
			setPlace({ ...place, kind: kind.name, item, inResults: true }),
		onSelect: (item: Channel) => {
			addRecentSearch(place.text);
			onOpen(item);
		},
		start: inResults,
	};

	const setText = (text: string) => setPlace({ ...place, text, item: 0, inResults: false });

	return (
		<div className="flex h-full flex-col">
			<TvHeader>
				<TvField
					type="text"
					role="searchbox"
					aria-label="Search for a channel, movie or show"
					placeholder="Channel, movie or show"
					{...NO_CORRECTIONS}
					{...(inResults ? {} : { [TV_START_ATTRIBUTE]: "" })}
					value={place.text}
					onChange={(e) => setText(e.target.value)}
					onDone={() => {
						if (resultsRef.current) focusTvStart(resultsRef.current);
					}}
					lead={
						<Search
							aria-hidden
							className="mr-[0.65rem] size-[1.1rem] shrink-0 opacity-80"
						/>
					}
					trail={
						isFireTv() && (
							<Mic
								aria-hidden
								className="ml-[0.65rem] size-[1.05rem] shrink-0 opacity-60"
							/>
						)
					}
					className="h-[2.5rem] w-[38rem] rounded-[0.5rem] bg-white/10 px-[0.8rem] text-[1.05rem] leading-[1.4rem] font-medium"
				/>
			</TvHeader>
			<div className="flex gap-[1rem] px-[1.5rem]">
				{!searching && (
					<Before onSearch={setText} onOpenEntry={onOpenEntry} missingId={missingId} />
				)}
				{searching && results && (
					<>
						<TvGroupList
							label="Kinds"
							groups={found.map(({ name, items }) => ({
								id: name,
								name,
								channelCount: items.length,
							}))}
							active={kindAt}
							onActiveChange={(i) =>
								setPlace({
									...place,
									kind: found[i].name,
									item: 0,
									inResults: false,
								})
							}
							start={false}
						/>
						<div ref={resultsRef} className="flex min-w-0 flex-1">
							{kind.items[0].contentType === "live" ? (
								<TvList
									{...results}
									className="w-[30rem]"
									rowHeight={CHANNEL_ROW}
									height={COLUMN_HEIGHT}
									itemClassName="rounded-[0.5rem]"
									renderItem={(item) => <TvChannelRow channel={item} />}
								/>
							) : (
								<TvPosterGrid
									{...results}
									onMenu={onMenu}
									columns={POSTERS_BESIDE}
									renderItem={(item) => (
										<TvPosterCell channel={item} mark={markOf(item)} />
									)}
								/>
							)}
						</div>
					</>
				)}
				{searching && !kind && (
					<div className="h-[20rem]">
						<TvEmpty
							title={
								loadingRest
									? "Loading movies and series"
									: `Nothing called "${place.text.trim()}"`
							}
						/>
					</div>
				)}
			</div>
		</div>
	);
};
