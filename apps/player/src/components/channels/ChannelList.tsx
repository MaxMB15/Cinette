// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState, useMemo, useCallback, useEffect } from "react";
import { useNavigate } from "react-router";
import {
	LoaderCircle,
	TvMinimal,
	MonitorPlay,
	Heart,
	Clapperboard,
	RotateCcwClock,
	Download,
	Eye,
	EyeOff,
	SlidersHorizontal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SearchBar } from "./SearchBar";
import { CategoryFilter } from "./CategoryFilter";
import { ChannelCard, COMPACT_ROW_HEIGHT, ROW_CARD_LEFT_WIDTH } from "./ChannelCard";
import { ChannelLogo } from "./ChannelLogo";
import { useGroupHierarchy } from "@/hooks/useGroupHierarchy";
import { KIND_NOUNS } from "@/hooks/useGroupPicker";
import { useHiddenGroups, useHiddenLife, useHideGroups } from "@/hooks/useHideGroups";
import { useSortedGroups } from "@/hooks/useSortedGroups";
import { groupsNamed, searchByName } from "@/lib/search";
import { useCatalog } from "@/hooks/useCatalog";
import { groupTitles } from "@/lib/group-hierarchy";
import { useHistoryStaleOnLeave } from "@/hooks/useWatchHistory";
import { useCardMarks, useSetWatched, useWatchMarks } from "@/hooks/useWatchMarks";
import { readHideWatched, writeHideWatched } from "@/lib/player-prefs";
import { RecentlyPlayedRow } from "./RecentlyPlayedRow";
import { PinnedGroupsRow } from "./PinnedGroupsRow";
import { CategoryBrowser } from "./CategoryBrowser";
import { GroupList } from "./GroupList";
import { GroupMenu } from "./GroupMenu";
import { GroupPicker } from "./GroupPicker";
import { GroupsHiddenNotice } from "./GroupsHiddenNotice";
import { Breadcrumb } from "./Breadcrumb";
import { CategoryManager } from "./CategoryManager";
import { VirtualList } from "./VirtualList";
import { ConfirmDialog } from "@/components/downloads/ConfirmDialog";
import { useStartDownload } from "@/components/downloads/StartDownload";
import { SeriesDetailModal } from "./SeriesDetailModal";
import { MovieInfoDrawer } from "./MovieInfoDrawer";
import { HistoryTab } from "./HistoryTab";
import { NoSearchResults } from "./NoSearchResults";
import { DownloadsTab } from "./DownloadsTab";
import { WatchMenu } from "./WatchMenu";
import { isMobilePlatform } from "@/lib/platform";
import { usePlatform } from "@/hooks/usePlatform";
import {
	coversWindow,
	formatHHMM,
	getGridMarks,
	guideRangeFor,
	toPct,
	type TimeRange,
} from "@/lib/epg-window";
import { useChannels } from "@/hooks/useChannels";
import { useDownloads } from "@/hooks/useDownloads";
import { useDelayedFlag } from "@/hooks/useDelayedFlag";
import { useNow } from "@/hooks/useNow";
import { useGuidePrograms, type GuideChannels } from "@/hooks/useGuidePrograms";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { LOCAL, libraryOf } from "@/lib/library";
import { downloadChannel } from "@/lib/download-channel";
import { guideSearchQuery } from "@/lib/queries";
import { useLibrarySource, usePlay } from "@/hooks/useLibrary";
import { consumeBrowseState, saveBrowseSearch, saveBrowseTab } from "@/lib/browse-state";
import { sortEpisodes } from "@/lib/episodes";
import { categoriesOf, channelCountFor, channelsByGroup, seriesTitleOf } from "@/lib/channels";
import { recordingChannel } from "@/lib/recordings";
import { formatCount } from "@/lib/format";
import { underOf, type PopoverAnchor } from "@/lib/popover";
import { enqueueMovieDownload } from "@/lib/tauri";
import type {
	Channel,
	Category,
	EpgProgram,
	EpgSearchResult,
	WatchHistoryEntry,
} from "@/lib/types";

type Tab = "live" | "movie" | "series" | "favorites" | "downloads" | "history";

const ALL_TABS: { id: Tab; label: string; icon: React.ElementType }[] = [
	{ id: "live", label: "Live", icon: TvMinimal },
	{ id: "movie", label: "Movies", icon: Clapperboard },
	{ id: "series", label: "Series", icon: MonitorPlay },
	{ id: "favorites", label: "Favorites", icon: Heart },
	{ id: "downloads", label: "Downloads", icon: Download },
	{ id: "history", label: "History", icon: RotateCcwClock },
];

// The mobile apps have no downloads, and neither has another device's library here.
const NO_DOWNLOADS_TABS = ALL_TABS.filter((t) => t.id !== "downloads");

/** Whether `v` names one of `tabs`, such as a tab saved before playback. */
const isTab = (v: unknown, tabs: typeof ALL_TABS): v is Tab => tabs.some((t) => t.id === v);

/** Pixels per hour for the dynamic window (higher = wider spacing between gridlines). */
const PX_PER_HOUR = 150;
/**
 * Width (px) of the right-side buttons in a RowCard (LIVE badge + ♡ + px-2 padding).
 * Must match the right spacer added to the sticky header so gridlines align with labels.
 */
const RIGHT_BUTTONS_PX = 80;

/**
 * The guide data of a channel that has none. One shared list keeps the prop
 * the same between renders, so the memoized rows don't re-render for it.
 */
const NO_PROGRAMS: EpgProgram[] = [];
const NO_RESULTS: EpgSearchResult[] = [];

