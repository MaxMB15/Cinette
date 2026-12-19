// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useRef } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DIALOG_MUTED } from "@/components/ui/dialog-card";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { playerShortcuts } from "@/lib/hotkeys";
import type { SkipIntervals } from "@/lib/player-prefs";

interface ShortcutsOverlayProps {
	/** How far the arrow and J/L keys skip. */
	skip: SkipIntervals;
	onClose: () => void;
}

export const ShortcutsOverlay = ({ skip, onClose }: ShortcutsOverlayProps) => {
	const dialogRef = useRef<HTMLDivElement>(null);
	useFocusTrap(dialogRef);

	return (
		<div
			className="absolute inset-0 z-40 flex items-center justify-center bg-black/60 backdrop-blur-xs"
			onClick={(e) => {
				if (e.target === e.currentTarget) onClose();
			}}
		>
			<div
				ref={dialogRef}
				role="dialog"
				aria-modal="true"
				aria-label="Keyboard shortcuts"
				tabIndex={-1}
				className="dialog-card mx-4 w-full max-w-md rounded-[1.25rem] border border-border bg-card p-6 text-foreground shadow-2xl"
			>
				<div className="mb-4 flex items-center justify-between">
					<h2 className="text-xl font-semibold tracking-tight">Keyboard shortcuts</h2>
					<Button
						variant="ghost"
						size="icon"
						onClick={onClose}
						className="h-9 w-9 rounded-full bg-accent hover:bg-accent/70"
						aria-label="Close"
					>
						<X className="h-4 w-4" />
					</Button>
				</div>
				<ul className="space-y-2">
					{playerShortcuts(skip).map(({ keys, label }) => (
						<li
							key={label + keys.join()}
							className="flex items-center justify-between gap-4 text-sm"
						>
							<span className={DIALOG_MUTED}>{label}</span>
							<span className="flex gap-1 shrink-0">
								{keys.map((k) => (
									<kbd
										key={k}
										className="min-w-7 rounded-lg border border-white/12 bg-white/4 px-2 py-0.5 text-center text-xs font-medium"
									>
										{k}
									</kbd>
								))}
							</span>
						</li>
					))}
				</ul>
			</div>
		</div>
	);
};
