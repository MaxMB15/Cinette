// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useId, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/** Quieter text on a dialog, light enough to read on the card. */
export const DIALOG_MUTED = cn("text-foreground/65");

const KINDS = {
	main: "bg-primary text-background hover:bg-primary/90",
	plain: "bg-accent text-foreground hover:bg-accent/70",
	danger: "bg-destructive/20 text-red-300 hover:bg-destructive/30",
};

/** A button of a dialog: full width on a phone, where they stack. */
export const DialogButton = ({
	kind = "plain",
	className,
	...props
}: ComponentProps<"button"> & { kind?: keyof typeof KINDS }) => (
	<button
		type="button"
		className={cn(
			"inline-flex h-12 items-center justify-center gap-2 rounded-2xl px-5 text-base font-semibold whitespace-nowrap transition-colors sm:h-10 sm:rounded-xl sm:text-sm",
			"focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
			"disabled:pointer-events-none disabled:opacity-50",
			"tv-cursor tv:h-[3.125rem] tv:min-w-[7.25rem] tv:rounded-[0.8rem] tv:px-[1.5rem] tv:text-[1.0625rem] tv:focus-visible:ring-0",
			KINDS[kind],
			className
		)}
		{...props}
	/>
);

interface DialogCardProps {
	onClose: () => void;
	title: ReactNode;
	/** A line or two under the title. */
	text?: ReactNode;
	/** Above the title, such as the devices it's about. */
	top?: ReactNode;
	/** Beside the title, such as a check mark. */
	icon?: ReactNode;
	/** At the end of the title's line, such as what the rest is for. */
	corner?: ReactNode;
	/** Between the title and the rest, or beside them on a TV. */
	aside?: ReactNode;
	/** The buttons. The one to go on with comes last, and shows first on a
	 *  phone and a TV. */
	buttons: ReactNode;
	/** Beside the buttons, or under them on a phone. */
	note?: ReactNode;
	/** Lets the title take the focus, so no button has it at first, and no
	 *  field, which would bring up a phone's keyboard. */
	focusTitle?: boolean;
	/** Keeps the keys pressed in it from the components that render it, such
	 *  as the player, which React passes them on to. Not for a TV, whose
	 *  arrows are handled on the page. */
	keepKeys?: boolean;
	/** The card, such as its width. */
	className?: string;
	overlayClassName?: string;
	children?: ReactNode;
}

/**
 * A dialog as a card in the middle of a window, or a sheet at the foot of a
 * phone. What doesn't fit scrolls between the top and the buttons. It renders
 * into the page body, above the full screen player, so a parent that clips or
 * transforms can't cut it off.
 */
export const DialogCard = ({
	onClose,
	title,
	text,
	top,
	icon,
	corner,
	aside,
	buttons,
	note,
	focusTitle = false,
	keepKeys = false,
	className,
	overlayClassName,
	children,
}: DialogCardProps) => {
	const titleId = useId();
	// Escape still reaches the dialog, so it closes, and Tab the focus trap.
	const onKeyDown = (e: KeyboardEvent) => {
		if (keepKeys && e.key !== "Escape" && e.key !== "Tab") e.stopPropagation();
	};
	return createPortal(
		<Dialog
			onClose={onClose}
			labelledBy={titleId}
			// The player in full screen sits at z-9999.
			overlayClassName={cn(
				"z-10000 items-end p-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:items-center sm:px-4",
				overlayClassName
			)}
			className={cn(
				"dialog-card flex max-h-full w-full flex-col overflow-hidden rounded-[1.75rem] border border-border bg-card text-foreground shadow-2xl sm:w-[26rem] sm:rounded-[1.25rem]",
				className
			)}
		>
			<div
				onKeyDown={onKeyDown}
				className={cn(
					"flex min-h-0 flex-col gap-5 overflow-y-auto p-5 pt-6 sm:p-6 tv:gap-[1.25rem] tv:p-[2rem]",
					!!aside && "tv:grid tv:grid-cols-[1fr_17rem] tv:gap-x-[2.5rem]"
				)}
			>
				{top}
				<div className="flex items-center gap-4">
					{icon}
					<div className="min-w-0 flex-1 space-y-1.5">
						<h2
							id={titleId}
							tabIndex={focusTitle ? 0 : undefined}
							className="text-[1.375rem] leading-7 font-semibold tracking-tight text-balance wrap-break-word focus-visible:outline-hidden sm:text-xl tv:text-[1.75rem] tv:leading-[2.25rem]"
						>
							{title}
						</h2>
						{text && (
							<p
								className={cn(
									"text-[0.9375rem] leading-snug whitespace-pre-line wrap-break-word sm:text-sm tv:text-base",
									DIALOG_MUTED
								)}
							>
								{text}
							</p>
						)}
					</div>
					{corner}
				</div>
				{aside && (
					<div className="tv:col-start-2 tv:row-span-3 tv:row-start-1 tv:self-center">
						{aside}
					</div>
				)}
				{children}
			</div>
			<div
				onKeyDown={onKeyDown}
				className="flex flex-col-reverse gap-2 px-5 pb-5 sm:flex-row sm:items-center sm:border-t sm:border-border sm:px-6 sm:py-4 tv:flex-row-reverse tv:justify-end tv:gap-[1.25rem] tv:px-[2rem] tv:py-[1.25rem]"
			>
				{note && (
					<div
						className={cn(
							"text-center text-xs sm:flex-1 sm:text-left tv:text-[0.875rem]",
							DIALOG_MUTED
						)}
					>
						{note}
					</div>
				)}
				<div className="flex flex-col-reverse gap-2 sm:ml-auto sm:flex-row tv:ml-0 tv:shrink-0 tv:flex-row-reverse tv:gap-[0.75rem]">
					{buttons}
				</div>
			</div>
		</Dialog>,
		document.body
	);
};
