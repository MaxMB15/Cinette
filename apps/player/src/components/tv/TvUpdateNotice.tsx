// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { Download } from "lucide-react";
import { NoticePanel, TV_NOTICE_BUTTON } from "@/components/remote/NoticePanel";
import { DIALOG_MUTED } from "@/components/ui/dialog-card";
import type { UpdateState } from "@/hooks/useUpdateChecker";
import { cn } from "@/lib/utils";

/** What to know about an update before installing it, or why the last try failed. */
export const updateNote = ({ error }: UpdateState): string =>
	error ?? "Android asks before it installs. Open Cinette again when it's done.";

/** How far an update's download is. */
export const downloadText = ({ progress }: UpdateState): string => `Downloading… ${progress}%`;

const NOTICE_BUTTON = cn(TV_NOTICE_BUTTON, "shrink-0 font-semibold tv:bg-white/10 tv:px-[1rem]");

/**
 * Offers a new version on a TV, as the banner does elsewhere. Put off, it
 * stays away until there's a newer version or an install fails. The update
 * itself stays known, so Settings still offers it.
 */
export const TvUpdateNotice = ({ state, hidden }: { state: UpdateState; hidden: boolean }) => {
	const { update, installing, error, install } = state;
	const [putOff, setPutOff] = useState<string | null>(null);
	if (!update || hidden) return null;
	const shown = error ?? update.version;
	if (shown === putOff) return null;
	const later = () => setPutOff(shown);
	return (
		<NoticePanel shown={shown} onDismiss={later} action icon={Download}>
			<div className="min-w-0 basis-full">
				<p className="text-sm font-semibold leading-tight">
					Update available — v{update.version}
				</p>
				<p className={cn("mt-0.5 text-xs", DIALOG_MUTED)}>{updateNote(state)}</p>
			</div>
			{/* The same button while it downloads, and not disabled, so it keeps the focus. */}
			<button
				type="button"
				aria-disabled={installing}
				className={NOTICE_BUTTON}
				onClick={() => {
					if (!installing) void install();
				}}
			>
				{installing ? downloadText(state) : "Install"}
			</button>
			{!installing && (
				<button type="button" className={NOTICE_BUTTON} onClick={later}>
					Later
				</button>
			)}
		</NoticePanel>
	);
};
