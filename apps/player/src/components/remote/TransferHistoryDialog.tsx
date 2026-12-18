// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Check, Heart, History, Lock, Pin, type LucideIcon } from "lucide-react";
import {
	Bar,
	DeviceLink,
	DeviceTile,
	PANEL,
	PickRow,
	SmallPrint,
	Stats,
	WaitingCard,
} from "@/components/remote/device-parts";
import { DIALOG_MUTED, DialogButton, DialogCard } from "@/components/ui/dialog-card";
import { useTauriEvent } from "@/hooks/useRemoteTarget";
import { formatCount } from "@/lib/format";
import { saveProgressNow } from "@/lib/player-progress";
import type { Link } from "@/lib/remote-control";
import { deviceWord, thisDevice, thisDeviceType } from "@/lib/remote-devices";
import {
	countStats,
	nextHistoryState,
	reportStats,
	stayOpenNote,
	unchangedText,
	unmatchedLines,
	type HistoryState,
} from "@/lib/remote-transfer";
import {
	remoteAskHistory,
	remoteCancelTransfer,
	remoteHistoryCounts,
	remoteStartImport,
	type RemoteTransferNotice,
	type TransferCounts,
	type TransferWhat,
} from "@/lib/tauri";
import { cn } from "@/lib/utils";

const PARTS: {
	key: keyof TransferWhat;
	label: string;
	icon: LucideIcon;
	count: (counts: TransferCounts) => string;
}[] = [
	{
		key: "history",
		label: "History",
		icon: History,
		count: (c) => `${formatCount(c.history, "title")}, ${formatCount(c.positions, "place")}`,
	},
	{
		key: "favorites",
		label: "Favorites",
		icon: Heart,
		count: (c) => c.favorites.toLocaleString(),
	},
	{ key: "pins", label: "Pinned groups", icon: Pin, count: (c) => c.pins.toLocaleString() },
];

/** How far the history has come, as words and as a share of the whole. */
const progressOf = (state: HistoryState, sending: boolean): { text: string; share?: number } => {
	if (state.step === "saving") return { text: "Saving…" };
	if (state.step !== "moving" || !sending) return { text: "Receiving…" };
	if (state.total === null) return { text: "Sending…" };
	return {
		text: `Sending… ${state.done.toLocaleString()} of ${state.total.toLocaleString()}`,
		share: state.done / state.total,
	};
};

/** One end of the copy: the device and whether it gives or gets. */
const End = ({ way, type, name }: { way: string; type: string; name: string }) => (
	<div
		className={cn(
			PANEL,
			"flex min-w-0 flex-1 flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:gap-3"
		)}
	>
		<DeviceTile type={type} active={way === "From"} className="size-11 rounded-xl" />
		<div className="min-w-0">
			<p className={cn("text-xs", DIALOG_MUTED)}>{way}</p>
			<p className="truncate text-sm font-semibold" title={name}>
				<bdi>{name}</bdi>
			</p>
		</div>
	</div>
);

/**
 * "Copy history and favorites": sends this device's history to the one it
 * controls, or imports that device's. The other device always asks its
 * own user first. An import shows what that device has before anything
 * comes. Nothing is deleted on either device.
 */
