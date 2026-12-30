// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useState } from "react";
import { Airplay, Cast, Check, Loader2 } from "lucide-react";
import { DeviceIcon } from "@/components/remote/device-parts";
import { DIALOG_MUTED, DialogButton, DialogCard } from "@/components/ui/dialog-card";
import { useChanged } from "@/hooks/useChanged";
import { useLatestRef } from "@/hooks/useLatestRef";
import {
	groupEntries,
	isDisabled,
	keepOrder,
	keepWarning,
	statusText,
	type PickerEntry,
} from "@/lib/device-picker";
import { thisDeviceType } from "@/lib/remote-devices";
import { cn } from "@/lib/utils";

interface DevicePickerProps {
	open: boolean;
	onClose: () => void;
	/** Every place video can play, "This device" included. */
	entries: PickerEntry[];
	/** The entry that receives the player's commands now. */
	activeId: string;
	/** A row was chosen, after the confirm step for a converted route. */
	onSelect: (id: string) => void;
	/** A row marked `opens` was clicked, such as AirPlay's. */
	onOpenEntry?: (id: string) => void;
	/** The picker opened, so the routes for the current item can be checked. */
	onOpen?: () => void;
	/** A line above the rows, such as why no device can be found. */
	notice?: string | null;
}

const EntryIcon = ({ entry, className }: { entry: PickerEntry; className: string }) => {
	switch (entry.kind) {
		case "local":
			return <DeviceIcon type={thisDeviceType()} className={className} />;
		case "cinette":
			return <DeviceIcon type={entry.deviceType} className={className} />;
		case "cast":
			return <Cast className={className} aria-hidden />;
		case "airplay":
			return <Airplay className={className} aria-hidden />;
	}
};

/**
 * Where to play: this device, other Cinette devices, Cast receivers and
 * AirPlay, each group under its own heading so app instances and receivers
 * are never mixed up. A row that can't be chosen stays listed, greyed out,
 * with the reason. Choosing a route this device has to convert asks first.
 */
export const DevicePicker = ({
	open,
	onClose,
	entries,
	activeId,
	onSelect,
	onOpenEntry,
	onOpen,
	notice,
}: DevicePickerProps) => {
	const [confirming, setConfirming] = useState<PickerEntry | null>(null);
	// The rows' order when the pointer came over the list, kept while it's
	// there so a device that appears can't move another under it.
	const [held, setHeld] = useState<string[] | null>(null);
	// Closed with the pointer still over it, as after a click on a row,
	// it heard no pointerleave, so it lets go of the order when it closes
	// or opens.
	const openChanged = useChanged(open);
	if (openChanged && held) setHeld(null);
	const onOpenRef = useLatestRef(onOpen);
	useEffect(() => {
		if (open) onOpenRef.current?.();
	}, [open, onOpenRef]);
	if (!open) return null;

	const choose = (entry: PickerEntry) => {
		// A row that can't be chosen stays reachable, so its reason is read out.
		if (isDisabled(entry)) return;
		if (entry.opens) {
			onOpenEntry?.(entry.id);
			return;
		}
		if (keepWarning(entry) !== null) {
			setConfirming(entry);
			return;
		}
		onSelect(entry.id);
	};

	const warning = confirming && keepWarning(confirming);
	const grouped = groupEntries(entries);
	const groups = held ? keepOrder(grouped, held) : grouped;
	if (confirming)
		return (
			<DialogCard
				onClose={() => setConfirming(null)}
				icon={
					<span className="flex size-[3.25rem] shrink-0 items-center justify-center rounded-2xl bg-primary/20 text-primary">
						<EntryIcon entry={confirming} className="size-1/2" />
					</span>
				}
				title={
					<>
						Play on <bdi>{confirming.name}</bdi>?
					</>
				}
				text={warning}
				buttons={
					<>
						<DialogButton onClick={() => setConfirming(null)}>Cancel</DialogButton>
						<DialogButton
							kind="main"
							onClick={() => {
								setConfirming(null);
								onSelect(confirming.id);
							}}
						>
							Play there
						</DialogButton>
					</>
				}
			/>
		);
	return (
		<DialogCard
			onClose={onClose}
			title="Play on"
			buttons={<DialogButton onClick={onClose}>Cancel</DialogButton>}
		>
			<div
				className="space-y-4"
				onPointerEnter={() => setHeld(grouped.flatMap((g) => g.entries.map((e) => e.id)))}
				onPointerLeave={() => setHeld(null)}
			>
				{notice && (
					<p role="status" className={cn("text-sm", DIALOG_MUTED)}>
						{notice}
					</p>
				)}
				{groups.map((group) => (
					<section key={group.kind} aria-label={group.heading ?? "This device"}>
						{group.heading && (
							<h3 className={cn("mb-1.5 text-xs font-medium", DIALOG_MUTED)}>
								{group.heading}
							</h3>
						)}
						<ul className="space-y-1.5">
							{group.entries.map((entry) => {
								const active = entry.id === activeId;
								const disabled = isDisabled(entry);
								const line = statusText(entry);
								return (
									<li key={entry.id}>
										<button
											type="button"
											aria-disabled={disabled ? "true" : undefined}
											aria-current={active ? "true" : undefined}
											onClick={() => choose(entry)}
											className={cn(
												"flex w-full items-center gap-3 rounded-2xl bg-white/4 p-2.5 text-left transition-colors",
												"focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
												active ? "bg-primary/15" : "hover:bg-white/8",
												disabled &&
													"cursor-default opacity-50 hover:bg-white/4"
											)}
										>
											<span
												className={cn(
													"flex size-11 shrink-0 items-center justify-center rounded-xl",
													active
														? "bg-primary/20 text-primary"
														: "bg-accent text-foreground/80"
												)}
											>
												<EntryIcon
													entry={entry}
													className="size-[1.375rem]"
												/>
											</span>
											<span className="flex-1 min-w-0">
												<span
													className="block truncate text-[0.9375rem] font-medium sm:text-sm"
													title={entry.name}
												>
													{entry.name}
												</span>
												{line && (
													<span
														className={cn(
															"block truncate text-xs",
															DIALOG_MUTED
														)}
													>
														{line}
													</span>
												)}
											</span>
											{entry.status === "checking" && (
												<Loader2
													className="mr-1 size-5 animate-spin text-foreground/60"
													aria-hidden
												/>
											)}
											{active && (
												<Check
													className="mr-1 size-5 text-primary"
													aria-label="Playing here"
												/>
											)}
										</button>
									</li>
								);
							})}
						</ul>
					</section>
				))}
			</div>
		</DialogCard>
	);
};
