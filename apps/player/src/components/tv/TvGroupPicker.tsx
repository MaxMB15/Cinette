// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Minus, Square, SquareCheck } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { useChanged } from "@/hooks/useChanged";
import { KINDS, KIND_NOUNS, prefixLabel, shownState, useGroupPicker } from "@/hooks/useGroupPicker";
import { formatCount } from "@/lib/format";
import { focusTvStart } from "@/lib/tv-focus";
import type { ContentKind } from "@/lib/types";
import { cn } from "@/lib/utils";
import { TvList } from "./TvList";
import { TvPickPanel } from "./TvPickPanel";
import { COLUMN_HEIGHT, TvButton, TvHeader, TvHeaderButton } from "./ui";

const ROW_HEIGHT = 2.75;
/** What the buttons and the line above the prefixes take of their column. */
const ABOVE_PREFIXES = 8.75;

/** Whether all, some or none of a row's groups show. */
const Tick = ({ state }: { state: "all" | "some" | "none" }) => (
	<span
		className={cn(
			"flex size-[1.4rem] shrink-0 items-center justify-center rounded-[0.35rem]",
			state === "none" ? "border-[0.125rem] border-current opacity-55" : "bg-primary"
		)}
	>
		{state === "all" && (
			<Check
				aria-hidden
				strokeWidth={3.4}
				className="size-[0.95rem] text-[hsl(220_14%_7%)]"
			/>
		)}
		{state === "some" && (
			<Minus aria-hidden strokeWidth={4} className="size-[0.95rem] text-[hsl(220_14%_7%)]" />
		)}
	</span>
);

const STATE_TEXT = { all: "Shown", some: "Some shown", none: "Hidden" };

const TickRow = ({
	label,
	end,
	state,
}: {
	label: string;
	end: string;
	state: "all" | "some" | "none";
}) => (
	<div className="flex h-full items-center gap-[0.8rem] rounded-[0.5rem] px-[0.75rem] text-base font-medium">
		<Tick state={state} />
		<span className={cn("tv-name min-w-0 flex-1 truncate", state === "none" && "opacity-60")}>
			{label}
		</span>
		<span className="sr-only">{` ${STATE_TEXT[state]} `}</span>
		<span className="shrink-0 text-[0.8rem] leading-[1rem] tabular-nums opacity-70">{end}</span>
	</div>
);

/**
 * The whole screen for picking which groups show: all or none of them, the
 * ones that start alike, or one at a time. Back closes it, and the lists of
 * channels change then.
 */
