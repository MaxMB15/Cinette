// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/** What the dialogs between two devices are made of. */

import { createElement, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Laptop, Monitor, Smartphone, Tablet, Tv, type LucideIcon } from "lucide-react";
import { DIALOG_MUTED, DialogButton, DialogCard } from "@/components/ui/dialog-card";
import { formatCount } from "@/lib/format";
import type { Link } from "@/lib/remote-control";
import { secondsLeft, thisDeviceType } from "@/lib/remote-devices";
import type { Stat } from "@/lib/remote-transfer";
import { cn } from "@/lib/utils";

const ICONS: Partial<Record<string, LucideIcon>> = {
	mac: Laptop,
	"linux-pc": Monitor,
	"windows-pc": Monitor,
	ipad: Tablet,
	"android-tablet": Tablet,
	"android-tv": Tv,
	"fire-tv": Tv,
};

/** The icon for a device of `type`, as the protocol spells it. */
export const deviceIcon = (type?: string): LucideIcon => (type && ICONS[type]) || Smartphone;

export const DeviceIcon = ({ type, className }: { type?: string; className?: string }) =>
	createElement(deviceIcon(type), { className, strokeWidth: 1.8, "aria-hidden": true });

/** A device's icon in a tile, blue for the one that asks or sends. */
export const DeviceTile = ({
	type,
	active = false,
	className,
}: {
	type?: string;
	active?: boolean;
	className?: string;
}) => {
	return (
		<span
			className={cn(
				"flex size-[3.25rem] shrink-0 items-center justify-center rounded-2xl tv:size-[3.2rem]",
				active ? "bg-primary/20 text-primary" : "bg-accent text-foreground/80",
				className
			)}
		>
			<DeviceIcon type={type} className="size-1/2" />
		</span>
	);
};

/** Two devices joined by dots, which fade toward the one that has to answer. */
export const DeviceLink = ({ from, to }: { from: string; to: string }) => (
	<div className="flex items-center gap-3.5" aria-hidden>
		<DeviceTile type={from} active />
		<span className="flex w-[4.5rem] justify-between">
			{[100, 75, 55, 35, 20].map((opacity) => (
				<span
					key={opacity}
					className="size-1.5 rounded-full bg-primary"
					style={{ opacity: opacity / 100 }}
				/>
			))}
		</span>
		<DeviceTile type={to} />
	</div>
);

/** The code both screens show, a tile for each digit. */
export const CodeTiles = ({ code }: { code: string }) => (
	<p className="flex justify-center gap-1.5 sm:gap-2 tv:gap-[0.4rem]">
		{code.split("").map((digit, i) => (
			<span
				key={i}
				aria-hidden
				className={cn(
					"flex h-14 max-w-[2.875rem] flex-1 items-center justify-center rounded-xl border border-white/12 bg-white/3 text-2xl font-semibold tabular-nums sm:h-[3.75rem] sm:max-w-[3.25rem] sm:text-[1.75rem] tv:h-[3.4rem] tv:max-w-[2.8rem] tv:rounded-[0.6rem] tv:text-[1.75rem]",
					// Two groups of three are easier to compare.
					i === 2 && code.length === 6 && "mr-1.5 sm:mr-2 tv:mr-[0.4rem]"
				)}
			>
				{digit}
			</span>
		))}
		<span className="sr-only">Code {code.split("").join(" ")}</span>
	</p>
);

