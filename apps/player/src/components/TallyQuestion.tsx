// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { TvPrompt } from "@/components/tv/TvPrompt";
import { TvButton } from "@/components/tv/ui";
import { DIALOG_MUTED, DialogButton, DialogCard } from "@/components/ui/dialog-card";
import { controlsOthers } from "@/lib/platform";
import { TALLY_NEVER, TALLY_PROMISE, TALLY_SENDS, TALLY_TITLE } from "@/lib/tally-text";
import { cn } from "@/lib/utils";

const NO = "No, not now";
const YES = "Yes, that's fine";

/** What a yes sends, in full. */
const Sends = ({ className }: { className?: string }) => (
	<div className={className}>
		<p>If you say yes, it sends this at most once a day:</p>
		<ul className="my-2 list-disc space-y-1 pl-5 tv:my-[0.5rem] tv:pl-[1.25rem]">
			{TALLY_SENDS.map((line) => (
				<li key={line}>{line}</li>
			))}
		</ul>
		<p>{TALLY_NEVER}</p>
	</div>
);

/**
 * Asks once whether Cinette may count this device. Closing it is a no, and it
 * opens on the no, so a stray press agrees to nothing.
 */
export const TallyQuestion = ({ onAnswer }: { onAnswer: (allowed: boolean) => void }) => {
	const no = () => onAnswer(false);
	const yes = () => onAnswer(true);
	if (!controlsOthers()) {
		return (
			<TvPrompt
				title={TALLY_TITLE}
				text={
					<>
						<p>{TALLY_PROMISE}</p>
						<Sends className="mt-[0.75rem]" />
					</>
				}
				onClose={no}
			>
				<TvButton onClick={no}>{NO}</TvButton>
				<TvButton onClick={yes} className="bg-primary text-background">
					{YES}
				</TvButton>
			</TvPrompt>
		);
	}
	return (
		<DialogCard
			title={TALLY_TITLE}
			text={TALLY_PROMISE}
			onClose={no}
			note="You can change this in Settings."
			buttons={
				<>
					<DialogButton onClick={no}>{NO}</DialogButton>
					<DialogButton kind="main" onClick={yes}>
						{YES}
					</DialogButton>
				</>
			}
		>
			<Sends className={cn("text-sm", DIALOG_MUTED)} />
		</DialogCard>
	);
};
