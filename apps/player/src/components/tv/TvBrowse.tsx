// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { useCatalog } from "@/hooks/useCatalog";
import { useChannels } from "@/hooks/useChannels";
import { useAllHidden } from "@/hooks/useHideGroups";
import { useHistoryStaleOnLeave } from "@/hooks/useWatchHistory";
import { seriesTitleOf, titleKey } from "@/lib/channels";
import { sortEpisodes } from "@/lib/episodes";
import { setZapList } from "@/lib/tv-zap";
import type { Channel, WatchHistoryEntry } from "@/lib/types";
import { TvDetails } from "./TvDetails";
import { TvFavorites } from "./TvFavorites";
import { TvHistory } from "./TvHistory";
import type { TvKind } from "./TvKinds";
import { TvLive } from "./TvLive";
import { TvPosters } from "./TvPosters";
import { TvSearch } from "./TvSearch";
import { TvButton, TvEmpty } from "./ui";
import { useRemembered, useTvNav } from "./tv-nav";

/**
 * The favorites of each kind. Finding them takes a look at the whole library,
 * so it waits until they're opened.
 */
const BrowseFavorites = ({
	kinds,
	series,
	onOpen,
}: {
	kinds: readonly TvKind[];
	series: readonly Channel[];
	onOpen: (item: Channel, list: readonly Channel[]) => void;
}) => {
	const groups = useMemo(() => {
		const favoriteShows = new Set(
			series.filter((ch) => ch.isFavorite).map((ch) => titleKey(seriesTitleOf(ch)))
		);
		// A show counts if any of its episodes is a favorite.
		const isFavorite = (ch: Channel) =>
			ch.contentType === "series" ? favoriteShows.has(titleKey(ch.name)) : ch.isFavorite;
		return kinds.map((kind) => ({ ...kind, items: kind.items.filter(isFavorite) }));
	}, [kinds, series]);
	return <TvFavorites groups={groups} onOpen={onOpen} />;
};

/** The channels page on a TV: the section the rail has open, and a movie or show opened from it. */
export const TvBrowse = () => {
	const { section, openSection } = useTvNav();
	const { channels, loadingRest, loading, loadFailed, refreshProviders, refreshChannels } =
		useChannels();
	const { allHidden, checking } = useAllHidden(channels.length === 0);
	const { byType, movieTitles, seriesShows, episodesOf, openHistoryEntry } = useCatalog(channels);
	const navigate = useNavigate();
	const [details, setDetails] = useRemembered<Channel | null>("details", null);
	const [opening, setOpening] = useState(false);
	const [missingId, setMissingId] = useState<string | null>(null);
	useHistoryStaleOnLeave();

	const kinds = useMemo(
		() => [
			{ name: "Live TV", items: byType.live },
			{ name: "Movies", items: movieTitles },
			{ name: "Series", items: seriesShows },
		],
		[byType.live, movieTitles, seriesShows]
	);

	const play = (channel: Channel, episodes?: Channel[]) =>
		navigate("/player", {
			state: {
				url: channel.url,
				channelName: channel.name,
				channel,
				...(episodes ? { seriesEpisodes: sortEpisodes(episodes) } : {}),
			},
		});

	const playChannel = (channel: Channel, list: readonly Channel[]) => {
		setZapList(list);
		play(channel);
	};

	const open = (item: Channel, list?: readonly Channel[]) => {
		if (item.contentType === "movie" || item.contentType === "series") setDetails(item);
		else playChannel(item, list ?? byType.live);
	};

	const openEntry = (entry: WatchHistoryEntry) => {
		if (opening) return;
		const missing = () => setMissingId(entry.channelId);
		setMissingId(null);
		openHistoryEntry(entry, {
			playEpisode: play,
			pickEpisode: (showTitle, _episodes, seriesChannelId) => {
				const show = seriesShows.find(
					(s) => s.id === seriesChannelId || s.name === showTitle
				);
				if (show) setDetails(show);
				else missing();
			},
			showMovie: setDetails,
			setLoading: setOpening,
			onMissing: missing,
			playLive: (channel) => playChannel(channel, byType.live),
			playOther: missing,
		});
	};

	// The live channels are here first. Live TV shows them, and the search finds
	// them, while the rest loads.
	const waiting = loadingRest && section !== "live" && section !== "search";
	// With every group hidden, each section offers to choose them.
	if ((channels.length === 0 && !allHidden) || waiting) {
		const busy = <TvEmpty title={waiting ? "Loading your library" : "Loading channels"} />;
		if (loading) return busy;
		if (loadFailed) {
			return (
				<TvEmpty title="Couldn't load your channels">
					<TvButton
						onClick={() => {
							void refreshProviders();
							void refreshChannels();
						}}
					>
						Try again
					</TvButton>
				</TvEmpty>
			);
		}
		if (loadingRest || checking) return busy;
		return (
			<TvEmpty title="Add a provider to see channels here">
				<TvButton onClick={() => openSection("settings")}>Go to Settings</TvButton>
			</TvEmpty>
		);
	}

	return (
		<>
			{section === "search" && (
				<TvSearch kinds={kinds} loadingRest={loadingRest} onOpen={(item) => open(item)} />
			)}
			{section === "live" && <TvLive live={byType.live} onPlay={playChannel} />}
			{section === "movie" && (
				<TvPosters
					title="Movies"
					contentType="movie"
					items={movieTitles}
					onOpen={(item) => open(item)}
				/>
			)}
			{section === "series" && (
				<TvPosters
					title="Series"
					contentType="series"
					items={seriesShows}
					onOpen={(item) => open(item)}
				/>
			)}
			{section === "favorites" && (
				<BrowseFavorites kinds={kinds} series={byType.series} onOpen={open} />
			)}
			{section === "history" && (
				<TvHistory onOpen={openEntry} opening={opening} missingId={missingId} />
			)}
			{details && (
				<TvDetails
					item={details}
					onClose={() => setDetails(null)}
					onPlay={play}
					episodesOf={episodesOf}
				/>
			)}
		</>
	);
};
