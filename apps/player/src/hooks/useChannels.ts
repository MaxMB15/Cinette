// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import {
	createContext,
	useContext,
	useState,
	useCallback,
	useEffect,
	useMemo,
	useSyncExternalStore,
} from "react";
import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { getPlatform } from "@/lib/platform";
import type { Channel, Provider } from "@/lib/types";
import {
	createRefreshTracker,
	findDueRefreshes,
	refreshKeys,
	type RefreshLookups,
	type RefreshTracker,
} from "@/lib/refresh-schedule";
import { readStorage, writeStorage } from "@/lib/storage";
import { useLatestRef } from "@/hooks/useLatestRef";
import {
	LOCAL,
	channelsQuery,
	historyKey,
	liveChannelsQuery,
	providersQuery,
	toggleFavoriteIn,
} from "@/lib/queries";
import {
	loadM3uPlaylist,
	loadM3uFile as loadM3uFileApi,
	loadXtreamProvider,
	removeProvider as removeProviderApi,
	refreshProvider as refreshProviderApi,
	refreshEpg as refreshEpgApi,
	updateProvider as updateProviderApi,
} from "@/lib/tauri";

// --- Provider settings (stored in localStorage) ---

export interface ProviderSettings {
	autoRefresh: boolean;
	refreshIntervalHours: number;
	epgAutoRefresh: boolean;
	epgRefreshIntervalHours: number;
}

export const loadProviderSettings = (id: string): ProviderSettings => {
	try {
		const raw = localStorage.getItem(`provider-settings-${id}`);
		if (raw) {
			const parsed = JSON.parse(raw);
			// Migrate from old 3-way string format ("disabled"|"startup"|"interval")
			if (typeof parsed.autoRefresh === "string") {
				return {
					autoRefresh: parsed.autoRefresh !== "disabled",
					refreshIntervalHours: parsed.refreshIntervalHours ?? 24,
					epgAutoRefresh: parsed.epgAutoRefresh ?? true,
					epgRefreshIntervalHours: parsed.epgRefreshIntervalHours ?? 24,
				};
			}
			return {
				epgAutoRefresh: true,
				epgRefreshIntervalHours: 24,
				...parsed,
			} as ProviderSettings;
		}
	} catch {}
	return {
		autoRefresh: false,
		refreshIntervalHours: 24,
		epgAutoRefresh: true,
		epgRefreshIntervalHours: 24,
	};
};

export const saveProviderSettings = (id: string, settings: ProviderSettings) => {
	localStorage.setItem(`provider-settings-${id}`, JSON.stringify(settings));
};

// EPG last-refresh timestamp stored separately (providers have no epg_last_updated field)
const epgLastRefreshKey = (id: string) => `epg-last-refresh-${id}`;
// A copy in memory keeps blocked storage from making every poll refresh the guide again.
const epgLastRefreshThisSession = new Map<string, number>();
export const getEpgLastRefresh = (id: string): number => {
	const stored = parseInt(readStorage(epgLastRefreshKey(id)) ?? "0", 10) || 0;
	return Math.max(stored, epgLastRefreshThisSession.get(id) ?? 0);
};

// When each provider's guide runs out, kept the same way. What this session
// recorded, null included, is newer than anything stored.
const epgRunsOutKey = (id: string) => `epg-runs-out-${id}`;
const epgRunsOutThisSession = new Map<string, number | null>();
/** When this provider's saved guide runs out, in epoch milliseconds, or null when nothing says. */
export const getEpgRunsOut = (id: string): number | null => {
	const recorded = epgRunsOutThisSession.get(id);
	if (recorded !== undefined) return recorded;
	const stored = readStorage(epgRunsOutKey(id));
	return stored ? Number(stored) : null;
};