/** A thin bar, filled to `share` of its length. */
export const Bar = ({ share }: { share: number }) => (
	<div className="h-[5px] w-full overflow-hidden rounded-full bg-accent" aria-hidden>
		<div
			className="h-full rounded-full bg-primary transition-[width] duration-300 ease-linear"
			style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%` }}
		/>
	</div>
);

/** `performance.now()`, read again four times a second while it's used. */
export const useClock = (): number => {
	const [now, setNow] = useState(() => performance.now());
	useEffect(
		() => {
			const timer = setInterval(() => setNow(performance.now()), 250);
			return () => clearInterval(timer);
		},
		// Stryker disable next-line ArrayDeclaration: any list that never changes runs the effect once, as this one does.
		[]
	);
	return now;
};

/** How long a request still has, as a bar and in words. */
export const TimeLeft = ({ expiresAt }: { expiresAt: number }) => {
	const now = useClock();
	// The bar starts full, with what was left when it first showed.
	const [total] = useState(() => expiresAt - now);
	const left = secondsLeft(expiresAt, now);
	return (
		<div className="w-full space-y-2">
			<Bar share={(expiresAt - now) / total} />
			<p
				className={cn(
					"text-center text-[0.8125rem] tabular-nums tv:text-[0.875rem]",
					DIALOG_MUTED
				)}
			>
				{left === 0 ? "Expired" : `${formatCount(left, "second")} left to answer`}
			</p>
		</div>
	);
};

export interface Point {
	icon: LucideIcon;
	text: ReactNode;
	/** Something that doesn't happen, such as logins that stay here. */
	quiet?: boolean;
}

/** What a request means, a line each. */
export const Points = ({ points }: { points: Point[] }) => (
	<ul className="space-y-3 text-[0.9375rem] leading-snug sm:text-sm tv:text-[1.0625rem]">
		{points.map(({ icon: Icon, text, quiet }, i) => (
			<li key={i} className="flex items-start gap-3">
				<Icon
					className={cn(
						"size-5 shrink-0 sm:size-[1.125rem] tv:size-[1.25rem]",
						quiet ? "text-foreground/60" : "text-primary"
					)}
					strokeWidth={1.8}
					aria-hidden
				/>
				<span className="min-w-0 text-foreground/85 wrap-break-word">{text}</span>
			</li>
		))}
	</ul>
);

/** A line of small print with an icon, such as a lock. */
export const SmallPrint = ({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) => (
	<p className={cn("flex gap-2.5 text-[0.8125rem] leading-snug", DIALOG_MUTED)}>
		<Icon className="mt-px size-4 shrink-0" strokeWidth={1.8} aria-hidden />
		<span>{children}</span>
	</p>
);

/** A sunken box on a dialog, around a code or a number. */
export const PANEL = cn("rounded-2xl border border-border bg-background/60");

/** One of the things to send, with a box to tick. */
export const PickRow = ({
	icon: Icon,
	label,
	value,
	...input
}: Omit<ComponentProps<"input">, "value"> & {
	icon: LucideIcon;
	label: ReactNode;
	/** At the end, such as how many there are. */
	value?: ReactNode;
}) => (
	<label
		className={cn(
			"flex min-h-12 items-center gap-3 rounded-xl bg-white/4 px-3.5 py-2 text-[0.9375rem] sm:text-sm",
			input.disabled && "opacity-50"
		)}
	>
		<input
			type="checkbox"
			className="size-[1.125rem] shrink-0 scheme-dark accent-primary"
			{...input}
		/>
		<Icon className="size-5 shrink-0 text-foreground/60" strokeWidth={1.8} aria-hidden />
		<span className="min-w-0 flex-1 truncate">{label}</span>{" "}
		<span className={cn("shrink-0 tabular-nums", DIALOG_MUTED)}>{value}</span>
	</label>
);

/** Numbers side by side, each over what it counts. */
export const Stats = ({ stats, label }: { stats: Stat[]; label: string }) => (
	<ul className="grid grid-cols-2 gap-2 sm:flex" aria-label={label}>
		{stats.map(({ count, what }) => (
			<li key={what} className={cn(PANEL, "px-4 py-3 sm:flex-1")}>
				<span className="block text-2xl font-semibold tabular-nums">{count}</span>{" "}
				<span className={cn("block text-xs", DIALOG_MUTED)}>{what}</span>
			</li>
		))}
	</ul>
);

/**
 * Shown while this device waits for another one to allow something: the two
 * devices, the code to compare with the one on that screen, and Cancel.
 */
export const WaitingCard = ({
	link,
	title,
	text,
	expiresAt,
	onCancel,
	children,
}: {
	link: Link;
	title?: ReactNode;
	text?: string;
	/** When the request runs out, once the other device shows it. */
	expiresAt?: number;
	onCancel: () => void;
	children?: ReactNode;
}) => (
	<DialogCard
		onClose={onCancel}
		top={<DeviceLink from={thisDeviceType()} to={link.deviceType} />}
		title={
			title ?? (
				<>
					Choose Allow on <bdi>{link.name}</bdi>
				</>
			)
		}
		text={
			<span role="status">
				{text ??
					"It's showing a question right now. The code there should be the same as this one."}
			</span>
		}
		buttons={<DialogButton onClick={onCancel}>Cancel</DialogButton>}
	>
		{link.code && (
			<div className={cn(PANEL, "space-y-4 p-4 sm:p-5")}>
				<CodeTiles code={link.code} />
				{expiresAt !== undefined && <TimeLeft expiresAt={expiresAt} />}
			</div>
		)}
		{children}
	</DialogCard>
);
