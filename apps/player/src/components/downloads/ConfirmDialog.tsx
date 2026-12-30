// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { ReactNode } from "react";
import { DialogButton, DialogCard } from "@/components/ui/dialog-card";

interface ConfirmDialogProps {
	open: boolean;
	title: string;
	message: string;
	confirmLabel: string;
	onConfirm: () => void;
	/** Leave out for a notice. It then has one button, and clicking outside it or Escape confirms. */
	onCancel?: () => void;
	/** The label of the button that closes the dialog without acting. */
	cancelLabel?: string;
	/**
	 * A red confirm button, for actions that delete something. On by default
	 * when the dialog asks, off for a notice.
	 */
	destructive?: boolean;
	confirmDisabled?: boolean;
	/** More content below the message, such as fields or a warning. */
	children?: ReactNode;
}

/**
 * Asks before an action, or gives a notice with a single button. Focus starts
 * on its first button, and keys pressed in it don't reach what is behind it,
 * such as the player's shortcuts.
 */
export const ConfirmDialog = ({
	open,
	title,
	message,
	confirmLabel,
	onConfirm,
	onCancel,
	cancelLabel = "Cancel",
	destructive,
	confirmDisabled = false,
	children,
}: ConfirmDialogProps) => {
	if (!open) return null;
	// A default that reads another prop is worked out here, since the React
	// Compiler can't compile one in the parameter list.
	const isDestructive = destructive ?? onCancel !== undefined;
	return (
		<DialogCard
			keepKeys
			onClose={onCancel ?? onConfirm}
			title={title}
			text={message}
			buttons={
				<>
					{onCancel && <DialogButton onClick={onCancel}>{cancelLabel}</DialogButton>}
					<DialogButton
						kind={isDestructive ? "danger" : "main"}
						onClick={onConfirm}
						disabled={confirmDisabled}
					>
						{confirmLabel}
					</DialogButton>
				</>
			}
		>
			{children}
		</DialogCard>
	);
};
