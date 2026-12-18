// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Dialog } from "@/components/ui/dialog";
import { useChannels } from "@/hooks/useChannels";
import { useTauriEvent } from "@/hooks/useRemoteTarget";
import type { Link } from "@/lib/remote-control";
import { formatCode, secondsLeft } from "@/lib/remote-devices";
import {
	isLocalFile,
	keyName,
	keysFor,
	nextSendState,
	resultLines,
	SEND_LABEL,
	stayOpenNote,
	type SendState,
} from "@/lib/remote-transfer";
import {
	remoteCancelTransfer,
	remoteKeyServices,
	remoteSendProviders,
	type KeyService,
	type RemoteTransferNotice,
} from "@/lib/tauri";
import { cn } from "@/lib/utils";

/** A named group of things to pick, with a line under its name. */
const PickGroup = ({
	label,
	note,
	children,
}: {
	label: string;
	note?: ReactNode;
	children: ReactNode;
}) => (
	<fieldset>
		<legend className="text-sm font-medium mb-1">{label}</legend>
		{note && <p className="text-xs text-muted-foreground mb-1">{note}</p>}
		<ul className="space-y-1">{children}</ul>
	</fieldset>
);

/** One thing to pick. */
const PickRow = ({
	name,
	note,
	disabled,
	checked,
	onToggle,
}: {
	name: string;
	note?: ReactNode;
	disabled: boolean;
	checked: boolean;
	onToggle: () => void;
}) => (
	<li>
		<label
			className={cn("flex items-center gap-2 text-sm", disabled && "text-muted-foreground")}
		>
			<input type="checkbox" disabled={disabled} checked={checked} onChange={onToggle} />
			<bdi className="truncate">{name}</bdi>
			{note && <span className="text-xs shrink-0">{note}</span>}
		</label>
	</li>
);

const BUTTON = cn(
	"px-3 py-1.5 text-sm rounded-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
);

/** `list` without `item`, or with it when it wasn't in there. */
const toggled = <T,>(list: T[], item: T): T[] =>
	list.includes(item) ? list.filter((i) => i !== item) : [...list, item];

/** The services with an API key saved here that `link`'s device has a use
 *  for, or null until they're known. */
const useSendableKeys = (link: Link): KeyService[] | null => {
	const [saved, setSaved] = useState<KeyService[] | null>(null);
	useEffect(
		() => {
			let current = true;
			remoteKeyServices()
				.catch(() => [])
				.then((services) => {
					if (current) setSaved(services);
				});
			return () => {
				current = false;
			};
		},
		// Stryker disable next-line ArrayDeclaration: any list that never changes runs the effect once, as this one does.
		[]
	);
	return saved && keysFor(link.deviceType, saved);
};

/**
 * "Send providers and API keys to [device]": the user picks providers, keys
 * or both, the other device asks its own user, and only then do the logins
 * and keys go. The result says what became of each. It never shows a key.
 */
