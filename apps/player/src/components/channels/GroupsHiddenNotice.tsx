// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { EyeOff } from "lucide-react";
import { NoticePanel, TV_NOTICE_BUTTON } from "@/components/remote/NoticePanel";
import { BUTTON } from "@/components/remote/RemoteControls";
import type { HiddenLast } from "@/hooks/useHideGroups";
import { cn } from "@/lib/utils";

/** Says which groups were just hidden, and shows them again on Undo. */
export const GroupsHiddenNotice = ({
	last,
	onUndo,
	onDismiss,
}: {
	last: HiddenLast | null;
	onUndo: () => void;
	onDismiss: () => void;
}) =>
	last && (
		<NoticePanel shown={last} onDismiss={onDismiss} action brief icon={EyeOff}>
			<span className="min-w-0 flex-1">{last.undo ? `${last.text} hidden` : last.text}</span>
			{last.undo && (
				<button
					type="button"
					onClick={onUndo}
					className={cn(
						BUTTON,
						"shrink-0 bg-secondary font-semibold hover:bg-accent",
						TV_NOTICE_BUTTON,
						"tv:bg-white/10 tv:px-[1rem]"
					)}
				>
					Undo
				</button>
			)}
		</NoticePanel>
	);
