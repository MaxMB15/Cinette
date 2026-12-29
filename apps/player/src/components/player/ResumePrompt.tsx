// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useRef, useState } from "react";
import { Play, RotateCcw } from "lucide-react";
import { Bar } from "@/components/remote/device-parts";
import { DIALOG_MUTED, DialogButton, DialogCard } from "@/components/ui/dialog-card";
import { useNow } from "@/hooks/useNow";
import { timeAgo } from "@/lib/date";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface ResumePromptProps {
	title: string;
	/** The item's poster or still, if it has one. */
	poster?: string;
	position: number;
	duration: number;
	/** When it was stopped, in Unix seconds. */
	stoppedAt: number;
	onResume: () => void;
	onStartOver: () => void;
	onCancel: () => void;
}

/** Shown when opening a movie or episode that was stopped part-way through. */
export const ResumePrompt = ({
	title,
	poster,
	position,
	duration,
	stoppedAt,
	onResume,
	onStartOver,
	onCancel,
}: ResumePromptProps) => {
	const now = useNow();
	const [posterFailed, setPosterFailed] = useState(false);
	// Enter goes on watching. This runs after the dialog focused its first button.
	const resumeButton = useRef<HTMLButtonElement>(null);
	useEffect(
		() => resumeButton.current!.focus(),
		// Stryker disable next-line ArrayDeclaration: any list that never changes runs the effect once, as this one does.
		[]
	);
	return (
		<DialogCard
			keepKeys
			onClose={onCancel}
			icon={
				poster &&
				!posterFailed && (
					<img
						src={poster}
						alt=""
						className="h-28 w-20 shrink-0 rounded-xl object-cover"
						onError={() => setPosterFailed(true)}
					/>
				)
			}
			title={title}
			text={`You stopped ${timeAgo(stoppedAt * 1000, now * 1000)}`}
			buttons={
				<>
					<DialogButton onClick={onStartOver}>
						<RotateCcw className="size-4" aria-hidden />
						Start over
					</DialogButton>
					<DialogButton ref={resumeButton} kind="main" onClick={onResume}>
						<Play className="size-4 fill-current" aria-hidden />
						Resume from {formatTime(position)}
					</DialogButton>
				</>
			}
		>
			{duration > 0 && (
				<div className="space-y-2">
					<Bar share={position / duration} />
					<p className={cn("flex justify-between text-xs tabular-nums", DIALOG_MUTED)}>
						<span>{formatTime(position)}</span>
						<span>{formatTime(Math.max(0, duration - position))} left</span>
					</p>
				</div>
			)}
		</DialogCard>
	);
};