export const TransferHistoryDialog = ({ link, onClose }: { link: Link; onClose: () => void }) => {
	const [direction, setDirection] = useState<"send" | "import">("send");
	const [what, setWhat] = useState<TransferWhat>({ history: true, favorites: true, pins: true });
	const [counts, setCounts] = useState<TransferCounts | null>(null);
	const [state, setState] = useState<HistoryState>({ step: "choosing" });
	useTauriEvent<RemoteTransferNotice>("remote://transfer", (notice) => {
		if (notice.link !== link.id) return;
		setState((current) => nextHistoryState(current, notice, link.name, performance.now()));
	});
	const sending = direction === "send";
	useEffect(() => {
		if (!sending) return;
		let current = true;
		remoteHistoryCounts(what)
			.then((c) => {
				if (current) setCounts(c);
			})
			.catch(() => {
				if (current) setCounts(null);
			});
		return () => {
			current = false;
		};
	}, [sending, what]);
	// On a phone, tablet or TV, leaving the app can stop a transfer.
	const stayOpen = stayOpenNote();

	// Set once the dialog is closed, so an ask still being set up then
	// doesn't go out after all. The effect sets it on mount.
	const closed = useRef<boolean | undefined>(undefined);
	useEffect(
		() => {
			closed.current = false;
			return () => {
				closed.current = true;
			};
		},
		// Stryker disable next-line ArrayDeclaration: any deps that never change run it only on mount and unmount.
		[]
	);

	const finished = state.step === "choosing" || state.step === "done" || state.step === "failed";
	const cancel = () => void remoteCancelTransfer(link.id).catch(() => {});
	// Once one side has it all and is writing it, a cancel can't stop it.
	const tooLate = state.step === "saving";
	const close = () => {
		closed.current = true;
		// Closing before that stops it, and nothing is written on either
		// device.
		if (!finished && !tooLate) cancel();
		onClose();
	};
	const nothing = !what.history && !what.favorites && !what.pins;
	const ask = () => {
		setState({ step: "asking" });
		// The other device gets where this one's player is now.
		const playing = sending ? saveProgressNow() : Promise.resolve(null);
		playing
			.then(async (open) => {
				if (closed.current) return;
				await remoteAskHistory(link.id, direction, what, open);
				// Closed while it was asked: the request is withdrawn.
				if (closed.current) cancel();
			})
			.catch((e: unknown) => setState({ step: "failed", message: String(e) }));
	};
	const start = (transfer: string) => {
		setState({ step: "starting" });
		remoteStartImport(link.id, transfer).catch((e: unknown) =>
			setState({ step: "failed", message: String(e) })
		);
	};
	const there = `the ${deviceWord(link.deviceType)}`;
	const here = { type: thisDeviceType(), name: capitalized(thisDevice()) };
	const other = { type: link.deviceType, name: link.name };
	const [from, to] = sending ? [here, other] : [other, here];

	switch (state.step) {
		case "choosing":
			return (
				<DialogCard
					onClose={close}
					className="sm:w-[30rem]"
					title="Copy history and favorites"
					buttons={
						<>
							<DialogButton onClick={close}>Cancel</DialogButton>
							<DialogButton kind="main" disabled={nothing} onClick={ask}>
								{sending ? `Copy to ${there}` : `Ask ${there}`}
							</DialogButton>
						</>
					}
				>
					<div className="flex items-center gap-2.5">
						<End way="From" {...from} />
						<button
							type="button"
							aria-label="Swap direction"
							className="flex size-11 shrink-0 items-center justify-center rounded-full border border-white/12 bg-accent text-primary hover:bg-accent/70 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
							onClick={() => setDirection(sending ? "import" : "send")}
						>
							<ArrowLeftRight className="size-5" aria-hidden />
						</button>
						<End way="To" {...to} />
					</div>
					<fieldset className="space-y-2">
						<legend className="sr-only">What to copy</legend>
						{PARTS.map(({ key, label, icon, count }) => (
							<PickRow
								key={key}
								icon={icon}
								label={label}
								value={sending && what[key] && counts ? count(counts) : undefined}
								checked={what[key]}
								onChange={() => setWhat({ ...what, [key]: !what[key] })}
							/>
						))}
					</fieldset>
					{!sending && (
						<p className={cn("text-sm", DIALOG_MUTED)}>
							{capitalized(there)} shows what it has once you allow it there.
						</p>
					)}
					<SmallPrint icon={Lock}>
						Nothing is deleted on either device. Logins, passwords and API keys aren't
						copied.
					</SmallPrint>
				</DialogCard>
			);
		case "asking":
		case "waiting":
			return (
				<WaitingCard
					link={link}
					expiresAt={state.step === "waiting" ? state.expiresAt : undefined}
					onCancel={close}
				>
					{stayOpen && <p className={cn("text-sm", DIALOG_MUTED)}>{stayOpen}</p>}
				</WaitingCard>
			);
		case "preview":
			return (
				<DialogCard
					onClose={close}
					top={<DeviceLink from={other.type} to={here.type} />}
					title={
						<>
							Copy from <bdi>{link.name}</bdi>?
						</>
					}
					text={<span role="status">It has this to copy.</span>}
					buttons={
						<>
							<DialogButton onClick={close}>Cancel</DialogButton>
							<DialogButton kind="main" onClick={() => start(state.transfer)}>
								Copy
							</DialogButton>
						</>
					}
				>
					<Stats label="What it has" stats={countStats(state.counts)} />
				</DialogCard>
			);
		case "starting":
		case "moving":
		case "saving": {
			const { text, share } = progressOf(state, sending);
			return (
				<DialogCard
					onClose={close}
					top={<DeviceLink from={from.type} to={to.type} />}
					title={
						<>
							Copying {sending ? "to" : "from"} <bdi>{link.name}</bdi>
						</>
					}
					text={<span role="status">{text}</span>}
					buttons={
						<DialogButton onClick={close}>{tooLate ? "Close" : "Cancel"}</DialogButton>
					}
				>
					{share !== undefined && <Bar share={share} />}
					{tooLate ? (
						<p className={cn("text-sm", DIALOG_MUTED)}>
							It's too late to stop it now. Closing this doesn't undo it.
						</p>
					) : (
						stayOpen && <p className={cn("text-sm", DIALOG_MUTED)}>{stayOpen}</p>
					)}
				</DialogCard>
			);
		}
		case "done":
			return (
				<Result
					name={capitalized(sending ? there : here.name)}
					report={state.report}
					onClose={onClose}
				/>
			);
		case "failed":
			return (
				<DialogCard
					onClose={onClose}
					title="Nothing was copied"
					text={<span role="alert">{state.message}</span>}
					buttons={
						<>
							<DialogButton onClick={onClose}>Close</DialogButton>
							<DialogButton
								kind="main"
								onClick={() => setState({ step: "choosing" })}
							>
								Try again
							</DialogButton>
						</>
					}
				/>
			);
	}
};

