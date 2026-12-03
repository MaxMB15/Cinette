// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Notice } from "@/components/remote/RemoteControls";
import { remoteControl } from "@/hooks/useRemoteControl";
import { lastPageChannel } from "@/hooks/useRemoteTarget";
import { playThere, takePlaying } from "@/lib/hand-off";
import { libraryOf, remoteSource } from "@/lib/library";
import { readHandOff } from "@/lib/player-prefs";
import { REMOTE_KEEP_MS, channelsQuery } from "@/lib/queries";
import { getMountedPlayer } from "@/lib/remote-target";

/**
 * When this device starts to control another, what plays here stops, and
 * where Settings allows, goes on there from where it got to. Says when the
 * other device couldn't play it. Mounted once, in `App`, where this device
 * controls others.
 */
export const HandOff = () => {
	const queryClient = useQueryClient();
	const [notice, setNotice] = useState<string | null>(null);
	useEffect(
		() => {
			const control = remoteControl();
			// A link that was open already took over before this mounted.
			let handled = control.getState().link?.id;
			// The store calls this as the link connects, before React renders
			// the player page that stops what plays, so what plays is still there.
			return control.subscribe(() => {
				const link = control.getState().link;
				if (link?.phase.phase !== "connected" || link.id === handled) return;
				handled = link.id;
				const source = remoteSource(link.id);
				takePlaying(lastPageChannel(), getMountedPlayer(), performance.now())
					.then((playing) =>
						playing && readHandOff()
							? playThere(playing, {
									name: link.name,
									// The library its screens show, kept as they keep it.
									channels: () =>
										queryClient.fetchQuery({
											...channelsQuery(source),
											gcTime: REMOTE_KEEP_MS,
										}),
									// Asked of the device each time, so it knows the
									// episode it's asked to play.
									episodesOf: (id) =>
										libraryOf(source).getXtreamSeriesEpisodes(id),
									destination: link.destination,
								})
							: null
					)
					.then(setNotice)
					.catch(() => {});
			});
		},
		// Stryker disable next-line ArrayDeclaration: the app has one query client, so the effect runs once whatever the list holds.
		[queryClient]
	);
	return notice && <Notice message={notice} onDismiss={() => setNotice(null)} />;
};
