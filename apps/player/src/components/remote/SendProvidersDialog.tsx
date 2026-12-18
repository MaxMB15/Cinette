// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useState, type ReactNode } from "react";
import { KeyRound, ListPlus, Lock } from "lucide-react";
import { DeviceLink, PickRow, SmallPrint, WaitingCard } from "@/components/remote/device-parts";
import { DIALOG_MUTED, DialogButton, DialogCard } from "@/components/ui/dialog-card";
import { useChannels } from "@/hooks/useChannels";
import { useTauriEvent } from "@/hooks/useRemoteTarget";
import type { Link } from "@/lib/remote-control";
import { deviceWord, thisDeviceType } from "@/lib/remote-devices";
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
	<fieldset className="space-y-2">
		<legend className="mb-2 text-sm font-semibold">{label}</legend>
		{note && <p className={cn("text-sm", DIALOG_MUTED)}>{note}</p>}
		{children}
	</fieldset>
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
	const keys = useSendableKeys(link);
	// A device whose Cinette came before API keys is never sent one.
	const takesKeys = link.features.includes("apiKeys");
	const [picked, setPicked] = useState<string[]>([]);
	const [pickedKeys, setPickedKeys] = useState<KeyService[]>([]);
	const [state, setState] = useState<SendState>({ step: "choosing" });
	useTauriEvent<RemoteTransferNotice>("remote://transfer", (notice) => {
		if (notice.link !== link.id) return;
		setState((current) => nextSendState(current, notice, link.name, performance.now()));
	});
	// On a phone, tablet or TV, leaving the app can stop a transfer.
	const stayOpen = stayOpenNote();
	const close = () => {
		// Closing before the other device has what was picked stops it, and
		// nothing is saved there. Once it's saving them, it's too late.
		if (state.step === "asking" || state.step === "waiting")
			void remoteCancelTransfer(link.id).catch(() => {});
		onClose();
	};
	const send = () => {
		setState({ step: "asking" });
		remoteSendProviders(link.id, picked, pickedKeys).catch((e: unknown) =>
			setState({ step: "failed", message: String(e) })
		);
	};
	const name = <bdi>{link.name}</bdi>;
	const there = `the ${deviceWord(link.deviceType)}`;

	switch (state.step) {
		case "choosing":
			return (
				<DialogCard
					onClose={close}
					className="sm:w-[30rem]"
					title={
						<>
							{SEND_LABEL} to {name}
						</>
					}
					text={`What you pick is saved there once you allow it on ${there}.`}
					buttons={
						<>
							<DialogButton onClick={close}>Cancel</DialogButton>
							<DialogButton
								kind="main"
								disabled={picked.length + pickedKeys.length === 0}
								onClick={send}
							>
								Send to {there}
							</DialogButton>
						</>
					}
				>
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
										icon={ListPlus}
										label={<bdi>{p.name}</bdi>}
										value={local && "A file on this device"}
										disabled={local}
										checked={picked.includes(p.id)}
										onChange={() => setPicked((list) => toggled(list, p.id))}
									/>
								);
							})}
						</PickGroup>
					)}
					{!!keys?.length && (
						<PickGroup
							label="API keys"
							note={!takesKeys && <>Update Cinette on {name} to send it API keys.</>}
						>
							{keys.map((service) => (
								<PickRow
									key={service}
									icon={KeyRound}
									label={keyName(service)}
									disabled={!takesKeys}
									checked={pickedKeys.includes(service)}
									onChange={() => setPickedKeys((list) => toggled(list, service))}
								/>
							))}
						</PickGroup>
					)}
					{providers.length > 0 && (
						<SmallPrint icon={Lock}>
							A provider goes with its login. Both go over an encrypted connection,
							straight to {there}.
						</SmallPrint>
					)}
				</DialogCard>
			);
		case "asking":
		case "waiting":
			return (
				<WaitingCard
					link={link}
					expiresAt={state.step === "waiting" ? state.expiresAt : undefined}
					onCancel={close}
				>
					{stayOpen && <p className={cn("text-sm", DIALOG_MUTED)}>{stayOpen}</p>}
				</WaitingCard>
			);
		case "saving":
			return (
				<DialogCard
					onClose={close}
					top={<DeviceLink from={thisDeviceType()} to={link.deviceType} />}
					title={<>Saving on {name}</>}
					text={
						<span role="status">
							It's too late to stop it now. Closing this doesn't undo it.
						</span>
					}
					buttons={<DialogButton onClick={close}>Close</DialogButton>}
				/>
			);
		case "done":
			return (
				<DialogCard
					onClose={onClose}
					title={<>Sent to {name}</>}
					buttons={
						<DialogButton kind="main" onClick={onClose}>
							Done
						</DialogButton>
					}
				>
					<ul className="space-y-2 text-sm" aria-label="Results">
						{resultLines(state.results, link.name).map((line, i) => (
							<li
								key={`${i}-${line.name}`}
								className="rounded-xl bg-white/4 px-3.5 py-2.5"
							>
								<bdi className="block truncate font-medium">{line.name}</bdi>{" "}
								<span className={line.failed ? "text-red-300" : DIALOG_MUTED}>
									{line.text}
								</span>
							</li>
						))}
					</ul>
				</DialogCard>
			);
		case "failed":
			return (
				<DialogCard
					onClose={onClose}
					title="Nothing was sent"
					text={<span role="alert">{state.message}</span>}
					buttons={<DialogButton onClick={onClose}>Close</DialogButton>}
				/>
			);
	}
};
