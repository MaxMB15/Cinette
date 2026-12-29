// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useMemo, useRef, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { useChanged } from "@/hooks/useChanged";
import { shownState, useGroupPicker, type PickableGroup } from "@/hooks/useGroupPicker";
import { moveFocus, focusTvStart } from "@/lib/tv-focus";
import type { ContentKind } from "@/lib/types";
import { cn } from "@/lib/utils";
import { TvList } from "./TvList";
import { TvPickPanel } from "./TvPickPanel";
import { COLUMN_HEIGHT, TV_FADED, TvButton, TvHeader, TvTextRow } from "./ui";

const ROW_HEIGHT = 2.75;
/** What the button over the groups takes of their column. */
const ABOVE_GROUPS = 3.35;

/** The groups whose names start alike, or all of them. */
interface Part {
	label: string;
	/** What its button calls them, such as "US groups". */
	noun: string;
	groups: readonly PickableGroup[];
}

const shownOf = (groups: readonly PickableGroup[]): string =>
	`${groups.filter(({ group }) => !group.hidden).length} of ${groups.length}`;

const GroupRow = ({ group: { name, channelCount, group } }: { group: PickableGroup }) => {
	const Icon = group.hidden ? EyeOff : Eye;
	return (
		<div
			className={cn(
				"flex h-full items-center gap-[0.8rem] px-[0.75rem] text-base font-medium",
				group.hidden && TV_FADED
			)}
		>
			<span className="tv-name min-w-0 flex-1 truncate">{name}</span>
			<span className="shrink-0 text-[0.8rem] leading-[1rem] tabular-nums opacity-70">
				{channelCount.toLocaleString()}
			</span>
			<Icon
				aria-label={group.hidden ? "Hidden" : "Shows"}
				className="size-[1.1rem] shrink-0"
			/>
		</div>
	);
};

/** A choice in the last column, with what's picked at its end. */
const ChoiceRow = ({
	label,
	value,
	onPress,
}: {
	label: string;
	value: string;
	onPress: () => void;
}) => (
	<TvButton className="w-full bg-transparent px-[0.75rem]" onClick={onPress}>
		<span className="flex-1 text-left">{label}</span>
		<span className="min-w-0 truncate text-[0.85rem] opacity-70">{value}</span>
	</TvButton>
);

/**
 * The page for picking which groups show: the ones that start alike on the
 * left, and the groups themselves with an eye on each. OK shows or hides one,
 * and the button over them does it for all of them. Back closes it, and the
 * lists of channels change then.
 */
export const TvGroupPicker = ({ kind, onClose }: { kind: ContentKind; onClose: () => void }) => {
	const picker = useGroupPicker(kind);
	const { groups, prefixes, provider } = picker;
	const [partAt, setPartAt] = useState(0);
	const [groupAt, setGroupAt] = useState(0);
	const [pickingProvider, setPickingProvider] = useState(false);
	// Another provider has other groups.
	if (useChanged(provider?.id)) {
		setPartAt(0);
		setGroupAt(0);
	}
	const parts = useMemo(
		(): Part[] => [
			{ label: "All groups", noun: "groups", groups },
			...prefixes.map(({ prefix, groups }) => ({
				label: prefix ?? "Other",
				noun: `${prefix ?? "other"} groups`,
				groups,
			})),
		],
		[groups, prefixes]
	);
	// The render that changes provider still has the old one's place.
	const part = parts[partAt] ?? parts[0];
	const hides = shownState(part.groups) !== "none";
	// The groups take the focus once they're in.
	const columnsRef = useRef<HTMLDivElement>(null);
	const loaded = !picker.loading;
	useEffect(() => {
		if (loaded) focusTvStart(columnsRef.current!);
	}, [loaded]);
	return (
		// The rail stays in view, as beside any other page.
		<Dialog
			label="Choose groups"
			onClose={onClose}
			overlayClassName="left-[4rem] bg-background"
			className="size-full text-foreground"
		>
			<TvHeader title="Choose groups">
				<p role="status" className="pt-[0.3rem] text-[0.9rem] leading-[1.2rem] opacity-60">
					{picker.loading ? "Loading the groups" : `${shownOf(groups)} show`}
				</p>
			</TvHeader>
			<div ref={columnsRef} className="flex gap-[1rem] px-[1.5rem]">
				{prefixes.length > 0 && (
					<TvList
						className="w-[13rem] shrink-0"
						items={parts}
						label="Starts with"
						itemKey={(p) => p.label}
						active={partAt}
						onActiveChange={(i) => {
							setPartAt(i);
							setGroupAt(0);
						}}
						onSelect={() => moveFocus("right")}
						rowHeight={ROW_HEIGHT}
						height={COLUMN_HEIGHT}
						itemClassName="rounded-[0.5rem]"
						renderItem={(p) => <TvTextRow label={p.label} end={shownOf(p.groups)} />}
					/>
				)}
				<div className="w-[24rem] shrink-0">
					<TvButton
						className="mb-[0.6rem] w-full px-[0.75rem]"
						onClick={() => picker.set(part.groups, hides)}
					>
						{hides ? (
							<EyeOff aria-hidden className="size-[1.1rem]" />
						) : (
							<Eye aria-hidden className="size-[1.1rem]" />
						)}
						{`${hides ? "Hide" : "Show"} all ${part.groups.length} ${part.noun}`}
					</TvButton>
					<TvList
						items={part.groups}
						label="Groups"
						itemKey={(g) => g.id}
						active={groupAt}
						onActiveChange={setGroupAt}
						onSelect={(g) => picker.set([g], !g.group.hidden)}
						rowHeight={ROW_HEIGHT}
						height={COLUMN_HEIGHT - ABOVE_GROUPS}
						start
						itemClassName="rounded-[0.5rem]"
						renderItem={(g) => <GroupRow group={g} />}
					/>
				</div>
				<div className="min-w-0 flex-1">
					{picker.providers.length > 1 && (
						<ChoiceRow
							label="Provider"
							value={provider.name}
							onPress={() => setPickingProvider(true)}
						/>
					)}
					{provider && (
						<ChoiceRow
							label="New groups"
							value={picker.hidesNew ? "Hide" : "Show"}
							onPress={() => picker.setHidesNew(!picker.hidesNew)}
						/>
					)}
					<div className="mt-[0.7rem] px-[0.75rem] text-[0.8rem] leading-[1.2rem] opacity-70">
						{provider && <p>New groups are the ones {provider.name} adds later.</p>}
						<p className="mt-[0.5rem]">
							Favorites always show, even from a hidden group.
						</p>
					</div>
					{picker.failed && (
						<p
							role="alert"
							className="mt-[1rem] px-[0.75rem] text-[0.9rem] text-red-400"
						>
							That didn&apos;t work. Try again.
						</p>
					)}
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