const capitalized = (text: string) => text[0].toUpperCase() + text.slice(1);

const Result = ({
	name,
	report,
	onClose,
}: {
	/** The device the history went to. */
	name: string;
	report: Extract<HistoryState, { step: "done" }>["report"];
	onClose: () => void;
}) => {
	const { items, more } = unmatchedLines(report);
	return (
		<DialogCard
			onClose={onClose}
			className="sm:w-[30rem]"
			icon={
				<span className="flex size-[3.25rem] shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-300">
					<Check className="size-7" aria-hidden />
				</span>
			}
			title={`${name} is up to date`}
			text={unchangedText(report)}
			buttons={
				<DialogButton kind="main" onClick={onClose}>
					Done
				</DialogButton>
			}
		>
			<Stats label="Copied" stats={reportStats(report)} />
			{items.length > 0 && (
				<details className="rounded-2xl bg-white/4 px-4 py-3 text-sm">
					<summary className="cursor-pointer font-semibold">
						{formatCount(report.unmatchedTotal, "title")}{" "}
						{report.unmatchedTotal === 1 ? "wasn't" : "weren't"} copied
					</summary>
					<p className={cn("mt-2", DIALOG_MUTED)}>
						Nothing on the device they went to matches them.
					</p>
					<ul
						className={cn("mt-2 max-h-40 overflow-y-auto", DIALOG_MUTED)}
						aria-label="Couldn't match"
					>
						{items.map((item, i) => (
							<li key={`${i}-${item}`}>
								<bdi>{item}</bdi>
							</li>
						))}
						{more && <li>{more}</li>}
					</ul>
				</details>
			)}
		</DialogCard>
	);
};
