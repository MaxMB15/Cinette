// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useContext, useState } from "react";
import { DeviceIcon } from "@/components/remote/device-parts";
import { remoteDisconnect, type RemoteSession } from "@/lib/tauri";
import { cn } from "@/lib/utils";
import { TvSessionsContext } from "./tv-nav";
import { TvPrompt } from "./TvPrompt";
import { TvButton, TvClock } from "./ui";

/** A device's pill, over the page or the video. */
const PILL =
	"flex h-[2.125rem] items-center gap-[0.5rem] rounded-full border border-white/8 bg-card/72 pr-[0.875rem] pl-[0.75rem] text-[0.8125rem] font-medium whitespace-nowrap backdrop-blur-md";

/** A dot, the device's icon and its name. A pill that can take the focus says what OK does. */
const PillContent = ({ session, button }: { session: RemoteSession; button: boolean }) => (
	<>
		<span
			aria-hidden
			className={cn(
				"size-[0.5rem] shrink-0 rounded-full ring-[0.1875rem]",
				session.connected
					? "bg-primary ring-primary/25"
					: "bg-muted-foreground ring-muted-foreground/25"
			)}
		/>
		<DeviceIcon type={session.deviceType} className="size-[0.875rem] shrink-0 opacity-80" />
		<span className="max-w-[14rem] truncate">
			{button && <span className="hidden group-focus/pill:inline">Disconnect </span>}
			<bdi>{session.name}</bdi>
		</span>
		{/* One that dropped can come back without asking for 30 s, so it stays. */}
		{!session.connected && <span className="opacity-70">Reconnecting…</span>}
	</>
);

/**
 * The top-right corner of a TV screen: a pill for each device controlling
 * this TV, then the time. On a page, OK on a pill asks whether to disconnect
 * that device. In the player (`focusable` false) the pills only say who
 * controls it and never take the focus.
 */
export const TvCorner = ({
	focusable = true,
	clock = true,
}: {
	focusable?: boolean;
	/** Shows the time after the pills. */
	clock?: boolean;
}) => {
	const sessions = useContext(TvSessionsContext);
	const [asked, setAsked] = useState<RemoteSession | null>(null);
	const close = () => setAsked(null);
	return (
		<div className="flex items-center gap-[0.75rem]">
			{sessions.map((session) =>
				focusable ? (
					<button
						key={session.sessionId}
						type="button"
						aria-label={`Disconnect ${session.name}`}
						className={cn(PILL, "group/pill tv-cursor")}
						onClick={() => setAsked(session)}
					>
						<PillContent session={session} button />
					</button>
				) : (
					<div key={session.sessionId} className={PILL}>
						<PillContent session={session} button={false} />
					</div>
				)
			)}
			{clock && <TvClock />}
			{asked && (
				<TvPrompt
					title={`Disconnect ${asked.name}?`}
					text="What's playing here keeps playing, and it has to ask again to come back."
					onClose={close}
				>
					<TvButton
						onClick={() => {
							close();
							void remoteDisconnect(asked.sessionId).catch(() => {});
						}}
					>
						Disconnect
					</TvButton>
					<TvButton onClick={close}>Cancel</TvButton>
				</TvPrompt>
			)}
		</div>
	);
};

/**
 * A thin line along the top edge of the screen while any device controls
 * this TV. It's drawn over everything, moves nothing and takes no clicks.
 */
export const TvControlledLine = () =>
	useContext(TvSessionsContext).length > 0 ? (
		<div
			aria-hidden
			data-testid="tv-controlled-line"
			className="pointer-events-none fixed inset-x-0 top-0 z-10000 h-[0.1875rem] bg-linear-to-r from-primary/25 via-primary to-primary/25 shadow-[0_0_0.75rem_hsl(var(--primary)/0.55)]"
		/>
	) : null;
