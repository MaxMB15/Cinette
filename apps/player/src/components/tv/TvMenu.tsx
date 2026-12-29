// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import {
	Fragment,
	useLayoutEffect,
	useRef,
	useState,
	type CSSProperties,
	type ReactNode,
} from "react";
import type { LucideIcon } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { TV_LIST_ATTRIBUTE } from "@/lib/tv-focus";
import { popoverPlace } from "@/lib/tv-popover";
import { cn } from "@/lib/utils";

/** How far the card stays from what it's about and from the screen's edges, in rem. */
const GAP = 0.75;

export interface TvMenuItem {
	icon: LucideIcon;
	/** Fills the icon in. */
	filled?: boolean;
	label: string;
	/** At the end of the row, such as a count or the time left. */
	end?: string;
	run: () => void;
}

/** Where the card goes, and the box that stays lit beside it. */
interface Place {
	card: CSSProperties;
	lit: CSSProperties;
}

const placeOf = (anchor: Element, lit: Element, card: Element): Place => {
	const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
	const screen = { width: window.innerWidth, height: window.innerHeight };
	const { left, top, width, height } = lit.getBoundingClientRect();
	return {
		card: popoverPlace(
			anchor.getBoundingClientRect(),
			card.getBoundingClientRect(),
			screen,
			GAP * rem
		),
		lit: { left, top, width, height },
	};
};

const Line = () => <div className="mx-[0.3rem] my-[0.4rem] h-px bg-border" />;

/**
 * What the Menu key, or a held OK, opens beside a row or a poster: what there
 * is to do with it, in sections, and whatever else goes under them. The rest
 * of the page dims, and Back closes it.
 */
export const TvMenu = ({
	label,
	sections,
	status = "",
	litList = false,
	onClose,
	children,
}: {
	/** What it's about, for a screen reader. */
	label: string;
	sections: readonly (readonly TvMenuItem[])[];
	/** Under the rows, such as why a pick didn't work. */
	status?: string;
	/** Keeps the whole list lit, and not only the row. */
	litList?: boolean;
	onClose: () => void;
	children?: ReactNode;
}) => {
	// It opens on what has the focus.
	const [anchor] = useState(() => document.activeElement!);
	const cardRef = useRef<HTMLDivElement>(null);
	const [place, setPlace] = useState<Place>();
	useLayoutEffect(() => {
		const lit = litList ? (anchor.closest(`[${TV_LIST_ATTRIBUTE}]`) ?? anchor) : anchor;
		setPlace(placeOf(anchor, lit, cardRef.current!));
	}, [anchor, litList]);

	return (
		<Dialog label={label} onClose={onClose} overlayClassName="bg-transparent">
			<div
				aria-hidden
				className="absolute rounded-[0.55rem] shadow-[0_0_0_100vmax_hsl(var(--background)/0.62)]"
				style={place?.lit}
			/>
			<div
				ref={cardRef}
				className="absolute w-[20.5rem] rounded-[0.8rem] border border-border bg-[hsl(220_15%_12%)] p-[0.4rem] text-foreground shadow-[0_1.2rem_3rem_rgb(0_0_0/0.6)]"
				style={place?.card}
			>
				{sections.map((items, i) => (
					<Fragment key={items[0].label}>
						{i > 0 && <Line />}
						{items.map(({ icon: Icon, filled, label, end, run }) => (
							<button
								key={label}
								type="button"
								onClick={run}
								className="tv-cursor flex h-[2.6rem] w-full items-center gap-[0.7rem] rounded-[0.5rem] px-[0.7rem] text-[0.95rem] leading-[1.3rem] font-medium"
							>
								<Icon
									aria-hidden
									className={cn(
										"size-[1.1rem] shrink-0",
										filled && "fill-current"
									)}
								/>
								<span className="min-w-0 flex-1 truncate text-left">{label}</span>
								{end && (
									<span className="shrink-0 text-[0.8rem] tabular-nums opacity-65">
										{end}
									</span>
								)}
							</button>
						))}
					</Fragment>
				))}
				{children && (
					<>
						<Line />
						{children}
					</>
				)}
				<p
					role="status"
					className="px-[0.7rem] py-[0.4rem] text-[0.8rem] leading-[1.1rem] opacity-70 empty:hidden"
				>
					{status}
				</p>
			</div>
		</Dialog>
	);
};