// Counts the guide refreshes that have finished, so the channel list knows to
// load the guide again. Every refresh, from the splash screen, the poll, an add
// or the settings dialog, goes through refreshProviderGuide, which records it
// with setEpgLastRefresh.
let guideVersion = 0;
const guideListeners = new Set<() => void>();
/** Calls the listener after each guide refresh finishes, and returns a function that stops it. */
export const subscribeToGuide = (listener: () => void) => {
	guideListeners.add(listener);
	return () => {
		guideListeners.delete(listener);
	};
};
const getGuideVersion = () => guideVersion;

/**
 * Records that this provider's guide just refreshed and when it runs out, in
 * epoch milliseconds or null when nothing says, and tells the channel list
 * it changed.
 */
export const setEpgLastRefresh = (id: string, runsOut: number | null) => {
	const now = Date.now();
	epgLastRefreshThisSession.set(id, now);
	writeStorage(epgLastRefreshKey(id), String(now));
	epgRunsOutThisSession.set(id, runsOut);
	writeStorage(epgRunsOutKey(id), String(runsOut ?? ""));
	guideVersion += 1;
	for (const listener of guideListeners) listener();
};

/**
 * Forgets when every guide was refreshed, once their programs are gone. The
 * poll then fetches the ones that refresh by themselves within a minute.
 */
export const forgetGuideRefreshes = () => {
	const stored = Object.keys(localStorage).filter(
		(key) => key.startsWith(epgLastRefreshKey("")) || key.startsWith(epgRunsOutKey(""))
	);
	for (const key of stored) localStorage.removeItem(key);
	epgLastRefreshThisSession.clear();
	epgRunsOutThisSession.clear();
};

/**
 * Downloads a provider's guide, records the refresh and when the guide runs
 * out, and resolves to how many programs it saved.
 */
export const refreshProviderGuide = async (id: string): Promise<number> => {
	const { saved, runsOut } = await refreshEpgApi(id);
	setEpgLastRefresh(id, runsOut === null ? null : runsOut * 1000);
	return saved;
};

/** Where the poll and the splash screen read each provider's settings and guide refreshes. */
export const refreshLookups: RefreshLookups = {
	settingsFor: loadProviderSettings,
	epgLastRefreshFor: getEpgLastRefresh,
	epgRunsOutFor: getEpgRunsOut,
};

// Refreshes a provider's guide through the tracker, so the poll and an add
// never fetch the same guide at once.
const refreshGuide = (tracker: RefreshTracker, id: string) =>
	tracker.run(refreshKeys.epg(id), () => refreshProviderGuide(id));

// --- Context ---

interface ChannelsContextValue {
	channels: Channel[];
	/** Only the live channels are in `channels` yet, which a TV shows first. */
	loadingRest: boolean;
	providers: Provider[];
	initialized: boolean;
	loading: boolean;
	error: string | null;
	/** A list failed to load, which an empty list doesn't tell from having nothing in it. */
	loadFailed: boolean;
	loadM3u: (name: string, url: string) => Promise<void>;
	loadM3uFile: (name: string, path: string) => Promise<void>;
	loadXtream: (name: string, url: string, username: string, password: string) => Promise<void>;
	/** Loads the provider list again, and returns it, or null when it fails. */
	refreshProviders: () => Promise<Provider[] | null>;
	refreshChannels: () => Promise<void>;
	refreshProvider: (id: string) => Promise<void>;
	updateProvider: (
		id: string,
		name: string,
		url: string,
		username?: string,
		password?: string
	) => Promise<void>;
	removeProvider: (id: string) => Promise<void>;
	toggleFavorite: (channelId: string) => Promise<void>;
	/** Runs the automatic refreshes, shared by the splash screen and the poll. */
	autoRefresh: RefreshTracker;
	/**
	 * Goes up each time a provider's guide finishes refreshing, so the guide on
	 * screen can load again.
	 */
	guideVersion: number;
}

export const ChannelsContext = createContext<ChannelsContextValue | null>(null);

