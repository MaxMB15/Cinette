// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { ReactNode } from "react";
import { Dialog } from "@/components/ui/dialog";

/** A question on a card over the screen, with buttons in a row. Back closes it. */
export const TvPrompt = ({
	title,
	text,
	label = title,
	onClose,
	children,
}: {
	title: string;
	text: ReactNode;
	/** What a screen reader calls it, when that isn't the title. */
	label?: string;
	onClose: () => void;
	children: ReactNode;
}) => (
	<Dialog
		label={label}
		onClose={onClose}
		overlayClassName="bg-black/80"
		className="w-[35rem] rounded-[1.2rem] border border-border bg-card p-[2rem] text-white"
	>
		<h2 className="line-clamp-2 text-[1.75rem] leading-[2.25rem] font-semibold">{title}</h2>
		<div className="mt-[0.5rem] text-base opacity-70">{text}</div>
		<div className="mt-[1.75rem] flex gap-[0.75rem]">{children}</div>
	</Dialog>
);
