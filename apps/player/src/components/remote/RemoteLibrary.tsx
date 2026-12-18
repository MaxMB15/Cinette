// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ChannelList } from "@/components/channels/ChannelList";
import { ResumePrompt } from "@/components/player/ResumePrompt";
import { RemoteLoading } from "@/components/remote/RemoteLoading";
import { commandError, remoteControlMessage } from "@/lib/cinette-destination";
import { ChannelsContext, useChannels } from "@/hooks/useChannels";
import { NoDownloadsProvider } from "@/hooks/useDownloads";
import { LibraryProvider, type PlayState } from "@/hooks/useLibrary";
import { deriveCategories } from "@/lib/channels";
import { remotePlaybackItem, remoteSource, type Source } from "@/lib/library";
import { placeToResume, resumePlace } from "@/lib/playback";
import { REMOTE_KEEP_MS, channelsQuery, providersQuery, toggleFavoriteIn } from "@/lib/queries";
import type { Link } from "@/lib/remote-control";
import type { Channel, PlaybackPosition, Provider } from "@/lib/types";

// The lists before their first load, kept the same between renders.
// Stryker disable next-line ArrayDeclaration: the loading screen shows until the channels are there, so nothing reads these.
const NO_CHANNELS: Channel[] = [];
const NO_PROVIDERS: Provider[] = [];

/**
 * The last link to each device, by its id. A new link to the same device
 * shows what that one loaded at once, while its own copy loads.
 */
const lastLinks = new Map<string, number>();

/**
 * How long a list stays as it is. One an earlier link loaded, which has no
 * load time, loads again; one this link loaded stays.
 */
const loadIfEarlier = (query: { state: { dataUpdatedAt: number } }) =>
	query.state.dataUpdatedAt === 0 ? 0 : Infinity;

/**
 * This device's channel screens, showing the library of the device `link`
 * controls. Picking an item there plays it on that device, after asking
 * where from when that device stopped partway through it. A change to a
 * favorite, a pinned group or the history changes it there. Until the
 * library loads, it shows how far it got and `onLeave` disconnects.
 */
export const RemoteLibrary = ({ link, onLeave }: { link: Link; onLeave: () => void }) => {
	const source = remoteSource(link.id);
	const own = useChannels();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const earlier = lastLinks.get(link.deviceId);
	/** What the earlier link to this device loaded for `query`, if anything. */
	const earlierData = <T,>(query: (source: Source) => { queryKey: readonly unknown[] }) =>
		// Stryker disable next-line ConditionalExpression: remoteSource(undefined) is "remote:undefined", which names no list, so getQueryData gives undefined either way.
		earlier === undefined
			? undefined
			: queryClient.getQueryData<T>(query(remoteSource(earlier)).queryKey);
	const reuse = { gcTime: REMOTE_KEEP_MS, staleTime: loadIfEarlier, initialDataUpdatedAt: 0 };
	const channels = useQuery({
		...channelsQuery(source),
		...reuse,
		initialData: () => earlierData<Channel[]>(channelsQuery),
	});
	const providers = useQuery({
		...providersQuery(source),
		...reuse,
		initialData: () => earlierData<Provider[]>(providersQuery),
	});
	useEffect(
		() => {
			lastLinks.set(link.deviceId, link.id);
		},
		// Stryker disable next-line ArrayDeclaration: the page keys this by the link, so neither changes while it shows.
		[link.deviceId, link.id]
	);
	const list = channels.data ?? NO_CHANNELS;
	const categories = useMemo(() => deriveCategories(list), [list]);
	const [message, setMessage] = useState<string | null>(null);
	// The latest item picked; one a newer pick replaced, or that answers
	// after the screens closed, opens nothing.
	const pickRef = useRef<object | null>(null);
	useEffect(
		() => () => {
			pickRef.current = null;
		},
		// Stryker disable next-line ArrayDeclaration: A list that never changes runs the cleanup only on unmount, whatever it holds.
		[]
	);

	/** The pick waiting for where to start, and the place that device saved. */
	const [resume, setResume] = useState<{ state: PlayState; saved: PlaybackPosition } | null>(
		null
	);
	const play = async (state: PlayState) => {
		setMessage(null);
		setResume(null);
		const pick = {};
		pickRef.current = pick;
		const saved = await placeToResume(state.channel, source);
		if (pickRef.current !== pick) return;
		if (saved) setResume({ state, saved });
		else start(state);
	};

	/** Plays the latest pick there, from `startAt` or the beginning. */
	const start = (state: PlayState, startAt?: number) => {
		setResume(null);
		const pick = pickRef.current;
		link.destination
			.load(remotePlaybackItem(state.channel, state.channelName), { startAt })
			.then(
				() => {
					if (pickRef.current === pick) void navigate("/player");
				},
				(e: unknown) => {
					if (pickRef.current === pick)
						setMessage(
							`Couldn't play ${state.channelName}. ${remoteControlMessage(link.name, e)}`
						);
				}
			);
	};

	const toggleFavorite = async (id: string) => {
		try {
			await toggleFavoriteIn(queryClient, source, id);
		} catch {
			setMessage(`Couldn't change the favorites on ${link.name}.`);
		}
	};

	/** Why the channels didn't load, as the other device's commands say it. */
	const why = () => remoteControlMessage(link.name, commandError(channels.error));

	if (channels.data === undefined && !channels.isError) {
		return <RemoteLoading link={link} onLeave={onLeave} />;
	}

	if (channels.data === undefined) {
		return (
			<div className="flex flex-col items-center justify-center h-full gap-3 p-8 text-center">
				<p className="text-sm text-muted-foreground">
					Couldn&apos;t load the channels. {why()}
				</p>
				<Button size="sm" onClick={() => void channels.refetch()}>
					Try again
				</Button>
			</div>
		);
	}

	if (list.length === 0) {
		return (
			<div className="flex flex-col items-center justify-center h-full gap-3 p-8 text-center">
				<p className="text-base font-semibold">No channels on {link.name}</p>
				<p className="text-sm text-muted-foreground">
					Add a playlist there to watch it from here.
				</p>
			</div>
		);
	}

	return (
		<LibraryProvider value={{ source, play: (state) => void play(state) }}>
			<ChannelsContext.Provider
				value={{
					...own,
					channels: list,
					categories,
					providers: providers.data ?? NO_PROVIDERS,
					loading: false,
					toggleFavorite,
					// This device's guide refreshes say nothing about that one's.
					guideVersion: 0,
				}}
			>
				<NoDownloadsProvider>
					<div className="h-full flex flex-col">
						{channels.isRefetchError && (
							<div
								role="alert"
								className="flex items-center gap-2 px-4 py-2 text-sm text-red-500"
							>
								<span>Couldn&apos;t update the channels. {why()}</span>
								<Button
									size="sm"
									variant="outline"
									onClick={() => void channels.refetch()}
								>
									Try again
								</Button>
							</div>
						)}
						{message && (
							<p role="alert" className="px-4 py-2 text-sm text-red-500">
								{message}
							</p>
						)}
						<div className="relative flex-1 min-h-0">
							<ChannelList />
						</div>
						{/* Over the details the pick came from, which are still open. */}
						{resume && (
							<ResumePrompt
								title={resume.state.channelName}
								poster={resume.state.channel.logoUrl}
								{...resumePlace(resume.saved)}
								onResume={() => start(resume.state, resume.saved.positionSeconds)}
								onStartOver={() => start(resume.state)}
								onCancel={() => setResume(null)}
							/>
						)}
					</div>
				</NoDownloadsProvider>
			</ChannelsContext.Provider>
		</LibraryProvider>
	);
};