// The lists before their first load, kept the same between renders.
const NO_CHANNELS: Channel[] = [];
const NO_PROVIDERS: Provider[] = [];

export const useChannelsProvider = (): ChannelsContextValue => {
	const queryClient = useQueryClient();
	// A big library takes a TV stick many seconds, so it shows its live
	// channels first. Anywhere else it's there too fast for that.
	const liveFirst = getPlatform() === "tv";
	const live = useQuery({ ...liveChannelsQuery(), enabled: liveFirst });
	const channelsResult = useQuery({
		...channelsQuery(),
		enabled: !liveFirst || live.isFetched,
	});
	const providersResult = useQuery(providersQuery());
	const channels = channelsResult.data ?? live.data ?? NO_CHANNELS;
	const loadingRest = channelsResult.data === undefined && live.data !== undefined;
	const providers = providersResult.data ?? NO_PROVIDERS;
	// Both lists must load, or fail to, before the splash screen can go, so it
	// doesn't dismiss before the UI has data to display. isFetched stays true
	// once a load has answered. isPending comes back while a list that failed
	// its first load loads again, which would run the splash screen's steps
	// again.
	const initialized =
		(channelsResult.isFetched || live.data !== undefined) && providersResult.isFetched;
	const [loading, setLoading] = useState(false);
	// An action's error. A list that failed to load shows its own error below.
	const [actionError, setActionError] = useState<string | null>(null);
	const loadError = providersResult.error ?? channelsResult.error;
	const error = actionError ?? (loadError ? String(loadError) : null);
	const guideVersion = useSyncExternalStore(subscribeToGuide, getGuideVersion);

	/**
	 * Loads a list again with a new backend call. refetchQueries cancels a
	 * call already on its way, which could answer from before a change.
	 * Returns the list, or null when the call fails. A failure leaves the last
	 * list in place and shows as the list's error.
	 */
	const reload = useCallback(
		async <T>(queryKey: QueryKey): Promise<T | null> => {
			await queryClient.refetchQueries({ queryKey });
			const state = queryClient.getQueryState<T>(queryKey);
			return state?.status === "success" ? (state.data ?? null) : null;
		},
		// Stryker disable next-line ArrayDeclaration: the query client stays the same object while the provider is mounted, so an empty list gives the same callback.
		[queryClient]
	);

	const refreshChannels = useCallback(
		async (): Promise<void> => {
			await reload<Channel[]>(channelsQuery().queryKey);
			// A playlist refresh moves the watch history to the channels' new
			// ids, so the history lists load again too.
			void queryClient.invalidateQueries({ queryKey: historyKey() });
		},
		// Stryker disable next-line ArrayDeclaration: reload and the query client stay the same objects while the provider is mounted, so an empty list gives the same callback.
		[reload, queryClient]
	);

	const refreshProviders = useCallback(
		(): Promise<Provider[] | null> => reload<Provider[]>(providersQuery().queryKey),
		// Stryker disable next-line ArrayDeclaration: reload stays the same function while the provider is mounted, so an empty list gives the same callback.
		[reload]
	);

	const refreshProvider = useCallback(
		async (id: string) => {
			try {
				await refreshProviderApi(id);
				await refreshProviders();
				await refreshChannels();
			} catch (e) {
				setActionError(String(e));
				throw e;
			}
		},
		[refreshProviders, refreshChannels]
	);

	const updateProvider = useCallback(
		async (id: string, name: string, url: string, username?: string, password?: string) => {
			try {
				await updateProviderApi(id, name, url, username, password);
				await refreshProviders();
			} catch (e) {
				setActionError(String(e));
				throw e;
			}
		},
		[refreshProviders]
	);

	// Keep providers ref current so the poll and an add can read it without re-registering
	const providersRef = useLatestRef(providers);
	const refreshProviderRef = useLatestRef(refreshProvider);

	// The splash screen runs its startup refreshes through this tracker too, so
	// the poll skips one the splash started that is still running.
	const [autoRefresh] = useState(() => createRefreshTracker());

	// Adding a provider of any kind runs the same steps around a different backend call.
	const addProvider = useCallback(
		(add: () => Promise<unknown>): Promise<void> => {
			setLoading(true);
			setActionError(null);
			const known = new Set(providersRef.current.map((p) => p.id));
			const steps = async () => {
				await add();
				const list = await refreshProviders();
				await refreshChannels();
				// Fetch the new provider's guide now rather than at the next poll.
				// Adding doesn't wait for it, since a guide can take a while.
				if (list) {
					const added = list.filter((p) => !known.has(p.id));
					for (const id of findDueRefreshes(added, refreshLookups).epgIds) {
						refreshGuide(autoRefresh, id);
					}
				}
			};
			// Promise callbacks in place of try and finally, which the React
			// Compiler can't compile yet.
			return steps()
				.catch((e) => {
					setActionError(String(e));
					throw e;
				})
				.finally(() => setLoading(false));
		},
		// Stryker disable next-line ArrayDeclaration: every one of these stays the same object while the context provider is mounted, so an empty list gives the same callback.
		[providersRef, refreshProviders, refreshChannels, autoRefresh]
	);

	const loadM3u = useCallback(
		(name: string, url: string) => addProvider(() => loadM3uPlaylist(name, url)),
		[addProvider]
	);

	const loadM3uFile = useCallback(
		(name: string, path: string) => addProvider(() => loadM3uFileApi(name, path)),
		[addProvider]
	);

	const loadXtream = useCallback(
		(name: string, url: string, username: string, password: string) =>
			addProvider(() => loadXtreamProvider(name, url, username, password)),
		[addProvider]
	);

	const removeProvider = useCallback(
		async (id: string) => {
			try {
				await removeProviderApi(id);
				await refreshProviders();
				await refreshChannels();
			} catch (e) {
				setActionError(String(e));
			}
		},
		[refreshProviders, refreshChannels]
	);

	const toggleFavorite = useCallback(
		async (channelId: string) => {
			try {
				await toggleFavoriteIn(queryClient, LOCAL, channelId);
			} catch (e) {
				setActionError(String(e));
			}
		},
		// Stryker disable next-line ArrayDeclaration: the query client stays the same object while the provider is mounted, so an empty list gives the same callback.
		[queryClient]
	);

	// Poll every 60s to check if any provider/EPG is due for refresh.
	// Using a ref-based approach avoids resetting timers on every providers update.
	// The tracker skips refreshes still running and backs off after failures.
	useEffect(() => {
		const tick = () => {
			const { playlistIds, epgIds } = findDueRefreshes(providersRef.current, refreshLookups);
			for (const id of playlistIds) {
				autoRefresh.run(refreshKeys.playlist(id), () => refreshProviderRef.current(id));
			}
			for (const id of epgIds) refreshGuide(autoRefresh, id);
		};

		tick(); // fire immediately on mount
		const id = setInterval(tick, 60_000);
		return () => clearInterval(id);
	}, [autoRefresh, providersRef, refreshProviderRef]);

	return {
		channels,
		loadingRest,
		providers,
		initialized,
		loading,
		error,
		loadFailed: loadError !== null,
		loadM3u,
		loadM3uFile,
		loadXtream,
		refreshProviders,
		refreshChannels,
		refreshProvider,
		updateProvider,
		removeProvider,
		toggleFavorite,
		autoRefresh,
		guideVersion,
	};
};

export const useChannels = (): ChannelsContextValue => {
	const ctx = useContext(ChannelsContext);
	if (!ctx) throw new Error("useChannels must be used within a ChannelsProvider");
	return ctx;
};

/** The ids of the user's providers, which tell which provider a channel is from. */
export const useProviderIds = (): string[] => {
	const { providers } = useChannels();
	return useMemo(() => providers.map((p) => p.id), [providers]);
};
