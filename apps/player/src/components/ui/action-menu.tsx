// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import {
	Fragment,
	useLayoutEffect,
	useState,
	type CSSProperties,
	type KeyboardEvent,
	type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { LucideIcon } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { useSheetDrag } from "@/hooks/useSheetDrag";
import { listKeyTarget } from "@/lib/list-keys";
import { getPlatform } from "@/lib/platform";
import { popoverPlace, type PopoverAnchor } from "@/lib/popover";
import { TV_LIST_ATTRIBUTE } from "@/lib/tv-focus";
import { cn } from "@/lib/utils";

/** How far the card stays from what it's about and from the screen's edges, in rem. */
const GAP = 0.5;
/** Narrower than this, as Tailwind's `sm`, it's a sheet at the foot of the screen. */
const SHEET_BELOW = 640;

export interface ActionMenuItem {
	icon: LucideIcon;
	/** Fills the icon in. */
	filled?: boolean;
	label: string;
	/** At the end of the row, such as a count or the time left. */
	end?: string;
	run: () => void;
}

/** Items that go together. A line keeps them apart from the next ones. */
export type ActionMenuSection = readonly ActionMenuItem[];

const Line = () => <div className="mx-1 my-1.5 h-px bg-border tv:mx-[0.3rem] tv:my-[0.4rem]" />;

const Row = ({ icon: Icon, filled, label, end, run }: ActionMenuItem) => (
	<button
		type="button"
		onClick={run}
		className={cn(
			"flex h-[3.125rem] w-full items-center gap-3.5 rounded-xl px-3 text-base font-medium",
			"hover:bg-accent focus-visible:bg-accent focus-visible:outline-hidden active:bg-accent",
			"sm:h-8 sm:gap-2.5 sm:rounded-md sm:px-2.5 sm:text-[0.8125rem]",
			"tv-cursor tv:h-[2.6rem] tv:gap-[0.7rem] tv:rounded-[0.5rem] tv:px-[0.7rem] tv:text-[0.95rem] tv:leading-[1.3rem]"
		)}
	>
		<Icon
			aria-hidden
			className={cn(
				"size-[1.125rem] shrink-0 sm:size-[0.9375rem] tv:size-[1.1rem]",
				filled && "fill-current"
			)}
		/>
		<span className="min-w-0 flex-1 truncate text-left">{label}</span>
		{end && (
			<span className="shrink-0 text-[0.9375rem] tabular-nums opacity-60 sm:text-xs tv:text-[0.8rem]">
				{end}
			</span>
		)}
	</button>
);

/**
 * What there is to do with a group, a movie or the like, in sections, and
 * whatever else goes under them. On a computer it's a card where it was opened
 * (`at`), and on a phone a sheet at the foot of the screen. On a TV it's beside
 * what has the focus, and the rest of the page dims. Escape, Back and a press
 * outside close it.
 */
export const ActionMenu = ({
	label,
	detail,
	sections,
	status = "",
	at,
	litList = false,
	onClose,
	children,
}: {
	/** What it's about. Only a phone shows it, with `detail` at the end of the line. */
	label: string;
	detail?: string;
	sections: readonly ActionMenuSection[];
	/** Under the rows, such as why a pick didn't work. */
	status?: string;
	/** Where it opens. It's what has the focus when that's not given. */
	at?: PopoverAnchor;
	/** On a TV, keeps the whole list lit, and not only the row. */
	litList?: boolean;
	onClose: () => void;
	children?: ReactNode;
}) => {
	const tv = getPlatform() === "tv";
	const [opener] = useState(() => document.activeElement!);
	const [place, setPlace] = useState<CSSProperties>();
	const [lit] = useState((): CSSProperties | undefined => {
		if (!tv) return undefined;
		const list = litList ? opener.closest(`[${TV_LIST_ATTRIBUTE}]`) : null;
		const { left, top, width, height } = (list ?? opener).getBoundingClientRect();
		return { left, top, width, height };
	});
	const { sheetRef, handleProps } = useSheetDrag({
		onClose,
		enabled: !tv && window.innerWidth < SHEET_BELOW,
	});
	useLayoutEffect(() => {
		const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
		const { left, top } = popoverPlace(
			at ?? { box: opener.getBoundingClientRect() },
			sheetRef.current!.getBoundingClientRect(),
			{ width: window.innerWidth, height: window.innerHeight },
			GAP * rem
		);
		setPlace({ "--left": `${left}px`, "--top": `${top}px` } as CSSProperties);
	}, [at, opener, sheetRef]);
	// A TV's remote moves between them by where they are.
	const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
		if (tv) return;
		const buttons = [...e.currentTarget.querySelectorAll("button")];
		const to = listKeyTarget(
			e.key,
			buttons.indexOf(document.activeElement as HTMLButtonElement),
			buttons.length
		);
		if (to === null) return;
		e.preventDefault();
		buttons[to].focus();
	};

	return createPortal(
		<Dialog
			label={label}
			onClose={onClose}
			overlayClassName="bg-black/55 sm:bg-transparent"
			className="contents"
		>
			{tv && (
				<div
					aria-hidden
					className="absolute rounded-[0.55rem] shadow-[0_0_0_100vmax_hsl(var(--background)/0.62)]"
					style={lit}
				/>
			)}
			<div
				ref={sheetRef}
				onKeyDown={onKeyDown}
				style={place}
				className={cn(
					"dialog-card absolute inset-x-0 bottom-0 overflow-y-auto rounded-t-[1.125rem] border-t border-border bg-card px-2.5 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-foreground shadow-2xl transition-[translate] duration-300 ease-out motion-reduce:transition-none",
					"sm:inset-auto sm:top-(--top) sm:left-(--left) sm:w-76 sm:rounded-xl sm:border sm:p-1.5 sm:transition-none",
					"tv:w-[20.5rem] tv:rounded-[0.8rem] tv:bg-[hsl(220_15%_12%)] tv:p-[0.4rem]"
				)}
			>
				<div {...handleProps} className="sm:hidden">
					<div className="mx-auto mt-2.5 h-1 w-9 rounded-full bg-border" />
					<div className="flex items-baseline gap-2.5 px-3 pt-3.5 pb-2">
						<p className="min-w-0 flex-1 truncate text-[1.0625rem] font-semibold">
							{label}
						</p>
						{detail && (
							<p className="text-[0.8125rem] text-muted-foreground">{detail}</p>
						)}
					</div>
				</div>
				{sections.map((items, i) => (
					<Fragment key={items[0].label}>
						{i > 0 && <Line />}
						{items.map((item) => (
							<Row key={item.label} {...item} />
						))}
					</Fragment>
				))}
				{children && (
					<>
						{sections.length > 0 && <Line />}
						{children}
					</>
				)}
				<p
					role="status"
					className="px-3 py-2 text-xs opacity-70 empty:hidden tv:px-[0.7rem] tv:py-[0.4rem] tv:text-[0.8rem] tv:leading-[1.1rem]"
				>
					{status}
				</p>
			</div>
		</Dialog>,
		document.body
	);
};