export const TvGroupPicker = ({ kind, onClose }: { kind: ContentKind; onClose: () => void }) => {
	const picker = useGroupPicker(kind);
	const { groups, prefixes, provider } = picker;
	const [group, setGroup] = useState(0);
	const [prefix, setPrefix] = useState(0);
	const [pickingProvider, setPickingProvider] = useState(false);
	// Another kind or provider has other groups.
	if (useChanged(`${picker.kind} ${provider?.id}`)) {
		setGroup(0);
		setPrefix(0);
	}
	// The groups take the focus from the header once they're in.
	const columnsRef = useRef<HTMLDivElement>(null);
	const loaded = !picker.loading;
	useEffect(() => {
		if (loaded) focusTvStart(columnsRef.current!);
	}, [loaded]);
	return (
		<Dialog
			label="Choose groups"
			onClose={onClose}
			overlayClassName="bg-background"
			className="size-full px-[2rem] text-foreground"
		>
			<TvHeader title="Choose groups">
				<div className="flex gap-[0.25rem]">
					{KINDS.map(({ kind, label }) => (
						<TvHeaderButton
							key={kind}
							aria-pressed={picker.kind === kind}
							className={picker.kind === kind ? "bg-white/20" : "bg-transparent"}
							onClick={() => picker.setKind(kind)}
						>
							{label}
						</TvHeaderButton>
					))}
				</div>
			</TvHeader>
			<div ref={columnsRef} className="flex gap-[1rem] px-[1.5rem]">
				<div className="w-[14rem] shrink-0">
					<TvButton className="w-full" onClick={() => picker.set(groups, false)}>
						<SquareCheck aria-hidden className="size-[1.25rem]" />
						Show all
					</TvButton>
					<TvButton
						className="mt-[0.5rem] w-full"
						onClick={() => picker.set(groups, true)}
					>
						<Square aria-hidden className="size-[1.25rem]" />
						Hide all
					</TvButton>
					{prefixes.length > 0 && (
						<>
							<p className="mt-[1.1rem] mb-[0.3rem] px-[0.75rem] text-[0.875rem] leading-[1.25rem] font-medium opacity-70">
								Starts with
							</p>
							<TvList
								items={prefixes}
								label="Starts with"
								itemKey={prefixLabel}
								active={prefix}
								onActiveChange={setPrefix}
								onSelect={(p) =>
									picker.set(p.groups, shownState(p.groups) === "all")
								}
								rowHeight={ROW_HEIGHT}
								height={COLUMN_HEIGHT - ABOVE_PREFIXES}
								itemClassName="rounded-[0.5rem]"
								renderItem={(p) => (
									<TickRow
										label={prefixLabel(p)}
										end={`${p.groups.filter((g) => !g.group.hidden).length} of ${p.groups.length}`}
										state={shownState(p.groups)}
									/>
								)}
							/>
						</>
					)}
				</div>
				<TvList
					className="w-[25rem] shrink-0"
					items={groups}
					label="Groups"
					// Stryker disable next-line ArrowFunction: without keys React goes by the place, which gives the same rows.
					itemKey={(g) => g.id}
					active={group}
					onActiveChange={setGroup}
					onSelect={(g) => picker.set([g], !g.group.hidden)}
					rowHeight={ROW_HEIGHT}
					height={COLUMN_HEIGHT}
					start
					itemClassName="rounded-[0.5rem]"
					renderItem={(g) => (
						<TickRow
							label={g.name}
							end={g.channelCount.toLocaleString()}
							state={shownState([g])}
						/>
					)}
				/>
				<div className="min-w-0 flex-1 pl-[0.75rem]">
					{picker.providers.length > 1 && (
						<TvButton
							className="mb-[1.5rem] w-full"
							aria-label={`Provider: ${provider.name}`}
							onClick={() => setPickingProvider(true)}
						>
							<span className="min-w-0 flex-1 truncate text-left">
								{provider.name}
							</span>
							<ChevronDown aria-hidden className="size-[1rem]" />
						</TvButton>
					)}
					<div role="status">
						{picker.loading ? (
							<p className="text-base opacity-75">Loading the groups</p>
						) : (
							<>
								<p className="text-[3.2rem] leading-[4rem] font-semibold tracking-tight tabular-nums">
									{picker.shownCount} of {groups.length}
								</p>
								<p className="text-base opacity-75">
									groups show
									{picker.shownCount > 0 &&
										`, with ${formatCount(picker.channelCount, KIND_NOUNS[picker.kind])}`}
								</p>
							</>
						)}
						{picker.failed && (
							<p className="mt-[0.5rem] text-base text-red-400">
								That didn&apos;t work. Try again.
							</p>
						)}
					</div>
					{provider && (
						<>
							<p className="mt-[1.75rem] mb-[0.5rem] text-[0.875rem] leading-[1.25rem] font-medium opacity-70">
								When {provider.name} adds a group
							</p>
							<TvButton
								className="w-full"
								onClick={() => picker.setHidesNew(!picker.hidesNew)}
							>
								{picker.hidesNew ? "Hide it" : "Show it"}
							</TvButton>
						</>
					)}
					<p className="mt-[1.3rem] text-[0.875rem] leading-[1.25rem] opacity-70">
						Favorites always show, even from a hidden group.
					</p>
				</div>
			</div>
			{pickingProvider && (
				<TvPickPanel
					title="Provider"
					label="Providers"
					picks={picker.providers.map((p) => ({ key: p.id, label: p.name }))}
					current={provider.id}
					className="bg-card"
					onPick={(id) => {
						picker.setProvider(id);
						setPickingProvider(false);
					}}
					onClose={() => setPickingProvider(false)}
				/>
			)}
		</Dialog>
	);
};