export const SendProvidersDialog = ({ link, onClose }: { link: Link; onClose: () => void }) => {
	const { providers } = useChannels();
	const titleId = useId();
	const keys = useSendableKeys(link);
	// A device whose Cinette came before API keys is never sent one.
	const takesKeys = link.features.includes("apiKeys");
	const [picked, setPicked] = useState<string[]>([]);
	const [pickedKeys, setPickedKeys] = useState<KeyService[]>([]);
	const [state, setState] = useState<SendState>({ step: "choosing" });
	// Set from each notice, before the countdown shows.
	const [now, setNow] = useState(0);
	useTauriEvent<RemoteTransferNotice>("remote://transfer", (notice) => {
		if (notice.link !== link.id) return;
		const at = performance.now();
		// The countdown starts from now, not from when it last ticked.
		setNow(at);
		setState((current) => nextSendState(current, notice, link.name, at));
	});
	const waiting = state.step === "waiting";
	useEffect(() => {
		if (!waiting) return;
		const timer = setInterval(() => setNow(performance.now()), 250);
		return () => clearInterval(timer);
	}, [waiting]);

	const saving = state.step === "saving";
	// On a phone, tablet or TV, leaving the app can stop a transfer.
	const stayOpen = stayOpenNote();
	const close = () => {
		// Closing before the other device has what was picked stops it, and
		// nothing is saved there. Once it's saving them, it's too late.
		if (state.step === "asking" || waiting) void remoteCancelTransfer(link.id).catch(() => {});
		onClose();
	};
	const send = () => {
		setState({ step: "asking" });
		remoteSendProviders(link.id, picked, pickedKeys).catch((e: unknown) =>
			setState({ step: "failed", message: String(e) })
		);
	};
	const nameOf = (name: string) => <bdi className="font-medium">{name}</bdi>;

	return createPortal(
		<Dialog
			onClose={close}
			labelledBy={titleId}
			overlayClassName="z-10000"
			className="bg-card border border-border rounded-lg p-5 w-[380px] max-w-[calc(100vw-2rem)] shadow-xl"
		>
			<h2 id={titleId} className="text-base font-semibold mb-2 break-words">
				{SEND_LABEL} to {nameOf(link.name)}
			</h2>
			{state.step === "choosing" && (
				<>
					<p className="text-xs text-muted-foreground mb-3">
						What you pick is saved on {nameOf(link.name)} as its own, once you allow it
						there. A provider goes with its login.
					</p>
					<div className="mb-4 space-y-3 max-h-64 overflow-y-auto">
						{providers.length === 0 && keys?.length === 0 && (
							<p className="text-sm">There are no providers or API keys to send.</p>
						)}
						{providers.length > 0 && (
							<PickGroup label="Providers">
								{providers.map((p) => {
									const local = isLocalFile(p);
									return (
										<PickRow
											key={p.id}
											name={p.name}
											note={local && "A file on this device"}
											disabled={local}
											checked={picked.includes(p.id)}
											onToggle={() =>
												setPicked((list) => toggled(list, p.id))
											}
										/>
									);
								})}
							</PickGroup>
						)}
						{!!keys?.length && (
							<PickGroup
								label="API keys"
								note={
									!takesKeys && (
										<>
											Update Cinette on {nameOf(link.name)} to send it API
											keys.
										</>
									)
								}
							>
								{keys.map((service) => (
									<PickRow
										key={service}
										name={keyName(service)}
										disabled={!takesKeys}
										checked={pickedKeys.includes(service)}
										onToggle={() =>
											setPickedKeys((list) => toggled(list, service))
										}
									/>
								))}
							</PickGroup>
						)}
					</div>
					<div className="flex justify-end gap-2">
						<button
							type="button"
							className={`${BUTTON} hover:bg-accent`}
							onClick={close}
						>
							Cancel
						</button>
						<button
							type="button"
							disabled={picked.length + pickedKeys.length === 0}
							className={`${BUTTON} bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50`}
							onClick={send}
						>
							Send
						</button>
					</div>
				</>
			)}
			{(state.step === "asking" || waiting || saving) && (
				<>
					<p className="text-sm mb-3" role="status">
						{saving ? (
							<>Saving on {nameOf(link.name)}…</>
						) : (
							<>Waiting for {nameOf(link.name)} to allow it</>
						)}
					</p>
					{saving && (
						<p className="text-xs text-muted-foreground mb-3">
							It's too late to stop it now. Closing this doesn't undo it.
						</p>
					)}
					{!saving && link.code && (
						<>
							<p className="text-xs text-muted-foreground mb-2">
								Check that this code matches the one on that device.
							</p>
							<p className="text-3xl font-mono font-semibold tracking-widest text-center mb-1">
								<span aria-hidden>{formatCode(link.code)}</span>
								<span className="sr-only">
									Code {link.code.split("").join(" ")}
								</span>
							</p>
						</>
					)}
					{waiting && (
						<p className="text-xs text-muted-foreground text-center mb-3">
							Expires in {secondsLeft(state.expiresAt, now)} s
						</p>
					)}
					{!saving && stayOpen && (
						<p className="text-xs text-muted-foreground mb-3">{stayOpen}</p>
					)}
					<div className="flex justify-end">
						<button
							type="button"
							className={`${BUTTON} hover:bg-accent`}
							onClick={close}
						>
							{saving ? "Close" : "Cancel"}
						</button>
					</div>
				</>
			)}
			{state.step === "done" && (
				<>
					<ul className="mb-4 space-y-1 text-sm" aria-label="Results">
						{resultLines(state.results, link.name).map((line, i) => (
							<li key={`${i}-${line.name}`} className="flex justify-between gap-3">
								<bdi className="truncate">{line.name}</bdi>
								<span
									className={cn(
										"shrink-0 text-right",
										line.failed ? "text-destructive" : "text-muted-foreground"
									)}
								>
									{line.text}
								</span>
							</li>
						))}
					</ul>
					<div className="flex justify-end">
						<button
							type="button"
							className={`${BUTTON} hover:bg-accent`}
							onClick={onClose}
						>
							Done
						</button>
					</div>
				</>
			)}
			{state.step === "failed" && (
				<>
					<p className="text-sm mb-4" role="alert">
						{state.message}
					</p>
					<div className="flex justify-end">
						<button
							type="button"
							className={`${BUTTON} hover:bg-accent`}
							onClick={onClose}
						>
							Close
						</button>
					</div>
				</>
			)}
		</Dialog>,
		document.body
	);
};
