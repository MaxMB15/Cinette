// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import * as React from "react";
import { ChevronDown, Check } from "lucide-react";
import { listKeyTarget } from "@/lib/list-keys";
import { cn } from "@/lib/utils";

interface SelectOption<T extends string | number> {
	value: T;
	label: string;
}

interface SelectProps<T extends string | number> {
	value: T;
	onChange: (value: T) => void;
	options: SelectOption<T>[];
	placeholder?: string;
	className?: string;
	"aria-label"?: string;
}

/**
 * A button that opens a list to pick one value from. The arrow keys, Home and
 * End move through the list, Enter or Space picks, and Escape closes it. A
 * pick or Escape puts focus back on the button.
 */
export const Select = <T extends string | number>({
	value,
	onChange,
	options,
	placeholder,
	className,
	"aria-label": ariaLabel,
}: SelectProps<T>) => {
	const [open, setOpen] = React.useState(false);
	const ref = React.useRef<HTMLDivElement>(null);
	const buttonRef = React.useRef<HTMLButtonElement>(null);
	const listRef = React.useRef<HTMLUListElement>(null);
	const valueId = React.useId();

	const selected = options.find((o) => o.value === value);

	React.useEffect(() => {
		const handler = (e: MouseEvent) => {
			if (ref.current && !ref.current.contains(e.target as Node)) {
				setOpen(false);
			}
		};
		if (open) document.addEventListener("mousedown", handler);
		return () => document.removeEventListener("mousedown", handler);
	}, [open]);

	// The chosen option, or else the first, takes the focus.
	React.useEffect(() => {
		if (!open) return;
		const items = [...listRef.current!.children] as HTMLElement[];
		(items.find((item) => item.ariaSelected === "true") ?? items[0])?.focus();
	}, [open]);

	const close = () => {
		setOpen(false);
		buttonRef.current!.focus();
	};
	const pick = (picked: T) => {
		close();
		onChange(picked);
	};
	// The keys it handles stay here, away from a dialog around it.
	const onKeyDown = (e: React.KeyboardEvent) => {
		// Tab moves on as it would, out of a list that's done.
		if (e.key === "Tab") {
			setOpen(false);
			return;
		}
		const items = [...listRef.current!.children] as HTMLElement[];
		const at = items.indexOf(document.activeElement as HTMLElement);
		const to = listKeyTarget(e.key, at, items.length);
		if (e.key === "Escape") close();
		else if (e.key === "Enter" || e.key === " ") items[at]?.click();
		else if (to !== null) items[to]?.focus();
		else return;
		e.preventDefault();
		e.stopPropagation();
	};

	return (
		<div ref={ref} className={cn("relative", className)}>
			<button
				ref={buttonRef}
				type="button"
				aria-label={ariaLabel}
				// The label takes the place of the text, so the choice is read after it.
				aria-describedby={valueId}
				aria-expanded={open}
				aria-haspopup="listbox"
				onClick={() => setOpen((o) => !o)}
				className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-secondary px-3 py-2.5 text-sm text-foreground transition-colors hover:bg-accent focus:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
			>
				<span id={valueId} className="truncate">
					{selected?.label ?? placeholder ?? "Select…"}
				</span>
				<ChevronDown
					className={cn(
						"h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
						open && "rotate-180"
					)}
				/>
			</button>

			{/* The list is as wide as its longest option and never narrower than
			    the button. It lines up with the button's right edge, grows to the
			    left and is never wider than the screen. */}
			{open && (
				<div className="absolute right-0 z-50 mt-1 w-max min-w-full max-w-[calc(100vw-2.5rem)] overflow-hidden rounded-xl border border-border bg-popover shadow-lg animate-in fade-in-0 zoom-in-95">
					<ul
						ref={listRef}
						role="listbox"
						aria-label={ariaLabel}
						onKeyDown={onKeyDown}
						className="py-1 max-h-48 overflow-auto"
					>
						{options.map((opt) => (
							<li
								key={opt.value}
								role="option"
								aria-selected={opt.value === value}
								tabIndex={-1}
								onClick={() => pick(opt.value)}
								className="flex cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-accent focus:bg-accent focus:outline-hidden transition-colors"
							>
								<Check
									className={cn(
										"h-3.5 w-3.5 shrink-0 text-primary",
										opt.value === value ? "opacity-100" : "opacity-0"
									)}
								/>
								<span className="truncate">{opt.label}</span>
							</li>
						))}
					</ul>
				</div>
			)}
		</div>
	);
};
