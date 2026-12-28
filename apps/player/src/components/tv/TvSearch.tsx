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
import { MISSING_TEXT } from "./TvHistory";
import type { TvKind } from "./TvKinds";
import { TvList } from "./TvList";
import { POSTER_ROW, POSTER_WIDTH, TvPosterCell } from "./TvPosters";
import { TvButton, TvChannelRow, TvEmpty, TvHeader } from "./ui";
import { useRemembered } from "./tv-nav";

/** The most results of one kind. */
const MAX_RESULTS = 200;
const POSTER_COLUMNS = 8;
const CHANNEL_COLUMNS = 2;
const CHANNEL_ROW = 3.4;
const TAB_WIDTH = 10;
const TAB_HEIGHT = 2.75;
/** What's left under the header, the field and the kinds. */
const RESULTS_HEIGHT = 25.5;

/** `kind` is the one the viewer picked, by name. */
// Stryker disable next-line BooleanLiteral: with no text there are no results to be in, and typing sets it.
const START = { text: "", kind: null as string | null, item: 0, inResults: false };

const HISTORY_LIMIT = 40;

/** What a history entry shows as: an episode as its show, and anything else as itself. */
const titleOf = (entry: WatchHistoryEntry): string => entry.seriesTitle ?? entry.channelName;

/** The newest movies and shows of the history, each show once, as many as fit in a row. */
const watchedLately = (entries: readonly WatchHistoryEntry[]): WatchHistoryEntry[] => {
	const titles = new Map<string, WatchHistoryEntry>();
	for (const entry of entries) {
		if (entry.contentType !== "movie" && entry.contentType !== "series") continue;
		const key = `${entry.contentType}:${titleKey(titleOf(entry))}`;
		if (!titles.has(key)) titles.set(key, entry);
	}
	return [...titles.values()].slice(0, POSTER_COLUMNS);
};

const Label = ({ children }: { children: string }) => (
	<h2 className="mb-[0.5rem] text-[0.9rem] leading-[1.2rem] font-medium opacity-70">
		{children}
	</h2>
);

/** What an empty search offers: how to speak, what was searched for, and what was watched. */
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
	const [active, setActive] = useState(0);
	return (
		<div className="mt-[1rem] flex flex-col gap-[1.5rem]">
			{isFireTv() && (
				<p className="flex items-center gap-[0.75rem] text-base opacity-85">
					<Mic aria-hidden className="size-[1.25rem]" />
					Press OK, then hold the microphone button on your remote and say it.
				</p>
			)}
			{recent.length > 0 && (
				<div>
					<Label>Searched before</Label>
					<div className="flex gap-[0.5rem] overflow-clip">
						{recent.map((text) => (
							<TvButton
								key={text}
								className="max-w-[14rem]"
								onClick={() => onSearch(text)}
							>
								<Clock aria-hidden className="size-[1rem] opacity-70" />
								<span className="min-w-0 truncate">{text}</span>
							</TvButton>
						))}
					</div>
				</div>
			)}
			{lately.length > 0 && (
				<div>
					<Label>Watched lately</Label>
					<TvList
						items={lately}
						label="Watched lately"
						itemKey={(entry) => entry.channelId}
						active={active}
						onActiveChange={setActive}
						onSelect={(entry) => onOpenEntry(entry)}
						rowHeight={POSTER_ROW}
						height={POSTER_ROW}
						columns={POSTER_COLUMNS}
						columnWidth={POSTER_WIDTH}
						itemClassName="rounded-[0.375rem]"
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
					<p role="status" className="mt-[0.5rem] text-base opacity-70">
						{lately[active]?.channelId === missingId && MISSING_TEXT}
					</p>
				</div>
			)}
		</div>
	);
};

/**
 * Search: one field over the whole page, which OK opens the system's keyboard
 * and microphone on. The kinds and their results are below it, so nothing on
 * the way between the results and the rail crosses the field, and Left and
 * Right are free to move its caret.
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
	const live = kind?.items[0].contentType === "live";
	const searching = place.text.trim() !== "";
	const inResults = place.inResults && kind !== undefined;

	const setText = (text: string) => setPlace({ ...place, text, item: 0, inResults: false });

	return (
		<div className="flex h-full flex-col">
			<TvHeader title="Search" />
			<div className="px-[1.5rem]">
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
					lead={<Search aria-hidden className="mr-[0.9rem] size-[1.4rem] shrink-0" />}
					className="h-[3.5rem] rounded-[0.7rem] bg-white/10 px-[1.2rem] text-[1.3rem] leading-[1.8rem] font-medium"
				/>
				{!searching && (
					<Before onSearch={setText} onOpenEntry={onOpenEntry} missingId={missingId} />
				)}
				{searching && kind && (
					<>
						<TvList
							className="my-[0.25rem]"
							items={found}
							label="Kinds"
							itemKey={(k) => k.name}
							active={kindAt}
							onActiveChange={(i) =>
								setPlace({
									...place,
									kind: found[i].name,
									item: 0,
									inResults: false,
								})
							}
							onSelect={() => focusTvStart(resultsRef.current!)}
							rowHeight={TAB_HEIGHT}
							height={TAB_HEIGHT}
							columns={found.length}
							columnWidth={TAB_WIDTH}
							itemClassName="rounded-[0.5rem]"
							renderItem={(k) => (
								<div className="flex h-full items-center justify-center gap-[0.5rem] text-base font-medium">
									{k.name}
									<span className="text-[0.8rem] tabular-nums opacity-70">
										{k.items.length}
									</span>
								</div>
							)}
						/>
						<div ref={resultsRef}>
							<TvList
								items={kind.items}
								label={kind.name}
								itemKey={(item) => item.id}
								active={place.item}
								onActiveChange={(item) =>
									setPlace({ ...place, kind: kind.name, item, inResults: true })
								}
								onSelect={(item) => {
									addRecentSearch(place.text);
									onOpen(item);
								}}
								onMenu={live ? undefined : onMenu}
								rowHeight={live ? CHANNEL_ROW : POSTER_ROW}
								height={RESULTS_HEIGHT}
								columns={live ? CHANNEL_COLUMNS : POSTER_COLUMNS}
								columnWidth={live ? 27.75 : POSTER_WIDTH}
								start={inResults}
								itemClassName={live ? "rounded-[0.5rem]" : "rounded-[0.375rem]"}
								renderItem={(item) =>
									live ? (
										<TvChannelRow channel={item} />
									) : (
										<TvPosterCell channel={item} mark={markOf(item)} />
									)
								}
							/>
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