const formatEpgTime = (startTime: number, now: number): string => {
	const diff = startTime - now;
	if (diff <= 0) return "now";
	if (diff < 3600) return `in ${Math.ceil(diff / 60)}m`;
	if (diff < 7200) return `in ${Math.floor(diff / 3600)}h`;
	const d = new Date(startTime * 1000);
	const today = new Date(now * 1000);
	const tomorrow = new Date(today);
	tomorrow.setDate(today.getDate() + 1);
	const timeStr = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	if (d.toDateString() === today.toDateString()) return `today ${timeStr}`;
	if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${timeStr}`;
	return (
		d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) +
		` ${timeStr}`
	);
};

export const ChannelList = () => {
	const { channels, loading, toggleFavorite, providers, guideVersion } = useChannels();
	// A phone is too narrow for the EPG timeline, so live rows show what's on now.
	const { layoutMode } = usePlatform();
	const compactRows = layoutMode === "mobile";
	const rowVariant = compactRows ? "compact" : "row";
	const { byChannel, bySeries } = useDownloads();
	const navigate = useNavigate();
	const play = usePlay();
	const startDownload = useStartDownload();
	const source = useLibrarySource();
	// Another device's library can only be browsed and played from here.
	const local = source === LOCAL;
	const downloadsShown = local && !isMobilePlatform();
	const tabs = downloadsShown ? ALL_TABS : NO_DOWNLOADS_TABS;

	// Tab and search are restored when coming back from the player (see lib/browse-state).
	const [initialBrowse] = useState(consumeBrowseState);
	const [activeTab, setActiveTab] = useState<Tab>(
		isTab(initialBrowse.tab, tabs) ? initialBrowse.tab : "live"
	);
	const [search, setSearch] = useState(initialBrowse.search);
	/** Why something that was clicked didn't open. */
	const [notice, setNotice] = useState<{ title: string; text: string } | null>(null);
	// Debounced search — updated 250ms after user stops typing to avoid per-keystroke re-renders
	const [debouncedSearch, setDebouncedSearch] = useState(initialBrowse.search);

	useEffect(() => {
		saveBrowseTab(activeTab);
	}, [activeTab]);
	useEffect(() => {
		saveBrowseSearch(search);
	}, [search]);
	const [selectedCategory, setSelectedCategory] = useState<string | null>(null);

	// Hierarchy navigation state
	const [navState, setNavState] = useState<
		| { level: "home" }
		| { level: "category"; name: string }
		| { level: "group"; name: string; parentCategory?: string }
	>({ level: "home" });
	const [showCategoryManager, setShowCategoryManager] = useState(false);
	const [showGroupPicker, setShowGroupPicker] = useState(false);
	/** The menu of a group, or of the whole page (`options`), and where it's open. */
	const [groupMenu, setGroupMenu] = useState<{
		group: Category | null;
		at: PopoverAnchor;
		options?: boolean;
	} | null>(null);
	/** The movie or show whose menu is open, and where. */
	const [cardMenu, setCardMenu] = useState<{ channel: Channel; at: PopoverAnchor } | null>(null);

	const activeProviderId = providers.length > 0 ? providers[0].id : null;
	const contentType =
		activeTab === "movie" ? "movie" : activeTab === "series" ? "series" : "live";
	const browsing = activeTab === "live" || activeTab === "movie" || activeTab === "series";
	const groupHiding = useHideGroups(contentType);
	const titles = useMemo(() => groupTitles(channels, contentType), [channels, contentType]);
	const hierarchy = useGroupHierarchy(activeProviderId, contentType, titles);
	useHistoryStaleOnLeave();
	const [showFavoritesOnly, setShowFavoritesOnly] = useState(false);
	const [showDownloadsOnly, setShowDownloadsOnly] = useState(false);
	const [hideWatched, setHideWatched] = useState(readHideWatched);
	const marks = useWatchMarks();
	const markOf = useCardMarks();
	const setWatched = useSetWatched();
	const [seriesModalData, setSeriesModalData] = useState<{
		showTitle: string;
		episodes: Channel[];
		seriesChannelId: string;
	} | null>(null);
	const [seriesLoading, setSeriesLoading] = useState(false);
	// Episode lists usually load in a moment; only show the overlay when they don't.
	const showSeriesLoading = useDelayedFlag(seriesLoading, 300);
	const [selectedMovie, setSelectedMovie] = useState<Channel | null>(null);

	// EPG search: one result per channel (earliest matching program)
	// The guide search, 300ms after the last key, since it's a backend round trip.
	const [epgTerm, setEpgTerm] = useState("");

	// The root div's width, which sets the guide's window and the grid
	// columns. It's null until the div has been measured.
	const [containerWidth, setContainerWidth] = useState<number | null>(null);
	// The guide's window and its red line for now follow this clock.
	const now = useNow();

	/**
	 * Ref callback for the root div. While the channels load, or before any
	 * arrive, the list shows a spinner or a message in its place and the div
	 * loses this ref. This measures the div each time it gets the ref back,
	 * then follows its size.
	 */
	const measureRoot = useCallback((el: HTMLDivElement | null) => {
		if (!el) return;
		setContainerWidth(el.clientWidth);
		const observer = new ResizeObserver(([entry]) =>
			setContainerWidth(entry.contentRect.width)
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	// The guide's window, PX_PER_HOUR pixels for each hour and never under 3
	// hours, with a third of it before now. It moves along with the clock.
	const { windowStart, windowEnd } = useMemo(() => {
		// containerWidth is the whole component's width. The scroll container
		// inside has px-3, 12px on each side, and each row has two fixed
		// columns, so the timeline gets what's left.
		const effectiveWidth = containerWidth || 400;
		const timelinePx = Math.max(
			200,
			effectiveWidth - 24 - ROW_CARD_LEFT_WIDTH - RIGHT_BUTTONS_PX
		);
		const totalHours = Math.max(3, timelinePx / PX_PER_HOUR);
		const pastSec = Math.round((totalHours / 3) * 3600);
		const futureSec = Math.round(((totalHours * 2) / 3) * 3600);
		return { windowStart: now - pastSec, windowEnd: now + futureSec };
	}, [containerWidth, now]);

	const windowTotal = windowEnd - windowStart;

	// Debounce: update debouncedSearch 250ms after search changes
	useEffect(() => {
		const t = setTimeout(() => setDebouncedSearch(search), 250);
		return () => clearTimeout(t);
	}, [search]);

	const { byType, seriesShows, movieTitles, episodesOf, openHistoryEntry } = useCatalog(channels);

	const activeChannels = useMemo(() => {
		if (activeTab === "favorites") return channels.filter((ch) => ch.isFavorite);
		if (activeTab === "series") return seriesShows;
		if (activeTab === "movie") return movieTitles;
		if (activeTab === "history" || activeTab === "downloads") return [];
		return byType[activeTab];
	}, [activeTab, seriesShows, movieTitles, byType, channels]);

	const categories = useMemo<Category[]>(() => {
		if (
			activeTab === "series" ||
			activeTab === "favorites" ||
			activeTab === "history" ||
			activeTab === "downloads"
		)
			return [];
		return categoriesOf(channelsByGroup(byType[activeTab as "live" | "movie"]));
	}, [byType, activeTab]);
	const { sorted: sortedCategories, sortPicks } = useSortedGroups(categories, contentType);

	const handleTabChange = (tab: Tab) => {
		setActiveTab(tab);
		setSelectedCategory(null);
		setShowFavoritesOnly(false);
		setShowDownloadsOnly(false);
		setNavState({ level: "home" });
	};

	const chooseGroups = () => {
		setGroupMenu(null);
		// Undo would no longer match what's picked there.
		groupHiding.dismiss();
		setShowGroupPicker(true);
	};
	const effectiveCategory =
		navState.level === "group"
			? navState.name
			: hierarchy.hasHierarchy
				? null
				: selectedCategory;

	/** Hides groups from the menu of `group`. When the open one goes, the next one opens. */
	const hideFrom = (group: Category, these: readonly Category[], text: string) => {
		setGroupMenu(null);
		const next = groupHiding.hide(sortedCategories, group, these, text);
		if (!these.some((g) => g.name === effectiveCategory)) return;
		// Without categories, the chips show it. With them, this goes a step back.
		setSelectedCategory(next?.name ?? null);
		setNavState(
			// Stryker disable next-line ConditionalExpression: only an open group has a parent category.
			navState.level === "group" && navState.parentCategory
				? { level: "category", name: navState.parentCategory }
				: { level: "home" }
		);
	};

	// Filtering uses the debounced search, so typing doesn't re-render the
	// list on every key. Spaces around the search don't count.
	const searchQuery = debouncedSearch.trim();
	const filtered = useMemo(() => {
		let result = activeChannels;
		if (effectiveCategory && activeTab !== "series" && activeTab !== "favorites") {
			result = result.filter((ch) => ch.groupTitle === effectiveCategory && !ch.groupHidden);
		}
		if (searchQuery) {
			result = searchByName(result, searchQuery);
		}
		if (showFavoritesOnly && activeTab !== "favorites") {
			result = result.filter((ch) => ch.isFavorite === true);
		}
		if (showDownloadsOnly && activeTab !== "downloads") {
			result = result.filter((ch) => byChannel.has(ch.id) || bySeries.has(ch.id));
		}
		if (hideWatched && activeTab === "movie") {
			result = result.filter((ch) => !marks.ofItem(ch)?.done);
		}
		return result;
	}, [
		activeChannels,
		effectiveCategory,
		searchQuery,
		activeTab,
		showFavoritesOnly,
		showDownloadsOnly,
		byChannel,
		bySeries,
		hideWatched,
		marks,
	]);

	// The part of the guide to load, which covers the window. It waits for the
	// first measurement so a wide list doesn't load twice. After that it only
	// moves when the window leaves it, as the list gets wider or the clock
	// carries the window past its end. A narrower list or a clock tick doesn't
	// load the guide again.
	const [guideRange, setGuideRange] = useState<TimeRange | null>(null);
	if (
		containerWidth !== null &&
		!(guideRange && coversWindow(guideRange, windowStart, windowEnd))
	) {
		setGuideRange(guideRangeFor(now, windowStart, windowEnd));
	}

	// The guide ids of the live favorites, for the Favorites tab.
	const favoriteGuideIds = useMemo(
		() => byType.live.flatMap((ch) => (ch.isFavorite && ch.tvgId ? [ch.tvgId] : [])),
		[byType.live]
	);

	// The Live tab shows every channel's guide, and the Favorites tab only that
	// of its live favorites with a guide id. It loads when its range moves,
	// when the tab starts showing it, when the number of channels changes and
	// when a provider's guide finishes refreshing. Going from Live to Favorites
	// keeps what's loaded, and a new favorite loads only its own programs.
	const guideChannels: GuideChannels | null =
		channels.length === 0
			? null
			: activeTab === "live"
				? "all"
				: activeTab === "favorites" && favoriteGuideIds.length > 0
					? favoriteGuideIds
					: null;
	const { programs: epgMap, isPending: guidePending } = useGuidePrograms(
		guideRange,
		guideChannels,
		`${channels.length}:${guideVersion}`
	);

	// Only the live tab searches the guide.
	const epgQuery = activeTab === "live" ? search.trim() : "";
	// An empty box forgets the last term, so typing it again is a new search
	// that asks the guide again once the cached answer is a minute old.
	if (!epgQuery && epgTerm !== "") setEpgTerm("");
	useEffect(() => {
		if (!epgQuery) return;
		const timer = setTimeout(() => setEpgTerm(epgQuery), 300);
		return () => clearTimeout(timer);
	}, [epgQuery]);
	const epgSearch = useQuery({
		...guideSearchQuery(epgTerm, source),
		enabled: epgTerm !== "",
		// The last search's results stay while the next one's load.
		placeholderData: keepPreviousData,
	});
	// An empty search box shows no results, even before the search catches up.
	const epgSearchResults = (epgQuery && epgSearch.data) || NO_RESULTS;

	const getChannelPrograms = (ch: Channel): EpgProgram[] =>
		(ch.tvgId && epgMap.get(ch.tvgId)) || NO_PROGRAMS;
	// A row whose programs are on their way may only be waiting for them.
	const isGuidePending = (ch: Channel): boolean => Boolean(ch.tvgId && guidePending(ch.tvgId));

	/**
	 * Opens the episode list for a show. From Downloads, which has to work
	 * offline, the cached list stands in when the live one can't be had.
	 */
	const openSeries = useCallback(
		(channel: Channel, cacheFallback: boolean): Promise<void> => {
			const showName = seriesTitleOf(channel);
			setSeriesLoading(true);
			const open = async () => {
				let eps = await episodesOf(channel).catch((e) => {
					if (!cacheFallback) throw e;
					console.warn("[ChannelList] live episode fetch failed, using cache:", e);
					return [];
				});
				if (cacheFallback && eps.length === 0) {
					eps = await libraryOf(source).getCachedSeriesEpisodes(channel.id);
				}
				// A show whose playlist was removed has only its downloads left.
				if (cacheFallback && eps.length === 0) {
					// It shows in Downloads because it has some.
					eps = bySeries.get(channel.id)!.map(downloadChannel);
				}
				setSeriesModalData({
					showTitle: showName,
					episodes: eps,
					seriesChannelId: channel.id,
				});
			};
			// Promise callbacks in place of try and finally, which the React
			// Compiler can't compile yet.
			return open()
				.catch((e) => {
					console.error("[ChannelList] failed to load series episodes:", e);
					setNotice({
						title: `${showName} couldn't load`,
						text: "The provider didn't send its episodes. Try again in a moment.",
					});
				})
				.finally(() => setSeriesLoading(false));
		},
		[episodesOf, source, bySeries]
	);

	// Shows open their episode list and movies with sources open their drawer.
	// Favorites and Downloads mix types, so there the channel's own type decides.
	const handlePlay = useCallback(
		(channel: Channel) => {
			const mixed = activeTab === "favorites" || activeTab === "downloads";
			if (activeTab === "series" || (mixed && channel.contentType === "series")) {
				void openSeries(channel, activeTab === "downloads");
			} else if (
				(activeTab === "movie" || (mixed && channel.contentType === "movie")) &&
				channel.sources.length > 0
			) {
				setSelectedMovie(channel);
			} else {
				play({ url: channel.url, channelName: channel.name, channel });
			}
		},
		[activeTab, play, openSeries]
	);

	const openCardMenu = useCallback(
		(channel: Channel, at: PopoverAnchor) => setCardMenu({ channel, at }),
		// Stryker disable next-line ArrayDeclaration: a list that never changes keeps the callback either way.
		[]
	);
	const playMovie = (channel: Channel, resume: boolean) =>
		play({ url: channel.url, channelName: channel.name, channel, resume });
	const canDownload = ({ id, contentType }: Channel) =>
		downloadsShown && contentType === "movie" && !byChannel.has(id);
	const download = ({ id, url }: Channel) =>
		void startDownload({ url, start: (audio) => enqueueMovieDownload(id, audio) });

	const handleEpgResultPlay = useCallback(
		({ channelId, channelName }: EpgSearchResult) => {
			// Copies of a channel, such as in HD and 4K, share their guide.
			const onIt = byType.live.filter((c) => c.tvgId === channelId);
			const ch = onIt.find((c) => c.name === channelName) ?? onIt[0];
			if (ch) handlePlay(ch);
		},
		[byType.live, handlePlay]
	);

	const handleToggleFavorite = useCallback(
		(channel: Channel) => {
			toggleFavorite(channel.id);
		},
		[toggleFavorite]
	);

	// A show's card marks every episode, which may have to load.
	const handleSetWatched = useMemo(() => {
		if (!setWatched) return undefined;
		return (channel: Channel, watched: boolean) => {
			const items =
				channel.contentType === "series" ? episodesOf(channel) : Promise.resolve([channel]);
			items
				.then((list) => setWatched(list, watched))
				.catch((e) => {
					console.error("[ChannelList] failed to mark as watched:", e);
					setNotice({
						title: `Couldn't mark ${channel.name}`,
						text: "The provider didn't send its episodes. Try again in a moment.",
					});
				});
		};
	}, [episodesOf, setWatched]);

	const handleHistoryPlay = useCallback(
		(entry: WatchHistoryEntry) => {
			const missing = () =>
				setNotice({
					title: `${entry.channelName} isn't available`,
					text: "It isn't in your playlists any more, or it couldn't load.",
				});
			openHistoryEntry(entry, {
				playEpisode: (ep, eps) =>
					play({
						url: ep.url,
						channelName: ep.name,
						channel: ep,
						seriesEpisodes: sortEpisodes(eps),
					}),
				pickEpisode: (showTitle, episodes, seriesChannelId) =>
					setSeriesModalData({ showTitle, episodes, seriesChannelId }),
				showMovie: setSelectedMovie,
				setLoading: setSeriesLoading,
				onMissing: missing,
				playLive: (ch) =>
					play({ url: ch.url, channelName: entry.channelName, channel: ch }),
				playOther: (other) => {
					// A recording plays from its file for as long as the app keeps it.
					const rec = byChannel.get(other.channelId);
					if (rec?.kind !== "recording" || rec.status !== "completed") return missing();
					const ch = recordingChannel(rec);
					play({ url: ch.url, channelName: ch.name, channel: ch });
				},
			});
		},
		[byChannel, play, openHistoryEntry]
	);

	const favoritesByType = useMemo(() => {
		const favs = filtered;
		return {
			live: favs.filter((ch) => ch.contentType === "live"),
			movie: favs.filter((ch) => ch.contentType === "movie"),
			series: favs.filter((ch) => ch.contentType === "series"),
		};
	}, [filtered]);

	// Number of downloaded items (movies + episodes + finished recordings).
	// `byChannel` is keyed per download channel, so a series' episodes count
	// individually; the series container itself has no download record and
	// must not be added. A recording counts once it has a file.
	const downloadCount = useMemo(
		() =>
			[...byChannel.values()].filter(
				(d) => d.kind !== "recording" || d.status === "completed"
			).length,
		[byChannel]
	);

	const isGrid = activeTab !== "live";
	// Dynamic grid columns: fit as many ~180 px-wide cards as possible, stretch via 1fr.
	const gridWidth = (containerWidth || 800) - 24; // minus px-3 padding
	const GAP_PX = 12;
	const MIN_CARD_W = 180;
	const columnsPerRow = isGrid
		? Math.max(2, Math.floor((gridWidth + GAP_PX) / (MIN_CARD_W + GAP_PX)))
		: 1;
	// Card height: image (aspect 2:1 = width/2) + title (~28px) + margin (~10px)
	const cardWidth = isGrid ? (gridWidth - GAP_PX * (columnsPerRow - 1)) / columnsPerRow : 0;
	const gridRowHeight = isGrid
		? Math.round(cardWidth / 2 + 38)
		: compactRows
			? COMPACT_ROW_HEIGHT
			: 48;
	const rowCount =
		activeTab === "favorites" || activeTab === "history"
			? 0
			: Math.ceil(filtered.length / columnsPerRow);

	// Use debouncedSearch for isLiveSearch to avoid expensive view-switch on every keystroke
	const hasSearch = searchQuery.length > 0;
	const isLiveSearch = activeTab === "live" && hasSearch;
	// Show channel list only when: no hierarchy (flat mode), or drilled into a group, or on favorites/history
	// or searching or filtering at the top of the categories.
	const narrowed = hasSearch || showFavoritesOnly || showDownloadsOnly;
	const searchesAll = hierarchy.hasHierarchy && navState.level === "home" && narrowed;
	const showChannelList =
		!hierarchy.hasHierarchy ||
		navState.level === "group" ||
		searchesAll ||
		activeTab === "favorites" ||
		activeTab === "history";
	// The groups are a row of chips, one of which can be what was just hidden.
	const chipsShown =
		browsing &&
		!hierarchy.hasHierarchy &&
		navState.level === "home" &&
		(categories.length > 1 || groupHiding.last?.undo !== undefined);
	useHiddenLife(chipsShown ? groupHiding.last : null, null, groupHiding.dismiss);

	const toggleHideWatched = () => {
		setGroupMenu(null);
		setHideWatched(!hideWatched);
		writeHideWatched(!hideWatched);
	};
	const optionsButton = browsing && (chipsShown || activeTab === "movie" || local) && (
		<button
			type="button"
			aria-label="View options"
			title="View options"
			aria-haspopup="dialog"
			onClick={(e) =>
				setGroupMenu({
					// A chip has its own menu.
					group:
						(!chipsShown && categories.find((g) => g.name === effectiveCategory)) ||
						null,
					at: underOf(e.currentTarget),
					options: true,
				})
			}
			className={cn(
				"flex size-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden pointer-coarse:size-9",
				hideWatched && activeTab === "movie" ? "text-primary" : "text-muted-foreground"
			)}
		>
			<SlidersHorizontal aria-hidden className="size-4" />
		</button>
	);

	// Grid marks for sticky header and background gridlines (uses same window as ChannelCard)
	const headerGridMarks = useMemo(
		() => getGridMarks(windowStart, windowEnd),
		[windowStart, windowEnd]
	);

	const { anyHidden, checking } = useHiddenGroups(
		local && browsing && activeChannels.length === 0,
		contentType
	);

	// Adding another playlist loads too, with the list still there to use.
	if ((loading || checking) && channels.length === 0) {
		return (
			<div className="flex items-center justify-center h-full">
				<LoaderCircle className="h-5 w-5 animate-spin text-primary" />
			</div>
		);
	}

	if (channels.length === 0 && activeTab !== "downloads" && !anyHidden) {
		return (
			<div className="flex flex-col items-center justify-center h-full gap-3 p-8 text-center">
				<p className="text-base font-semibold">No channels yet</p>
				<p className="text-sm text-muted-foreground">Add a playlist to start watching.</p>
				<Button onClick={() => navigate("/playlists")} size="sm" className="mt-1">
					Add Playlist
				</Button>
				{byChannel.size > 0 && (
					<Button onClick={() => setActiveTab("downloads")} size="sm" variant="secondary">
						Downloads
					</Button>
				)}
			</div>
		);
	}

	const totalFavorites = channels.filter((ch) => ch.isFavorite).length;

	// What the list counts, such as "channel" in "3 channels".
	const countNoun =
		activeTab === "live"
			? "channel"
			: activeTab === "movie"
				? "movie"
				: activeTab === "series"
					? "show"
					: activeTab === "downloads"
						? "download"
						: "favorite";
	const countLabel = `${countNoun}s`;

	// Pixel offset of the timeline column left edge within the virtualizer div.
	// The rows already sit inside the px-3 padding that ChannelList gives
	// VirtualList's scroll element, so no extra 12px.
	const timelineLeft = ROW_CARD_LEFT_WIDTH;

	return (
		<div ref={measureRoot} className="flex flex-col h-full pointer-coarse:select-none">
			{/* Tab bar. The tabs scroll sideways when they don't fit; on phones the
			    search and filters move to a row of their own below them. */}
			<div
				className={cn(
					"border-b border-border shrink-0",
					!compactRows && "flex items-center px-3"
				)}
			>
				<div
					className={cn(
						"flex items-center min-w-0 overflow-x-auto scrollbar-hide",
						compactRows ? "px-1" : "flex-1"
					)}
				>
					{tabs.map(({ id, label, icon: Icon }) => {
						const count =
							id === "history"
								? null
								: id === "favorites"
									? totalFavorites
									: id === "downloads"
										? downloadCount
										: id === "series"
											? seriesShows.length
											: id === "movie"
												? movieTitles.length
												: byType[id as "live"].length;
						return (
							<button
								key={id}
								onClick={() => handleTabChange(id)}
								className={`flex items-center gap-1.5 ${compactRows ? "px-3" : "px-4"} py-3 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors ${
									activeTab === id
										? "border-primary text-primary"
										: "border-transparent text-muted-foreground hover:text-foreground"
								}`}
							>
								<Icon className="h-3.5 w-3.5" />
								{label}
								{count !== null && (
									<span
										className={`text-[11px] px-1.5 py-0.5 rounded-full tabular-nums ${
											activeTab === id
												? "bg-primary/15 text-primary"
												: "bg-muted text-muted-foreground"
										}`}
									>
										{count.toLocaleString()}
									</span>
								)}
							</button>
						);
					})}
				</div>
				<div
					className={cn(
						"flex items-center shrink-0",
						compactRows && "px-3 pt-2.5 pb-2 empty:hidden"
					)}
				>
					{activeTab !== "history" && activeTab !== "downloads" && (
						<SearchBar
							value={search}
							onChange={setSearch}
							className={compactRows ? "flex-1 w-auto" : undefined}
						/>
					)}
					{activeTab !== "favorites" &&
						activeTab !== "history" &&
						activeTab !== "downloads" && (
							<button
								onClick={() => setShowFavoritesOnly((v) => !v)}
								className={`h-8 w-8 flex items-center justify-center rounded-md ml-1 transition-colors focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring ${
									showFavoritesOnly
										? "text-red-500 bg-red-500/10"
										: "text-muted-foreground hover:text-foreground hover:bg-accent"
								}`}
								aria-label={showFavoritesOnly ? "Show all" : "Show favorites only"}
								aria-pressed={showFavoritesOnly}
							>
								<Heart
									className={`h-4 w-4 ${showFavoritesOnly ? "fill-current" : ""}`}
								/>
							</button>
						)}
					{activeTab !== "favorites" &&
						activeTab !== "history" &&
						activeTab !== "downloads" &&
						downloadsShown && (
							<button
								onClick={() => setShowDownloadsOnly((v) => !v)}
								className={`h-8 w-8 flex items-center justify-center rounded-md ml-1 transition-colors focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring ${
									showDownloadsOnly
										? "text-blue-400 bg-blue-400/10"
										: "text-muted-foreground hover:text-foreground hover:bg-accent"
								}`}
								aria-label={showDownloadsOnly ? "Show all" : "Show downloaded only"}
								aria-pressed={showDownloadsOnly}
							>
								<Download className="h-4 w-4" />
							</button>
						)}
				</div>
			</div>

			{/* Hierarchy navigation — replaces flat CategoryFilter */}
			{activeTab !== "favorites" &&
				activeTab !== "history" &&
				activeTab !== "downloads" &&
				hierarchy.loaded && (
					<div className={showChannelList ? "shrink-0" : "flex-1 overflow-y-auto"}>
						{navState.level === "home" && (
							<>
								<RecentlyPlayedRow
									contentType={contentType as "live" | "movie" | "series"}
									onPlay={handleHistoryPlay}
								/>
								<PinnedGroupsRow
									pinnedGroups={hierarchy.pinnedGroups}
									categories={categories}
									selectedGroup={null}
									onSelectGroup={(name) => setNavState({ level: "group", name })}
									onUnpin={hierarchy.unpinGroup}
								/>
								{searchesAll ? null : hierarchy.hasHierarchy ? (
									<CategoryBrowser
										superCategories={hierarchy.superCategories.map((name) => {
											const groups = hierarchy.getGroupsForCategory(name);
											return {
												name,
												groupCount: groups.length,
												channelCount: groups.reduce(
													(sum, g) =>
														sum + channelCountFor(categories, g),
													0
												),
											};
										})}
										topLevelGroups={hierarchy.topLevelGroups.map((name) => ({
											name,
											channelCount: channelCountFor(categories, name),
										}))}
										onSelectCategory={(name) =>
											setNavState({ level: "category", name })
										}
										onSelectGroup={(name) =>
											setNavState({ level: "group", name })
										}
										onManage={
											local ? () => setShowCategoryManager(true) : undefined
										}
										action={optionsButton}
									/>
								) : chipsShown ? (
									<div className="flex items-center gap-1.5 px-3 pt-2.5">
										<CategoryFilter
											categories={sortedCategories}
											selected={selectedCategory}
											onSelect={setSelectedCategory}
											onMenu={
												local
													? (group, at) => setGroupMenu({ group, at })
													: undefined
											}
											hidden={groupHiding.last}
										/>
										{optionsButton}
									</div>
								) : null}
								{local &&
									!hierarchy.hasHierarchy &&
									hierarchy.entries.length === 0 &&
									categories.length > 1 && (
										<div className="mx-4 mt-2 p-3 rounded-lg bg-primary/5 border border-primary/20 text-sm">
											<p className="text-muted-foreground">
												Channels not categorized yet.
											</p>
											<button
												onClick={() => setShowCategoryManager(true)}
												className="text-primary hover:underline text-xs mt-1"
											>
												Use AI to organize channels?
											</button>
										</div>
									)}
							</>
						)}
						{navState.level === "category" && (
							<>
								<Breadcrumb
									path={[
										{
											label: "All Categories",
											onClick: () => setNavState({ level: "home" }),
										},
										{ label: navState.name },
									]}
								/>
								<GroupList
									groups={groupsNamed(
										hierarchy.getGroupsForCategory(navState.name),
										searchQuery
									)}
									categories={categories}
									onSelectGroup={(name) =>
										setNavState({
											level: "group",
											name,
											parentCategory: navState.name,
										})
									}
									isPinned={hierarchy.isPinned}
									onTogglePin={(name) =>
										hierarchy.isPinned(name)
											? hierarchy.unpinGroup(name)
											: hierarchy.pinGroup(name)
									}
								/>
							</>
						)}
						{navState.level === "group" && (
							<Breadcrumb
								path={[
									...(navState.parentCategory
										? [
												{
													label: "All Categories",
													onClick: () => setNavState({ level: "home" }),
												},
												{
													label: navState.parentCategory,
													onClick: () =>
														setNavState({
															level: "category",
															name: navState.parentCategory!,
														}),
												},
											]
										: [
												{
													label: "All Categories",
													onClick: () => setNavState({ level: "home" }),
												},
											]),
									{ label: navState.name },
								]}
							/>
						)}
					</div>
				)}

			{/* Result count */}
			{activeTab !== "history" &&
				activeTab !== "downloads" &&
				!isLiveSearch &&
				showChannelList && (
					<div className="flex shrink-0 items-center gap-2 px-3 pt-2 pb-1">
						<span className="text-xs text-muted-foreground">
							{formatCount(filtered.length, countNoun)}
						</span>
						{!chipsShown && <span className="ml-auto">{optionsButton}</span>}
					</div>
				)}

			{/* Sticky time-axis header — only when channel list is visible */}
			{activeTab === "live" && showChannelList && !compactRows && (
				<div className="shrink-0 flex items-center px-3 pb-1 border-b border-border/15">
					{/* Left spacer: matches ROW_CARD_LEFT_WIDTH in RowCard */}
					<div style={{ width: `${ROW_CARD_LEFT_WIDTH}px` }} className="shrink-0" />
					{/* Time label area: flex-1 matches the timeline flex-1 */}
					<div className="flex-1 relative h-5">
						{headerGridMarks.map((t) => {
							const p = toPct(t, windowStart, windowTotal);
							if (p < 2 || p > 98) return null;
							const isHour = t % 3600 === 0;
							return (
								<span
									key={t}
									className={`absolute -translate-x-1/2 whitespace-nowrap tabular-nums select-none ${
										isHour
											? "text-[9px] text-muted-foreground/75 font-medium"
											: "text-[8px] text-muted-foreground/40"
									}`}
									style={{ left: `${p.toFixed(3)}%`, top: "4px" }}
								>
									{formatHHMM(t)}
								</span>
							);
						})}
						{/* "Now" arrow aligned with the red marker line */}
						<span
							className="absolute -translate-x-1/2 text-[9px] text-red-400/80 select-none"
							style={{
								left: `${toPct(now, windowStart, windowTotal).toFixed(3)}%`,
								top: "2px",
							}}
						>
							▾
						</span>
					</div>
					{/* Right spacer: matches RIGHT_BUTTONS_PX so percentages align with gridlines */}
					<div style={{ width: `${RIGHT_BUTTONS_PX}px` }} className="shrink-0" />
				</div>
			)}

			{/* Series loading overlay */}
			{showSeriesLoading && (
				<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-xs">
					<div className="flex items-center gap-3 bg-card rounded-2xl px-6 py-4 shadow-2xl">
						<LoaderCircle className="h-5 w-5 animate-spin text-primary" />
						<span className="text-sm font-medium">Loading episodes…</span>
					</div>
				</div>
			)}

			{notice && (
				<ConfirmDialog
					open
					title={notice.title}
					message={notice.text}
					confirmLabel="OK"
					onConfirm={() => setNotice(null)}
				/>
			)}

			{seriesModalData && (
				<SeriesDetailModal
					showTitle={seriesModalData.showTitle}
					episodes={seriesModalData.episodes}
					seriesChannelId={seriesModalData.seriesChannelId}
					onClose={() => setSeriesModalData(null)}
					onPlay={(ch, resume) =>
						play({
							url: ch.url,
							channelName: ch.name,
							channel: ch,
							seriesEpisodes: sortEpisodes(seriesModalData.episodes),
							resume,
						})
					}
				/>
			)}

			{selectedMovie && (
				<MovieInfoDrawer
					movie={selectedMovie}
					onClose={() => setSelectedMovie(null)}
					onPlay={playMovie}
				/>
			)}

			{/* History tab */}
			{activeTab === "history" ? (
				<HistoryTab onPlay={handleHistoryPlay} />
			) : activeTab === "downloads" ? (
				<div className="flex-1 overflow-auto scrollbar-hide">
					<DownloadsTab onPlay={handlePlay} onToggleFavorite={handleToggleFavorite} />
				</div>
			) : activeTab === "favorites" ? (
				<div className="flex-1 overflow-auto scrollbar-hide px-3 pb-3">
					{filtered.length === 0 && hasSearch ? (
						<NoSearchResults
							query={debouncedSearch}
							scope="favorites"
							onClear={() => setSearch("")}
						/>
					) : filtered.length === 0 ? (
						<div className="flex flex-col items-center justify-center h-full gap-2 text-center py-12">
							<Heart className="h-10 w-10 text-muted-foreground/30" />
							<p className="text-sm text-muted-foreground">
								No favorites yet — tap ♡ on any channel
							</p>
						</div>
					) : (
						<div className="space-y-4 pt-2">
							{favoritesByType.live.length > 0 && (
								<section>
									<h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2 px-0.5">
										Live
									</h3>
									<div className="flex flex-col">
										{favoritesByType.live.map((ch) => (
											<ChannelCard
												key={ch.id}
												channel={ch}
												onPlay={handlePlay}
												variant={rowVariant}
												onToggleFavorite={handleToggleFavorite}
												epgPrograms={getChannelPrograms(ch)}
												guidePending={isGuidePending(ch)}
												windowStart={windowStart}
												windowEnd={windowEnd}
											/>
										))}
									</div>
								</section>
							)}
							{favoritesByType.movie.length > 0 && (
								<section>
									<h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2 px-0.5">
										Movies
									</h3>
									<div
										className="grid gap-3"
										style={{
											gridTemplateColumns: `repeat(${columnsPerRow}, minmax(0, 1fr))`,
										}}
									>
										{favoritesByType.movie.map((ch) => (
											<ChannelCard
												key={ch.id}
												channel={ch}
												onPlay={handlePlay}
												variant="poster"
												onToggleFavorite={handleToggleFavorite}
												mark={markOf(ch)}
												onSetWatched={handleSetWatched}
												onMenu={openCardMenu}
											/>
										))}
									</div>
								</section>
							)}
							{favoritesByType.series.length > 0 && (
								<section>
									<h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2 px-0.5">
										Series
									</h3>
									<div
										className="grid gap-3"
										style={{
											gridTemplateColumns: `repeat(${columnsPerRow}, minmax(0, 1fr))`,
										}}
									>
										{favoritesByType.series.map((ch) => (
											<ChannelCard
												key={ch.id}
												channel={ch}
												onPlay={handlePlay}
												variant="poster"
												onToggleFavorite={handleToggleFavorite}
												mark={markOf(ch)}
												onSetWatched={handleSetWatched}
												onMenu={openCardMenu}
											/>
										))}
									</div>
								</section>
							)}
						</div>
					)}
				</div>
			) : isLiveSearch ? (
				/* Search results: channel name matches + EPG programme matches */
				<div className="flex-1 overflow-auto scrollbar-hide px-3 pb-3 pt-2">
					{filtered.length > 0 && (
						<>
							<p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground px-1 mb-1">
								Channels
							</p>
							<div className="flex flex-col mb-3 relative">
								{/* Background gridlines — mirrors the virtualizer path */}
								{!compactRows && (
									<div
										className="absolute inset-0 pointer-events-none z-0"
										style={{
											left: `${ROW_CARD_LEFT_WIDTH}px`,
											right: `${RIGHT_BUTTONS_PX}px`,
										}}
									>
										{headerGridMarks.map((t) => (
											<div
												key={t}
												className={`absolute top-0 bottom-0 w-px ${
													t % 3600 === 0 ? "bg-border/30" : "bg-border/12"
												}`}
												style={{
													left: `${toPct(t, windowStart, windowTotal).toFixed(3)}%`,
												}}
											/>
										))}
										<div
											className="absolute top-0 bottom-0 w-px bg-red-400/20"
											style={{
												left: `${toPct(now, windowStart, windowTotal).toFixed(3)}%`,
											}}
										/>
									</div>
								)}
								{filtered.slice(0, 80).map((ch) => (
									<ChannelCard
										key={ch.id}
										channel={ch}
										onPlay={handlePlay}
										variant={rowVariant}
										onToggleFavorite={handleToggleFavorite}
										epgPrograms={getChannelPrograms(ch)}
										guidePending={isGuidePending(ch)}
										windowStart={windowStart}
										windowEnd={windowEnd}
									/>
								))}
								{filtered.length > 80 && (
									<p className="text-[10px] text-muted-foreground/50 px-2 py-1">
										+{filtered.length - 80} more — narrow your search
									</p>
								)}
							</div>
						</>
					)}

					{epgSearchResults.length > 0 && (
						<>
							<p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground px-1 mb-1">
								On Now / Upcoming
							</p>
							<div className="flex flex-col">
								{epgSearchResults.map((result, i) => (
									<button
										key={`${result.channelId}-${i}`}
										onClick={() => handleEpgResultPlay(result)}
										className="group flex items-center gap-3 w-full px-2 py-2 rounded-lg hover:bg-accent transition-colors text-left focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
									>
										<ChannelLogo
											url={result.channelLogoUrl}
											className="h-8 w-8 rounded"
											fallback={
												<TvMinimal className="h-3.5 w-3.5 text-muted-foreground" />
											}
										/>

										<div className="flex-1 min-w-0">
											<p className="text-sm leading-tight truncate">
												{result.title}
											</p>
											<p className="text-[11px] text-muted-foreground truncate mt-0.5">
												{result.channelName}
											</p>
										</div>
										<span className="text-[10px] text-muted-foreground shrink-0 tabular-nums">
											{formatEpgTime(result.startTime, now)}
										</span>
									</button>
								))}
							</div>
						</>
					)}

					{filtered.length === 0 && epgSearchResults.length === 0 && (
						<NoSearchResults
							query={debouncedSearch}
							scope="channels or programmes"
							filtered={showFavoritesOnly}
							onClear={() => setSearch("")}
						/>
					)}
				</div>
			) : !showChannelList ? null : (
				/* Virtualised list — live/movie/series tabs */
				<VirtualList
					// Each list starts at its top. Without this, an iPhone keeps showing
					// where the last one was scrolled to, even past the end of this one.
					key={[
						columnsPerRow,
						activeTab,
						effectiveCategory,
						searchQuery,
						showFavoritesOnly,
						showDownloadsOnly,
						hideWatched,
					].join()}
					className="flex-1 scrollbar-hide px-3 pb-3"
					count={rowCount}
					rowHeight={gridRowHeight}
					placeholder={
						anyHidden ? (
							<div className="flex flex-col items-center justify-center h-full gap-3 text-center py-12">
								<p className="text-sm text-muted-foreground">
									Every group here is hidden
								</p>
								<Button size="sm" onClick={chooseGroups}>
									Choose groups
								</Button>
							</div>
						) : filtered.length === 0 && hasSearch ? (
							<NoSearchResults
								query={debouncedSearch}
								scope={countLabel}
								filtered={showFavoritesOnly || effectiveCategory != null}
								onClear={() => setSearch("")}
							/>
						) : filtered.length === 0 && showFavoritesOnly ? (
							<div className="flex flex-col items-center justify-center h-full gap-2 text-center py-12">
								<Heart className="h-10 w-10 text-muted-foreground/30" />
								<p className="text-sm text-muted-foreground">
									No favorites yet — tap ♡ on any channel
								</p>
							</div>
						) : filtered.length === 0 && hideWatched && activeTab === "movie" ? (
							<p className="flex items-center justify-center h-full text-sm text-muted-foreground">
								You&apos;ve watched every movie here
							</p>
						) : undefined
					}
					background={
						/* Background gridlines spanning full virtual height — only on Live tab */
						activeTab === "live" &&
						!compactRows && (
							<div
								className="absolute top-0 bottom-0 pointer-events-none z-0"
								style={{
									left: `${timelineLeft}px`,
									right: `${RIGHT_BUTTONS_PX}px`,
								}}
							>
								{headerGridMarks.map((t) => (
									<div
										key={t}
										className={`absolute top-0 bottom-0 w-px ${
											t % 3600 === 0 ? "bg-border/30" : "bg-border/12"
										}`}
										style={{
											left: `${toPct(t, windowStart, windowTotal).toFixed(3)}%`,
										}}
									/>
								))}
								{/* Full-height "now" line */}
								<div
									className="absolute top-0 bottom-0 w-px bg-red-400/20"
									style={{
										left: `${toPct(now, windowStart, windowTotal).toFixed(3)}%`,
									}}
								/>
							</div>
						)
					}
					renderRow={(index) => {
						const startIdx = index * columnsPerRow;
						const rowChannels = filtered.slice(startIdx, startIdx + columnsPerRow);
						return isGrid ? (
							<div
								className="grid gap-3 pt-1"
								style={{
									gridTemplateColumns: `repeat(${columnsPerRow}, minmax(0, 1fr))`,
								}}
							>
								{rowChannels.map((ch) => (
									<ChannelCard
										key={ch.id}
										channel={ch}
										onPlay={handlePlay}
										variant="poster"
										onToggleFavorite={handleToggleFavorite}
										mark={markOf(ch)}
										onSetWatched={handleSetWatched}
										onMenu={openCardMenu}
									/>
								))}
							</div>
						) : (
							<div className="flex flex-col">
								{rowChannels.map((ch) => (
									<ChannelCard
										key={ch.id}
										channel={ch}
										onPlay={handlePlay}
										variant={rowVariant}
										onToggleFavorite={handleToggleFavorite}
										epgPrograms={getChannelPrograms(ch)}
										guidePending={isGuidePending(ch)}
										windowStart={windowStart}
										windowEnd={windowEnd}
									/>
								))}
							</div>
						);
					}}
				/>
			)}

			{showGroupPicker && (
				<GroupPicker kind={contentType} onClose={() => setShowGroupPicker(false)} />
			)}
			{groupMenu && (
				<GroupMenu
					group={groupMenu.group}
					groups={sortedCategories}
					noun={KIND_NOUNS[contentType]}
					sortPicks={chipsShown ? sortPicks : undefined}
					more={
						groupMenu.options && activeTab === "movie"
							? [
									{
										icon: hideWatched ? EyeOff : Eye,
										label: "Hide watched movies",
										end: hideWatched ? "On" : "Off",
										run: toggleHideWatched,
									},
								]
							: undefined
					}
					at={groupMenu.at}
					onHide={local ? hideFrom : undefined}
					onChoose={local ? chooseGroups : undefined}
					onClose={() => setGroupMenu(null)}
				/>
			)}
			{cardMenu && (
				<WatchMenu
					title={cardMenu.channel.name}
					at={cardMenu.at}
					mark={markOf(cardMenu.channel)}
					items={async () =>
						cardMenu.channel.contentType === "series"
							? episodesOf(cardMenu.channel)
							: [cardMenu.channel]
					}
					{...(cardMenu.channel.contentType === "series"
						? { onOpen: () => handlePlay(cardMenu.channel) }
						: { onPlay: (resume) => playMovie(cardMenu.channel, resume) })}
					onDownload={
						canDownload(cardMenu.channel) ? () => download(cardMenu.channel) : undefined
					}
					favorite={{
						on: cardMenu.channel.isFavorite,
						toggle: () => handleToggleFavorite(cardMenu.channel),
					}}
					onClose={() => setCardMenu(null)}
				/>
			)}
			{/* With the groups as chips, one of them takes its place. */}
			<GroupsHiddenNotice
				last={chipsShown && groupHiding.last?.undo ? null : groupHiding.last}
				// Stryker disable next-line OptionalChaining: Undo only shows while there's something to undo.
				onUndo={() => groupHiding.last?.undo?.()}
				onDismiss={groupHiding.dismiss}
			/>

			{showCategoryManager && activeProviderId && (
				<div className="absolute inset-0 z-50 bg-background">
					<CategoryManager
						providerId={activeProviderId}
						contentType={contentType}
						channels={channels}
						onClose={() => setShowCategoryManager(false)}
					/>
				</div>
			)}
		</div>
	);
};
