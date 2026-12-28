// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { Search } from "lucide-react";
import { DIALOG_MUTED, DialogButton, DialogCard } from "@/components/ui/dialog-card";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import {
	KINDS,
	KIND_NOUNS,
	prefixLabel,
	shownState,
	useGroupPicker,
	type PickableGroup,
} from "@/hooks/useGroupPicker";
import { useChanged } from "@/hooks/useChanged";
import { formatCount } from "@/lib/format";
import { searchByName } from "@/lib/search";
import { NO_CORRECTIONS } from "@/lib/text-input";
import type { ContentKind } from "@/lib/types";
import { cn } from "@/lib/utils";
import { VirtualList } from "./VirtualList";

const ROW_HEIGHT = 44;
const SMALL_BUTTON = cn(
	"shrink-0 rounded-md bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring pointer-coarse:min-h-9"
);

const GroupRow = ({
	group,
	onToggle,
	onOnly,
}: {
	group: PickableGroup;
	onToggle: () => void;
	onOnly: () => void;
}) => (
	<div className="group flex h-full items-center rounded-lg pr-3 hover:bg-accent/60">
		<label className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-3 pl-3 text-sm font-medium">
			<input
				type="checkbox"
				checked={!group.group.hidden}
				onChange={onToggle}
				className="size-4 shrink-0 accent-primary scheme-dark"
			/>
			<span className={cn("truncate", group.group.hidden && "text-foreground/60")}>
				{group.name}
			</span>
		</label>
		<button
			type="button"
			aria-label={`Show only ${group.name}`}
			onClick={onOnly}
			className={cn(
				SMALL_BUTTON,
				"opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
			)}
		>
			Only this
		</button>
		<span className={cn("w-14 text-right text-xs tabular-nums", DIALOG_MUTED)}>
			{group.channelCount.toLocaleString()}
		</span>
	</div>
);

/**
 * The dialog for picking which groups show. A prefix or a search narrows the
 * list, and Show all and Hide all then go for what's left of it. The lists of
 * channels change when it closes.
 */
export const GroupPicker = ({ kind, onClose }: { kind: ContentKind; onClose: () => void }) => {
	const picker = useGroupPicker(kind);
	const { groups, prefixes, provider } = picker;
	const [filter, setFilter] = useState("");
	const [prefix, setPrefix] = useState<string | null>(null);
	if (useChanged(`${picker.kind} ${provider?.id}`)) {
		setPrefix(null);
		setFilter("");
	}
	// A prefix that's gone, as after a refresh, narrows nothing.
	const alike = prefixes.find((p) => prefixLabel(p) === prefix)?.groups ?? groups;
	const listed = filter.trim() ? searchByName(alike, filter) : alike;
	return (
		<DialogCard
			title="Choose groups"
			text="Favorites always show, even from a hidden group."
			onClose={onClose}
			focusTitle
			className="sm:w-[42rem]"
			note={
				<span role="status">
					{picker.failed
						? "That didn't work. Try again."
						: picker.loading
							? "Loading the groups"
							: `${picker.shownCount} of ${formatCount(groups.length, "group")} show, with ${formatCount(picker.channelCount, KIND_NOUNS[picker.kind])}`}
				</span>
			}
			buttons={
				<DialogButton kind="main" onClick={onClose}>
					Done
				</DialogButton>
			}
		>
			<div className="flex flex-wrap items-center gap-2">
				<SegmentedControl
					aria-label="Kind"
					value={picker.kind}
					onChange={picker.setKind}
					options={KINDS.map(({ kind, label }) => ({ value: kind, label }))}
				/>
				{picker.providers.length > 1 && (
					<Select
						aria-label="Provider"
						className="w-full sm:ml-auto sm:w-48"
						value={provider.id}
						onChange={picker.setProvider}
						options={picker.providers.map((p) => ({ value: p.id, label: p.name }))}
					/>
				)}
			</div>
			<div className="flex items-center gap-2">
				<div className="relative min-w-0 flex-1">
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
				<button
					type="button"
					className={SMALL_BUTTON}
					onClick={() => picker.set(listed, false)}
				>
					Show all
				</button>
				<button
					type="button"
					className={SMALL_BUTTON}
					onClick={() => picker.set(listed, true)}
				>
					Hide all
				</button>
			</div>
			{prefixes.length > 0 && (
				<div role="group" aria-label="Starts with" className="flex flex-wrap gap-1.5">
					{prefixes.map((p) => {
						const label = prefixLabel(p);
						const shown = p.groups.filter((g) => !g.group.hidden).length;
						return (
							<button
								key={label}
								type="button"
								aria-pressed={prefix === label}
								onClick={() => setPrefix(prefix === label ? null : label)}
								className={cn(
									SMALL_BUTTON,
									prefix === label &&
										"bg-primary/25 text-foreground hover:bg-primary/35",
									shownState(p.groups) === "none" && "opacity-70"
								)}
							>
								{`${label} `}
								<span className="ml-1 opacity-70 tabular-nums">
									{shown} of {p.groups.length}
								</span>
							</button>
						);
					})}
				</div>
			)}
			<VirtualList
				className="-mx-3 h-80 max-h-[45vh] shrink-0"
				count={listed.length}
				rowHeight={ROW_HEIGHT}
				placeholder={
					listed.length === 0 && !picker.loading ? (
						<p className={cn("py-10 text-center text-sm", DIALOG_MUTED)}>
							{filter.trim()
								? `No group is called "${filter.trim()}"`
								: "No groups here"}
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
			{provider && (
				<div className="flex items-center justify-between gap-3">
					<span className="text-sm">When {provider.name} adds a group</span>
					<SegmentedControl
						aria-label={`When ${provider.name} adds a group`}
						value={picker.hidesNew}
						onChange={picker.setHidesNew}
						options={[
							{ value: false, label: "Show it" },
							{ value: true, label: "Hide it" },
						]}
					/>
				</div>
			)}
		</DialogCard>
	);
};
