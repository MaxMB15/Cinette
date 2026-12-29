// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { Eye, EyeOff, Search } from "lucide-react";
import { Chip, ChipCount } from "@/components/ui/chip";
import { DIALOG_MUTED, DialogButton, DialogCard } from "@/components/ui/dialog-card";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import {
	shownOf,
	shownState,
	useGroupPicker,
	type PickableGroup,
	type PickerPart,
} from "@/hooks/useGroupPicker";
import { useChanged } from "@/hooks/useChanged";
import { searchByName } from "@/lib/search";
import { NO_CORRECTIONS } from "@/lib/text-input";
import type { ContentKind } from "@/lib/types";
import { cn } from "@/lib/utils";
import { VirtualList } from "./VirtualList";

const ROW_HEIGHT = 40;
const FOCUS = cn("focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring");

const GroupRow = ({
	group: { name, channelCount, group },
	onToggle,
	onOnly,
}: {
	group: PickableGroup;
	onToggle: () => void;
	onOnly: () => void;
}) => {
	const Icon = group.hidden ? EyeOff : Eye;
	return (
		<div className="group relative flex h-full items-center rounded-lg hover:bg-accent">
			<button
				type="button"
				role="switch"
				aria-checked={!group.hidden}
				onClick={onToggle}
				className={cn(
					"flex h-full min-w-0 flex-1 items-center gap-3.5 rounded-lg px-3 text-left text-[0.9375rem] font-medium sm:text-[0.8125rem]",
					FOCUS,
					group.hidden && "text-foreground/45"
				)}
			>
				<span className="min-w-0 flex-1 truncate">{name}</span>
				<span className="text-xs tabular-nums opacity-65">
					{channelCount.toLocaleString()}
				</span>
				<Icon aria-hidden className="size-4 shrink-0" />
			</button>
			<button
				type="button"
				aria-label={`Show only ${name}`}
				onClick={onOnly}
				className={cn(
					"absolute right-24 rounded-md bg-secondary px-2 py-1 text-[0.6875rem] font-medium text-secondary-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 pointer-coarse:hidden",
					FOCUS
				)}
			>
				Only this
			</button>
		</div>
	);
};

/** The groups that start alike: a column on a computer, and chips on a phone. */
const Parts = ({
	parts,
	at,
	onChange,
}: {
	parts: readonly PickerPart[];
	at: number;
	onChange: (at: number) => void;
}) => (
	<div
		role="group"
		aria-label="Starts with"
		className="scrollbar-hide -mx-5 flex shrink-0 gap-1.5 overflow-x-auto px-5 sm:mx-0 sm:w-48 sm:flex-col sm:gap-0 sm:overflow-y-auto sm:px-0"
	>
		{parts.map(({ label, groups }, i) => (
			<Chip
				key={label}
				aria-pressed={i === at}
				active={i === at}
				onClick={() => onChange(i)}
				className={cn(
					FOCUS,
					"sm:h-9 sm:rounded-lg sm:text-[0.8125rem] sm:text-foreground",
					i === at ? "sm:bg-accent sm:hover:bg-accent" : "sm:bg-transparent"
				)}
			>
				{label}
				<ChipCount className="ml-1.5 text-[10px] tabular-nums opacity-60 sm:ml-auto sm:text-xs">
					{shownOf(groups)}
				</ChipCount>
			</Chip>
		))}
	</div>
);

/**
 * The dialog for picking which groups show: the ones that start alike, or that
 * a search finds, with an eye on each. The line over them hides or shows all
 * that are listed. The lists of channels change when it closes.
 */
