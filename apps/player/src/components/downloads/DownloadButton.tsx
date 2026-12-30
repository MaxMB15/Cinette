// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { Download, CloudDownload, CircleCheck, LoaderCircle, CircleAlert } from "lucide-react";
import { ConfirmDialog } from "./ConfirmDialog";
import { isMobilePlatform } from "@/lib/platform";
import { useRemoteLibrary } from "@/hooks/useLibrary";
import { errorSummary } from "@/lib/recordings";
import type { DownloadIconState } from "@/lib/types";

/** The mobile apps can't run the ffmpeg sidecar, so they have no downloads. */
const DOWNLOADS_SUPPORTED = !isMobilePlatform();

interface DownloadButtonProps {
	/**
	 * The item the button is for. When this changes, a confirm left open closes,
	 * so it can't stop or remove the next item's download, and focus leaves the
	 * button, so Space can't start one.
	 */
	itemId?: string;
	state: DownloadIconState;
	/** Why it failed. A press then says so, and offers to try again or remove it. */
	error?: string | null;
	/** Start (idle/partial). For a series or season this downloads all missing episodes.
	 *  Any large-batch confirm is handled by the parent. Until a promise it gives
	 *  settles, as while the provider is asked about the audio, the button is busy. */
	onStart: () => Promise<unknown> | void;
	/** Stop in-progress (downloading). */
	onStop: () => void;
	stopCount?: number;
	/** Remove the finished downloads. If it rejects, the user sees the error. */
	onRemove: () => Promise<unknown> | undefined;
	removeSummary?: string;
	/** Shows its state in words beside the icon, or this text, such as what it downloads. */
	showLabel?: boolean | string;
	className?: string;
}

export const DownloadButton = ({
	itemId,
	state,
	error,
	onStart,
	onStop,
	stopCount,
	onRemove,
	removeSummary,
	showLabel = false,
	className = "",
}: DownloadButtonProps) => {
	const [confirm, setConfirm] = useState<null | "stop" | "remove" | "failed">(null);
	const [removeError, setRemoveError] = useState<string | null>(null);
	const [starting, setStarting] = useState(false);
	// A confirm left open for the last item closes during render, not in an
	// effect, so it never shows for the new one. A removal still running can
	// still report a failure.
	const [confirmItemId, setConfirmItemId] = useState(itemId);
	if (confirmItemId !== itemId) {
		setConfirmItemId(itemId);
		setConfirm(null);
		setStarting(false);
	}
	// This device downloads only from its own library.
	const remote = useRemoteLibrary();

	if (!DOWNLOADS_SUPPORTED || remote) return null;

	const start = () => {
		if (starting) return;
		const added = onStart();
		if (!added) return;
		setStarting(true);
		added
			.catch((err: unknown) => console.error("[Downloads] couldn't start:", err))
			.finally(() => setStarting(false));
	};

	const handleClick = (e: React.MouseEvent) => {
		e.stopPropagation();
		// Without a reason, "failed" behaves like idle: clicking retries the download.
		if (state === "failed" && error) setConfirm("failed");
		else if (state === "idle" || state === "partial" || state === "failed") start();
		else if (state === "downloading") setConfirm("stop");
		else setConfirm("remove"); // complete → remove
	};

	const remove = () => {
		setConfirm(null);
		onRemove()?.catch((err: unknown) => setRemoveError(String(err)));
	};

	const { Icon, color, label } = starting ? STARTING : iconFor(state);
	const busy = starting || state === "downloading";

	return (
		<>
			{/* Keyed by item, so each item gets a new button and the old one
			    takes focus with it. A dialog hands focus back on close only to
			    an element still on the page, so neither a confirm nor the
			    failure notice can put focus on the new button, where Space
			    would press it for the new item. */}
			<button
				key={itemId}
				onClick={handleClick}
				aria-label={typeof showLabel === "string" ? `${label} ${showLabel}` : label}
				className={`flex items-center gap-1.5 ${className}`}
			>
				<Icon className={`h-3.5 w-3.5 ${color} ${busy ? "animate-pulse" : ""}`} />
				{showLabel && (
					<span className={`text-xs ${color}`}>
						{showLabel === true ? label : showLabel}
					</span>
				)}
			</button>

			<ConfirmDialog
				open={confirm === "stop"}
				title="Stop download?"
				message={
					stopCount && stopCount > 1
						? `Stop ${stopCount} downloads? Partial files are discarded.`
						: "Stop this download? The partial file is discarded."
				}
				confirmLabel="Stop"
				onConfirm={() => {
					setConfirm(null);
					onStop();
				}}
				onCancel={() => setConfirm(null)}
			/>
			<ConfirmDialog
				open={confirm === "remove"}
				title="Remove download?"
				message={
					removeSummary
						? `Remove ${removeSummary}? This deletes the downloaded file(s).`
						: "Remove this download? This deletes the downloaded file."
				}
				confirmLabel="Remove"
				onConfirm={remove}
				onCancel={() => setConfirm(null)}
			/>
			<ConfirmDialog
				open={confirm === "failed"}
				title="Download failed"
				// Stryker disable next-line StringLiteral: it only opens with a reason, so the other text never shows.
				message={errorSummary(error ?? "")}
				confirmLabel="Try again"
				destructive={false}
				onConfirm={() => {
					setConfirm(null);
					start();
				}}
				cancelLabel="Close"
				onCancel={() => setConfirm(null)}
			>
				<button
					type="button"
					onClick={remove}
					className="text-sm text-muted-foreground underline hover:text-foreground"
				>
					Remove it from Downloads
				</button>
			</ConfirmDialog>
			<ConfirmDialog
				open={removeError !== null}
				title={
					removeSummary
						? "Couldn't remove every download"
						: "Couldn't remove the download"
				}
				message={removeError ?? ""}
				confirmLabel="OK"
				onConfirm={() => setRemoveError(null)}
			/>
		</>
	);
};

/** While the provider or the user is asked about the audio. */
const STARTING = { Icon: LoaderCircle, color: "text-muted-foreground", label: "Starting" };

const iconFor = (state: DownloadIconState) => {
	switch (state) {
		case "complete":
			return {
				Icon: CircleCheck,
				color: "text-emerald-500",
				label: "Downloaded",
			};
		case "partial":
			return {
				Icon: CloudDownload,
				color: "text-amber-400",
				label: "Partially downloaded",
			};
		case "downloading":
			return { Icon: LoaderCircle, color: "text-blue-400", label: "Downloading" };
		case "failed":
			return { Icon: CircleAlert, color: "text-red-500", label: "Download failed — retry" };
		default:
			return { Icon: Download, color: "text-muted-foreground", label: "Download" };
	}
};
