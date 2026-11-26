// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { LiveInfoDrawer } from "@/components/channels/LiveInfoDrawer";
import { MovieInfoDrawer } from "@/components/channels/MovieInfoDrawer";
import { SeriesDetailModal } from "@/components/channels/SeriesDetailModal";
import { seriesTitleOf } from "@/lib/channels";
import { isSameEpisode } from "@/lib/episodes";
import type { Channel, OmdbData, WhatsonData } from "@/lib/types";

interface PlayerInfoProps {
	/** What plays. */
	channel: Channel;
	/** The show's episodes, for an episode. */
	episodes: Channel[];
	/** The id the show's downloads are grouped under. */
	seriesChannelId: string;
	onClose: () => void;
	/** Plays another source of what plays, from where it is. */
	onSwitchSource: (url: string) => void;
	/** Plays something else picked in the drawer. */
	onPlay: (channel: Channel) => void;
	prefetchedOmdbData?: OmdbData | null;
	prefetchedWhatsonData?: WhatsonData | null;
}

/**
 * The player's info drawer for what plays: a movie's details, a show's
 * episodes or a live channel's guide. A pick in it closes it. Another copy
 * of what plays, as from another provider, plays as another source of it,
 * and the source that plays already keeps playing.
 */
export const PlayerInfo = ({
	channel,
	episodes,
	seriesChannelId,
	onClose,
	onSwitchSource,
	onPlay,
	...details
}: PlayerInfoProps) => {
	const pick = (picked: Channel, same: boolean) => {
		onClose();
		if (!same) onPlay(picked);
		else if (picked.url !== channel.url) onSwitchSource(picked.url);
	};
	switch (channel.contentType) {
		case "series":
			return (
				<SeriesDetailModal
					showTitle={seriesTitleOf(channel)}
					episodes={episodes}
					seriesChannelId={seriesChannelId}
					onClose={onClose}
					currentUrl={channel.url}
					onPlay={(ep) => pick(ep, isSameEpisode(ep, channel))}
					{...details}
				/>
			);
		case "movie":
			return (
				<MovieInfoDrawer
					movie={channel}
					onClose={onClose}
					onPlay={(movie) => pick(movie, movie.id === channel.id)}
					{...details}
				/>
			);
		case "live":
			return <LiveInfoDrawer channel={channel} onClose={onClose} />;
		default:
			// A recording has no info.
			return null;
	}
};
