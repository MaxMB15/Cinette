// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useId, useState } from "react";
import { Check, Circle, LoaderCircle } from "lucide-react";
import { DeviceLink } from "@/components/remote/device-parts";
import { DIALOG_MUTED, DialogButton } from "@/components/ui/dialog-card";
import { useTauriEvent } from "@/hooks/useRemoteTarget";
import { downloadPercent } from "@/lib/download-progress";
import type { Link } from "@/lib/remote-control";
import { thisDeviceType } from "@/lib/remote-devices";
import {
	LOAD_STEPS,
	loadStep,
	loadedText,
	stepState,
	type LibraryProgress,
} from "@/lib/remote-loading";
import { cn } from "@/lib/utils";

const ICONS = { done: Check, active: LoaderCircle, waiting: Circle };

/**
 * What shows while the other device's library loads, which takes a few
 * seconds for a big one: that device, the steps with the one the load is at,
 * how much of the library came, and a way to disconnect.
 */
export const RemoteLoading = ({ link, onLeave }: { link: Link; onLeave: () => void }) => {
	const titleId = useId();
	const [progress, setProgress] = useState<LibraryProgress | null>(null);
	useTauriEvent<LibraryProgress & { link: number }>(
		"remote://library-progress",
		({ link: id, received, total }) => {
			if (id === link.id) setProgress({ received, total });
		}
	);
	const connected = link.phase.phase === "connected";
	const at = loadStep(connected, progress);
	const labels = {
		link: connected ? "Connected" : "Reconnecting",
		get: "Getting its library",
		open: "Opening it",
	};
	const percent =
		progress &&
		downloadPercent({ downloadedBytes: progress.received, totalBytes: progress.total });
	return (
		<div className="flex h-full items-center justify-center p-6">
			<section
				aria-labelledby={titleId}
				aria-busy
				className="flex w-full max-w-md flex-col gap-6 rounded-[1.25rem] border border-border bg-card p-6"
			>
				<DeviceLink from={thisDeviceType()} to={link.deviceType} />
				<div className="space-y-1.5">
					<h2
						id={titleId}
						className="text-xl font-semibold tracking-tight text-balance wrap-break-word"
					>
						Opening <bdi>{link.name}</bdi>
					</h2>
					<p className={cn("text-sm", DIALOG_MUTED)}>
						You'll see its channels here, and what you pick plays there.
					</p>
				</div>
				<ol className="flex flex-col gap-3">
					{LOAD_STEPS.map((step) => {
						const state = stepState(step, at);
						const Icon = ICONS[state];
						return (
							<li
								key={step}
								aria-current={state === "active" ? "step" : undefined}
								className={cn(
									"flex gap-3 text-sm",
									state === "waiting" && "text-foreground/50"
								)}
							>
								<Icon
									aria-hidden
									className={cn(
										"mt-0.5 h-4 w-4 shrink-0",
										state !== "waiting" && "text-primary",
										state === "active" &&
											"animate-spin motion-reduce:animate-none"
									)}
								/>
								<div className="min-w-0 flex-1">
									<p>
										{labels[step]}
										{state === "done" && (
											<span className="sr-only">, done</span>
										)}
									</p>
									{step === "get" && state === "active" && (
										<>
											<div
												role="progressbar"
												aria-label={`Library from ${link.name}`}
												aria-valuemin={0}
												aria-valuemax={100}
												aria-valuenow={percent ?? undefined}
												className="mt-2 h-[5px] overflow-hidden rounded-full bg-accent"
											>
												<div
													className={cn(
														"h-full rounded-full bg-primary transition-[width]",
														percent === null &&
															"animate-pulse opacity-60 motion-reduce:animate-none"
													)}
													style={{ width: `${percent ?? 100}%` }}
												/>
											</div>
											{progress?.total != null && (
												<p
													className={cn(
														"mt-1.5 text-xs tabular-nums",
														DIALOG_MUTED
													)}
												>
													{loadedText(progress.received, progress.total)}
												</p>
											)}
										</>
									)}
								</div>
							</li>
						);
					})}
				</ol>
				<DialogButton className="sm:self-end" onClick={onLeave}>
					Disconnect
				</DialogButton>
			</section>
		</div>
	);
};
