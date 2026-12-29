// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { HistoryIcon, X } from "lucide-react";
import { NoticePanel, TV_NOTICE_BUTTON } from "@/components/remote/NoticePanel";
import { BUTTON, ICON_BUTTON } from "@/components/remote/RemoteControls";
import { DIALOG_MUTED } from "@/components/ui/dialog-card";
import { useRemoteControl } from "@/hooks/useRemoteControl";
import { useTauriEvent } from "@/hooks/useRemoteTarget";
import { formatTime } from "@/lib/format";
import { playbackKey } from "@/lib/playback";
import { controlsOthers, getPlatform } from "@/lib/platform";
import { LOCAL, historyKey, showFavorites } from "@/lib/queries";
import { writtenText } from "@/lib/remote-transfer";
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
 * the other device's last item matched one here, it names the item and the
 * place saved here, and offers to continue it. Nothing plays until that's
 * chosen, and then it starts from the place saved by then. While this
 * device controls another, Continue would play here, not there, so the
 * item isn't offered.
 */
export const HistoryImportedNotice = () =>
	controlsOthers() ? <ControllerNotice /> : <ImportedNotice controlling={false} />;

/** On a device that can control others: the notice, told whether it does
 *  now. A TV controls none, so it doesn't follow links. */
const ControllerNotice = () => {
	const { link } = useRemoteControl();
	return (
		<ImportedNotice
			controlling={link?.phase.phase === "connected" || link?.phase.phase === "reconnecting"}
		/>
	);
};

const ImportedNotice = ({ controlling }: { controlling: boolean }) => {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	// The import shown, and the place its button names, read as Continue
	// reads it.
	const [shown, setShown] = useState<{ imported: RemoteHistoryImported; at?: number } | null>(
		null
	);
	useTauriEvent<RemoteHistoryImported>("remote://history-imported", (event) => {
		void queryClient.invalidateQueries({ queryKey: historyKey() });
		// Nothing else about the channels changed, and a big library takes a
		// TV a while to load.
		showFavorites(queryClient, LOCAL, new Map(event.favorites.map((id) => [id, true])));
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
	const channel = controlling ? undefined : imported.channel;
	const place = at ? ` at ${formatTime(at)}` : "";
	const written = writtenText(imported.report);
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
		>
			<div className="min-w-0 flex-1">
				<p className="text-sm font-semibold leading-tight">
					History added from <bdi>{imported.from || "another device"}</bdi>
				</p>
				{written && <p className={cn("mt-0.5 text-xs", DIALOG_MUTED)}>{written}</p>}
				{channel && (
					<p className={cn("mt-0.5 text-xs", DIALOG_MUTED)}>
						<bdi>{channel.name}</bdi>
						{place}
					</p>
				)}
			</div>
			{channel && (
				<button
					type="button"
					aria-label={`Continue watching ${channel.name}${place}`}
					className={cn(
						BUTTON,
						"shrink-0 font-semibold bg-primary text-primary-foreground hover:bg-primary/90",
						TV_NOTICE_BUTTON,
						"tv:bg-white/10 tv:px-[1rem]"
					)}
					onClick={() => void resume(channel)}
				>
					Continue
				</button>
			)}
			{/* On a TV it goes by itself, or with Back while it has the focus. */}
			{getPlatform() !== "tv" && (
				<button
					type="button"
					aria-label="Dismiss"
					className={cn(
						ICON_BUTTON,
						"shrink-0 rounded-md text-muted-foreground hover:text-foreground focus-visible:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
					)}
					onClick={() => setShown(null)}
				>
					<X className="h-4 w-4" aria-hidden />
				</button>
			)}
		</NoticePanel>
	);
};
