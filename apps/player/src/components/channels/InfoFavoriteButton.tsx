// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLibrarySource } from "@/hooks/useLibrary";
import { channelsQuery, toggleFavoriteIn } from "@/lib/queries";
import { FavoriteButton } from "./ChannelCard";

/**
 * The heart in an info drawer for item `channelId` of the library the drawer
 * shows: this device's, or that of the device this one controls. It shows
 * the mark in that library's channel list, so a change made anywhere else,
 * as from a controller, shows here too. An item the list doesn't have shows
 * no heart.
 */
export const InfoFavoriteButton = ({ channelId }: { channelId: string }) => {
	const source = useLibrarySource();
	const queryClient = useQueryClient();
	// The list the channel screens or the player loaded. The drawer never loads it.
	const { data } = useQuery({ ...channelsQuery(source), enabled: false });
	const [failed, setFailed] = useState(false);
	const channel = data?.find((c) => c.id === channelId);
	if (!channel) return null;

	const toggle = () => {
		setFailed(false);
		void toggleFavoriteIn(queryClient, source, channelId).catch(() => setFailed(true));
	};

	return (
		<>
			{failed && (
				<span role="alert" className="text-xs text-red-500">
					Couldn&apos;t change the favorites.
				</span>
			)}
			<FavoriteButton
				isFavorite={channel.isFavorite}
				onToggle={toggle}
				className="h-7 w-7 rounded-md hover:bg-accent transition-colors"
				iconClassName="h-4 w-4"
			/>
		</>
	);
};
