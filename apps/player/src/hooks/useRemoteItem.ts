// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useDestinationState } from "@/hooks/useDestinationState";
import { playerEpisodes } from "@/lib/episodes";
import { LOCAL, remoteItemId, remoteSource, type Source } from "@/lib/library";
import { REMOTE_KEEP_MS, channelsQuery, seriesEpisodesQuery } from "@/lib/queries";
import type { Link } from "@/lib/remote-control";
import type { Channel } from "@/lib/types";

export interface RemoteItem {
	/** Where the other device's library comes from. */
	source: Source;
	/** What it plays, from its library, or `null` until that has it. It
	 *  lists every source the other device's player does, in the same
	 *  order, and its URL is the one that plays. */
	channel: Channel | null;
	/** Its whole library, which has a playlist's episodes. */
	channels: Channel[];
	/** The episodes of the series it plays an episode of, where it names
	 *  the series. */
	episodes: Channel[];
}

// The lists before they load, kept the same between renders.
const NONE: Channel[] = [];
const NOTHING: RemoteItem = { source: LOCAL, channel: null, channels: NONE, episodes: NONE };

/**
 * The item the device `link` controls plays, as a channel of that device's
 * library, so the player shows its details and sources as it does its own.
 * The library is the one its channel screens loaded, kept as long as they
 * keep it. An episode the library doesn't list, as from an Xtream series,
 * comes from its series' episodes.
 */
export const useRemoteItem = (link: Pick<Link, "id" | "destination"> | null): RemoteItem => {
	const item = useDestinationState(link ? link.destination : null)?.item;
	const source = link ? remoteSource(link.id) : LOCAL;
	const ref = item?.ref;
	const seriesId = item?.seriesId;
	const place = item?.source ?? 0;
	const { data: channels = NONE } = useQuery({
		...channelsQuery(source),
		enabled: ref !== undefined,
		staleTime: Infinity,
		gcTime: REMOTE_KEEP_MS,
	});
	const { data: episodes = NONE } = useQuery({
		// Stryker disable next-line StringLiteral: it only loads with a series, so its placeholder id is never seen.
		...seriesEpisodesQuery(seriesId ?? "", source),
		enabled: seriesId !== undefined,
		staleTime: Infinity,
		gcTime: REMOTE_KEEP_MS,
	});
	const series = seriesId ? episodes : NONE;
	const channel = useMemo(() => {
		const playing = (c: Channel) => remoteItemId(c) === ref;
		const found = channels.find(playing) ?? series.find(playing);
		if (!found) return null;
		// The other device counts the source that plays in this list.
		const sources = playerEpisodes(found, channels, series).availableSources;
		const url = sources[place] ?? found.url;
		return url === found.url ? found : { ...found, url, sourceList: sources };
	}, [channels, series, ref, place]);
	// Without a link there's no item either.
	if (ref === undefined) return NOTHING;
	return { source, channel, channels, episodes: series };
};
