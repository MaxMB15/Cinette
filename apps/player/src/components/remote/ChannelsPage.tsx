// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { ChannelList } from "@/components/channels/ChannelList";
import { TOUCH, useLeave } from "@/components/remote/RemoteControls";
import { RemoteAway, useAway } from "@/components/remote/RemoteAway";
import { RemoteLibrary } from "@/components/remote/RemoteLibrary";
import { TvBrowse } from "@/components/tv/TvBrowse";
import { Button } from "@/components/ui/button";
import { useRemoteControl } from "@/hooks/useRemoteControl";
import type { Link } from "@/lib/remote-control";
import { controlsOthers } from "@/lib/platform";

/**
 * The channels page: this device's channels, or, while another device is
 * the one that plays, that device's, since its ids and channels are its own.
 * A device that sends its library shows in the same screens as this one's.
 * An older one can't, so the page asks for it to be updated. While Cinette
 * isn't open there, the page says so. A TV doesn't control others and has its
 * own screens.
 */
export const ChannelsPage = () => (controlsOthers() ? <ChannelsOrRemote /> : <TvBrowse />);

const ChannelsOrRemote = () => {
	const { link } = useRemoteControl();
	// Kept here, since the library's screen goes with the link.
	const { leave, failed } = useLeave();
	const away = useAway(link);
	const remote = link?.phase.phase === "connected" || link?.phase.phase === "reconnecting";
	return (
		<>
			{failed}
			{!remote ? (
				<ChannelList />
			) : away ? (
				<RemoteAway link={link} onLeave={leave} />
			) : link.features.includes("library") ? (
				<RemoteLibrary key={link.id} link={link} onLeave={leave} />
			) : (
				<UpdateNeeded link={link} onLeave={leave} />
			)}
		</>
	);
};

/** What shows for a device too old to send its library. */
const UpdateNeeded = ({ link, onLeave }: { link: Link; onLeave: () => void }) => (
	<div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
		<p className="text-sm text-muted-foreground">
			Update Cinette on <bdi>{link.name}</bdi> to control it from here.
		</p>
		<Button variant="outline" size="sm" className={TOUCH} onClick={onLeave}>
			Disconnect
		</Button>
	</div>
);
