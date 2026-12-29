// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { Languages } from "lucide-react";
import { missingAudioText } from "@/lib/download-audio";
import type { DownloadRecord } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Says when a download has other audio than the user chose. Nothing otherwise. */
export const AudioNote = ({
	record,
	compact = false,
	className,
}: {
	record: DownloadRecord;
	/** Only an icon for tight rows, with the text as its tooltip. */
	compact?: boolean;
	className?: string;
}) => {
	if (!record.missingAudio) return null;
	const text = missingAudioText(record.missingAudio);
	return (
		<span
			title={compact ? text : undefined}
			className={cn("flex items-center gap-1 text-xs text-amber-400", className)}
		>
			<Languages className="h-3 w-3 shrink-0" aria-hidden />
			<span className={cn(compact && "sr-only")}>{text}</span>
		</span>
	);
};
