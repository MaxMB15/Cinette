// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { HistoryIcon, X } from "lucide-react";
import { NoticePanel, TV_NOTICE_BUTTON } from "@/components/remote/NoticePanel";
import { useTauriEvent } from "@/hooks/useRemoteTarget";
import { formatTime } from "@/lib/format";
import { playbackKey } from "@/lib/playback";
import { getPlatform } from "@/lib/platform";
import { channelsQuery, historyKey } from "@/lib/queries";
import { applyRemoteCommand, getMountedPlayer, waitForMountedPlayer } from "@/lib/remote-target";
import { getPlaybackPosition, mpvStop, type RemoteHistoryImported } from "@/lib/tauri";
import type { Channel } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Where `channel` would continue here: the place saved for it now, or
 *  undefined to start from the beginning. */
const savedPlace = async (channel: Channel): Promise<number | undefined> => {
	const key = playbackKey(channel);
	const saved = key ? await getPlaybackPosition(key).catch(() => undefined) : undefined;
	return saved && !saved.finished ? saved.positionSeconds : undefined;
};

/**
 * Says history from another device was added here, and loads the history,
 * favorites and pinned groups again, so they show without a restart. When
 * the other device's last item matched one here, it offers to continue it
 * at the place saved here, which the button names. Nothing plays until
 * that's chosen, and then it starts from the place saved by then.
 */
export const HistoryImportedNotice = () => {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	// The import shown, and the place its button names, read as Continue
	// reads it.
	const [shown, setShown] = useState<{ imported: RemoteHistoryImported; at?: number } | null>(
		null
	);
	useTauriEvent<RemoteHistoryImported>("remote://history-imported", (event) => {
		void queryClient.invalidateQueries({ queryKey: historyKey() });
		void queryClient.invalidateQueries({ queryKey: channelsQuery().queryKey });
		void queryClient.invalidateQueries({ queryKey: ["local", "pinnedGroups"] });
		setShown({ imported: event });
		if (!event.channel) return;
		void savedPlace(event.channel).then((at) =>
			// A newer import may have taken its place meanwhile.
			setShown((current) => (current?.imported === event ? { imported: event, at } : current))
		);
	});
	if (!shown) return null;
	const { imported, at } = shown;
	const channel = imported.channel;
	const resume = async (channel: Channel) => {
		setShown(null);
		// It may have been watched here since the button showed.
		const startAt = await savedPlace(channel);
		await applyRemoteCommand(
			{ action: "load", itemId: channel.id, startAt },
			{
				player: getMountedPlayer(),
				findChannel: () => channel,
				openPlayer: () => navigate("/player"),
				waitForPlayer: waitForMountedPlayer,
				stopWithoutPlayer: mpvStop,
			}
		).catch(() => {});
	};
	// With Continue, it takes the focus on a TV, so the D-pad can reach it.
	return (
		<NoticePanel
			shown={imported}
			onDismiss={() => setShown(null)}
			action={!!channel}
			icon={HistoryIcon}
			className="fixed left-1/2 -translate-x-1/2 bottom-4 z-10000 flex flex-wrap items-center gap-3 rounded-md border border-border bg-card px-4 py-2 text-sm shadow-xl max-w-[calc(100vw-2rem)] break-words"
		>
			<span>
				Added history from <bdi>{imported.from || "another device"}</bdi>.
			</span>
			{channel && (
				<button
					type="button"
					className={cn(
						"px-3 py-1 text-xs rounded-md bg-primary text-primary-foreground hover:bg-primary/90",
						TV_NOTICE_BUTTON,
						"tv:bg-white/10 tv:px-[1rem]"
					)}
					onClick={() => void resume(channel)}
				>
					Continue watching <bdi>{channel.name}</bdi>
					{at ? ` at ${formatTime(at)}` : ""}
				</button>
			)}
			{/* On a TV it goes by itself, or with Back while it has the focus. */}
			{getPlatform() !== "tv" && (
				<button
					type="button"
					aria-label="Dismiss"
					className="text-muted-foreground hover:text-foreground"
					onClick={() => setShown(null)}
				>
					<X className="h-4 w-4" aria-hidden />
				</button>
			)}
		</NoticePanel>
	);
};