export const GroupPicker = ({ kind, onClose }: { kind: ContentKind; onClose: () => void }) => {
	const picker = useGroupPicker(kind);
	const { groups, parts, provider } = picker;
	const [filter, setFilter] = useState("");
	const [partAt, setPartAt] = useState(0);
	if (useChanged(provider?.id)) {
		setPartAt(0);
		setFilter("");
	}
	const query = filter.trim();
	// The render that changes provider still has the old one's place.
	const part = parts[partAt] ?? parts[0];
	const listed = query ? searchByName(part.groups, query) : part.groups;
	const hides = shownState(listed) !== "none";
	const BulkIcon = hides ? EyeOff : Eye;
	const newGroups = provider && `New groups from ${provider.name}`;
	return (
		<DialogCard
			title="Choose groups"
			text={
				<span role="status">
					{picker.failed
						? "That didn't work. Try again."
						: picker.loading
							? "Loading the groups"
							: `${shownOf(groups)} show. Favorites always do.`}
				</span>
			}
			corner={
				<button
					type="button"
					onClick={onClose}
					className="self-start rounded-md px-1 text-base font-semibold text-primary sm:hidden"
				>
					Done
				</button>
			}
			onClose={onClose}
			focusTitle
			className="sm:w-[47.5rem]"
			note={
				newGroups && (
					<div className="flex items-center justify-between gap-3 text-foreground sm:justify-start">
						<span className="truncate text-[0.9375rem] leading-5 font-medium sm:text-[0.8125rem]">
							{newGroups}
						</span>
						<SegmentedControl
							aria-label={newGroups}
							value={picker.hidesNew}
							onChange={picker.setHidesNew}
							options={[
								{ value: false, label: "Show" },
								{ value: true, label: "Hide" },
							]}
						/>
					</div>
				)
			}
			buttons={
				<DialogButton kind="main" onClick={onClose} className="max-sm:hidden">
					Done
				</DialogButton>
			}
		>
			{picker.providers.length > 1 && (
				<Select
					aria-label="Provider"
					className="w-full sm:w-64"
					value={provider.id}
					onChange={picker.setProvider}
					options={picker.providers.map((p) => ({ value: p.id, label: p.name }))}
				/>
			)}
			<div className="flex min-h-0 flex-col gap-3 sm:h-[26rem] sm:max-h-[60vh] sm:flex-row sm:gap-4">
				{parts.length > 1 && <Parts parts={parts} at={partAt} onChange={setPartAt} />}
				<div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
					<div className="relative shrink-0">
						<Search
							aria-hidden
							className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
						/>
						<Input
							aria-label="Find a group"
							placeholder="Find a group"
							value={filter}
							onChange={(e) => setFilter(e.target.value)}
							{...NO_CORRECTIONS}
							className="h-9 border-transparent bg-secondary pl-8 focus-visible:border-primary focus-visible:ring-0 focus-visible:ring-offset-0"
						/>
					</div>
					{listed.length > 0 && (
						<button
							type="button"
							onClick={() => picker.set(listed, hides)}
							className={cn(
								"flex h-10 shrink-0 items-center gap-3 rounded-lg px-3 text-[0.9375rem] font-medium text-[hsl(214_92%_74%)] hover:bg-accent sm:h-9 sm:text-[0.8125rem]",
								FOCUS
							)}
						>
							<BulkIcon aria-hidden className="size-4" />
							{`${hides ? "Hide" : "Show"} all ${listed.length} ${query ? "found" : part.noun}`}
						</button>
					)}
					<VirtualList
						className="h-[45vh] shrink-0 sm:h-auto sm:min-h-0 sm:flex-1 sm:shrink"
						count={listed.length}
						rowHeight={ROW_HEIGHT}
						placeholder={
							listed.length === 0 && !picker.loading ? (
								<p className={cn("py-10 text-center text-sm", DIALOG_MUTED)}>
									{query ? `No group is called "${query}"` : "No groups here"}
								</p>
							) : undefined
						}
						renderRow={(i) => (
							<GroupRow
								group={listed[i]}
								onToggle={() => picker.set([listed[i]], !listed[i].group.hidden)}
								onOnly={() => picker.only(listed[i])}
							/>
						)}
					/>
				</div>
			</div>
		</DialogCard>
	);
};
