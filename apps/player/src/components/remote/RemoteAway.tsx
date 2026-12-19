// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/** What shows while Cinette isn't open on the device this one controls. */

import { useId, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { House } from "lucide-react";
import { DIALOG_MUTED, DialogButton } from "@/components/ui/dialog-card";
import { useDestinationState } from "@/hooks/useDestinationState";
import { useRemoteItem } from "@/hooks/useRemoteItem";
import { resumePoint, type PlaybackStatus } from "@/lib/destination";
import { formatTime } from "@/lib/format";
import { findOwn, playHere, type Own } from "@/lib/hand-off";
import { LOCAL, libraryOf } from "@/lib/library";
import { channelsQuery } from "@/lib/queries";
import type { Link } from "@/lib/remote-control";
import { deviceWord } from "@/lib/remote-devices";
import { cn } from "@/lib/utils";

/** The states in which something plays there, as on an iPhone, whose sound
 *  goes on without Cinette on its screen. */
const PLAYS: ReadonlySet<PlaybackStatus> = new Set(["opening", "playing", "buffering"]);

/** Whether {@link RemoteAway} takes the place of the library and the player
 *  of the device `link` controls: Cinette isn't open there, and nothing plays. */
export const useAway = (link: Link | null): boolean => {
	const state = useDestinationState(link ? link.destination : null);
	return link !== null && link.away && !PLAYS.has(state!.status);
};

/** Beside the device's name, for as long as Cinette isn't open on it. */
export const AwayPill = () => (
	<span className="shrink-0 rounded-full bg-amber-400/15 px-2.5 py-1 text-[0.8125rem] leading-4 font-semibold whitespace-nowrap text-amber-200">
		Cinette isn't open there
	</span>
);

/** Bigger than in a dialog, since there's a whole page for them. */
const BUTTON = cn("sm:h-12 sm:px-6 sm:text-base");

/** What's paused there: its title, and where, or 0 for a live channel. */
interface Paused {
	title: string;
	at: number;
}

/**
 * In place of the library and the player of the device `link` controls while
 * Cinette isn't open there: what it left paused, a way to play that here, and
 * `onLeave`, which disconnects. It goes once Cinette is open there again.
 */
export const RemoteAway = ({
	link,
	onLeave,
	className,
}: {
	link: Link;
	onLeave: () => void;
	className?: string;
}) => {
	const titleId = useId();
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const state = useDestinationState(link.destination);
	const { source, channel } = useRemoteItem(link);
	const { data: own } = useQuery({
		// Stryker disable next-line StringLiteral: any word no other query has in this place works the same.
		queryKey: [source, "ownItem", channel?.id],
		queryFn: () =>
			channel &&
			findOwn(channel, {
				channels: () => queryClient.fetchQuery(channelsQuery()),
				episodesOf: libraryOf(LOCAL).getXtreamSeriesEpisodes,
			}),
		// This device's library can change by the next time.
		gcTime: 0,
	});
	// What's on its way here, which the other device lets go of meanwhile.
	const [taking, setTaking] = useState<{ paused: Paused; own: Own } | null>(null);
	const left: Paused | null =
		state.item && state.status === "paused"
			? {
					title: state.item.title,
					at: resumePoint(state, link.destination.capabilities, state.positionAt),
				}
			: null;
	const paused = taking?.paused ?? left;
	const here = taking?.own ?? own;
	const at = paused && paused.at > 0 ? formatTime(paused.at) : null;
	const take = (next: { paused: Paused; own: Own }) => {
		setTaking(next);
		void playHere(
			next.own,
			next.paused.at,
			link.destination,
			onLeave,
			() => void navigate("/player")
		);
	};
	return (
		<div
			className={cn(
				"flex h-full flex-col items-center overflow-y-auto bg-background p-6",
				className
			)}
		>
			<section
				aria-labelledby={titleId}
				className="m-auto flex w-full max-w-[32.5rem] flex-col items-center gap-[1.375rem] text-center"
			>
				<span className="flex size-[5.25rem] shrink-0 items-center justify-center rounded-[1.625rem] bg-accent text-foreground/80">
					<House className="size-10" strokeWidth={1.6} aria-hidden />
				</span>
				<div className="space-y-2.5" role="status">
					<h2
						id={titleId}
						className="text-[1.375rem] leading-7 font-semibold tracking-tight text-balance sm:text-[1.625rem] sm:leading-[2.0625rem]"
					>
						Someone left Cinette on the {deviceWord(link.deviceType)}
					</h2>
					<p className={cn("text-base text-pretty wrap-break-word", DIALOG_MUTED)}>
						{paused ? (
							<>
								<bdi>{paused.title}</bdi> is paused{at && ` at ${at}`}. You're still
								connected, so you can press play once Cinette is open there again.
							</>
						) : (
							"Nothing is playing there. You're still connected, so you can pick something once Cinette is open there again."
						)}
					</p>
				</div>
				<div className="flex w-full flex-col gap-2.5 sm:w-auto sm:flex-row">
					{paused && here && (
						<DialogButton
							kind="main"
							className={BUTTON}
							disabled={taking !== null}
							onClick={() => take({ paused, own: here })}
						>
							{at ? `Play here from ${at}` : "Play here"}
						</DialogButton>
					)}
					<DialogButton className={BUTTON} onClick={onLeave}>
						Disconnect
					</DialogButton>
				</div>
			</section>
		</div>
	);
};
