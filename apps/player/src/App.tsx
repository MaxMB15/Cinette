// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { StartDownloadProvider } from "./components/downloads/StartDownload";
import { useEffect, useState } from "react";
import { Navigate, Routes, Route, useLocation } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { AppLayout } from "./components/AppLayout";
import { PlayerView } from "./components/player/VideoPlayer";
import { ChannelsPage } from "./components/remote/ChannelsPage";
import { PlaylistManager } from "./components/playlist/PlaylistManager";
import { Settings } from "./components/settings/Settings";
import { TvSettings } from "./components/tv/TvSettings";
import { TvUpdateNotice } from "./components/tv/TvUpdateNotice";
import { UpdateBanner } from "./components/UpdateBanner";
import { SplashScreen } from "./components/SplashScreen";
import { DonationPopup } from "./components/DonationPopup";
import { TallyQuestion } from "./components/TallyQuestion";
import { ConsentDialog } from "./components/remote/ConsentDialog";
import { PlayingOnTarget } from "./components/remote/PlayingOnTarget";
import { ConnectStatusDialog } from "./components/remote/RemoteControls";
import { HandOff } from "./components/remote/HandOff";
import { ChannelsContext, useChannels, useChannelsProvider } from "./hooks/useChannels";
import { useUpdateChecker } from "./hooks/useUpdateChecker";
import { useSplashScreen } from "./hooks/useSplashScreen";
import { useDonationPrompt } from "./hooks/useDonationPrompt";
import { useCountDays, useTally } from "./hooks/useTally";
import { useLearnGroupOrder } from "./hooks/useLearnGroupOrder";
import { useLockScreenSkip } from "./hooks/useLockScreenSkip";
import { useReturnFromPip } from "./hooks/usePip";
import { useRemoteLibraryChanges } from "./hooks/useRemoteLibraryChanges";
import { useRemoteTarget } from "./hooks/useRemoteTarget";
import { FullscreenProvider } from "./lib/fullscreen-context";
import { DownloadsProvider } from "@/hooks/useDownloads";
import { controlsOthers, isMobilePlatform } from "@/lib/platform";
import { createQueryClient } from "@/lib/query-client";

export default function App() {
	// One cache per mount of the app, so each test that renders it starts empty.
	const [queryClient] = useState(createQueryClient);
	return (
		<QueryClientProvider client={queryClient}>
			<AppProviders />
		</QueryClientProvider>
	);
}

// Inner component so useChannelsProvider can reach the query cache.
const AppProviders = () => {
	const channelsValue = useChannelsProvider();
	const updateState = useUpdateChecker();

	return (
		<ChannelsContext.Provider value={channelsValue}>
			<FullscreenProvider>
				<DownloadsProvider>
					<StartDownloadProvider>
						<AppRoutes updateState={updateState} />
					</StartDownloadProvider>
				</DownloadsProvider>
			</FullscreenProvider>
		</ChannelsContext.Provider>
	);
};

// Inner component so useSplashScreen can access ChannelsContext via useChannels.
interface AppRoutesProps {
	updateState: ReturnType<typeof useUpdateChecker>;
}

const AppRoutes = ({ updateState }: AppRoutesProps) => {
	const { providers, refreshProviders, refreshChannels } = useChannels();
	const splash = useSplashScreen({
		updateState,
		// After splash finishes any playlist/EPG refreshes, sync ChannelsContext so
		// polling in useChannels reads fresh lastUpdated timestamps (avoids re-triggering
		// the same refresh 60s later due to stale state).
		onComplete: (didRefreshProviders) => {
			if (didRefreshProviders) {
				refreshProviders().catch(() => {});
				refreshChannels().catch(() => {});
			}
		},
	});

	// The start screen covers every page, so it goes when the player opens
	// under it, as when another device plays something here. Its checks go on.
	const { pathname } = useLocation();
	const onPlayer = pathname === "/player";
	const { dismiss: leaveStart } = splash;
	useEffect(() => {
		if (onPlayer) leaveStart();
	}, [onPlayer, leaveStart]);

	useLockScreenSkip();
	useReturnFromPip();
	// Other Cinette devices' commands for this one.
	useRemoteTarget();
	// Changes to the library of the device this one controls.
	useRemoteLibraryChanges();

	useCountDays();
	useLearnGroupOrder();
	// Questions wait for a first playlist, and stay off the player's controls
	// and out of an update's way.
	const mayAsk = splash.dismissed && !onPlayer && providers.length > 0 && !updateState.update;
	const tally = useTally();
	const asksToCount = mayAsk && tally.allowed === null;
	// No donation prompt on mobile, where App Store rules don't allow one, nor
	// in the session that asked the other question.
	const donation = useDonationPrompt({
		enabled: mayAsk && !isMobilePlatform() && tally.allowed != null && !tally.answeredNow,
	});

	return (
		<>
			{!splash.dismissed && <SplashScreen splash={splash} updateState={updateState} />}

			<Routes>
				<Route element={<AppLayout />}>
					<Route path="/" element={<ChannelsPage />} />
					<Route path="/player" element={<PlayerView />} />
					<Route
						path="/playlists"
						element={
							controlsOthers() ? (
								<PlaylistManager />
							) : (
								<Navigate to="/settings" replace />
							)
						}
					/>
					<Route
						path="/settings"
						element={
							controlsOthers() ? (
								<Settings updateState={updateState} />
							) : (
								<TvSettings updateState={updateState} />
							)
						}
					/>
				</Route>
			</Routes>

			{controlsOthers() ? (
				<UpdateBanner state={updateState} hidden={!splash.dismissed} />
			) : (
				// It takes the focus, so it waits until the player has closed.
				// Settings has a row for the update.
				<TvUpdateNotice
					state={updateState}
					hidden={!splash.dismissed || pathname !== "/"}
				/>
			)}
			<ConsentDialog />
			<PlayingOnTarget />
			{controlsOthers() && (
				<>
					<ConnectStatusDialog />
					<HandOff />
				</>
			)}
			{asksToCount && <TallyQuestion onAnswer={(allowed) => void tally.answer(allowed)} />}
			{donation.shouldShow && <DonationPopup onDismiss={donation.dismiss} />}
		</>
	);
};
