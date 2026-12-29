// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createTestQueryClient, wrapperFor } from "@/test/query";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Channel, DownloadRecord, OmdbData, PlaybackPosition, WhatsonData } from "@/lib/types";
import { makeChannel, makeDownload } from "@/test/channel-fixtures";
import { makeEpisode, makeOmdb } from "@/test/detail-fixtures";

const tauri = vi.hoisted(() => ({
	getOmdbApiKey: vi.fn<() => Promise<string | null>>(),
	fetchOmdbData: vi.fn<(id: string, name: string, kind: string) => Promise<OmdbData | null>>(),
	fetchWhatsonData: vi.fn<(imdbId: string, kind: string) => Promise<WhatsonData | null>>(),
	enqueueEpisodeDownload:
		vi.fn<(ep: Channel, seriesId: string, title: string) => Promise<string>>(),
	enqueueEpisodesBatch:
		vi.fn<(eps: Channel[], seriesId: string, title: string) => Promise<string[]>>(),
	stopDownload: vi.fn<(id: string) => Promise<void>>(),
	stopDownloads: vi.fn<(ids: string[]) => Promise<void>>(),
	removeDownload: vi.fn<(id: string) => Promise<void>>(),
	removeDownloads: vi.fn<(ids: string[]) => Promise<void>>(),
	cacheSeriesEpisodes: vi.fn<(seriesId: string, eps: Channel[]) => Promise<void>>(),
	setDownloadKeep: vi.fn<(id: string, keep: boolean) => Promise<void>>(),
	toggleFavorite: vi.fn<(id: string) => Promise<boolean>>(),
	getPlaybackPositions: vi.fn<() => Promise<PlaybackPosition[]>>(),
	setWatched: vi.fn<(keys: string[], watched: boolean) => Promise<void>>(),
	remoteLibrary: vi.fn(),
}));

const startDownload = vi.hoisted(() =>
	vi.fn((request: { url: string; many?: boolean; start: (audio: null) => unknown }) =>
		Promise.resolve(request.start(null))
	)
);
vi.mock("@/components/downloads/StartDownload", () => ({
	useStartDownload: () => startDownload,
}));

vi.mock("@/lib/tauri", () => tauri);

const downloads = vi.hoisted(() => ({
	byChannel: new Map<string, DownloadRecord>(),
	bySeries: new Map<string, DownloadRecord[]>(),
	retentionDays: null as number | null,
}));

vi.mock("@/hooks/useDownloads", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/hooks/useDownloads")>()),
	useDownloads: () => downloads,
}));

import { SeriesDetailModal } from "./SeriesDetailModal";
import { rememberHasOmdbKey } from "@/hooks/useHasOmdbKey";
import { channelsQuery, playbackPositionsQuery } from "@/lib/queries";
import { LibraryProvider } from "@/hooks/useLibrary";
import { remoteSource } from "@/lib/library";

const SERIES = "series-1";
const MIRROR = "https://mirror.example.test/show/s1e1.mp4";

const pilot = makeEpisode(1, 1, "Pilot");
const second = makeEpisode(1, 2, "Second");
// The same episode from another provider. It becomes the pilot's second source.
const pilotMirror = makeEpisode(1, 1, "Pilot", { id: "s1e1-mirror", url: MIRROR });
const comeback = makeEpisode(2, 1, "Comeback");
const bonus = makeEpisode(0, 0, "", {
	id: "bonus",
	name: "Show Bonus Clip",
	url: "https://cdn.example.test/show/bonus.mkv",
	season: undefined,
	episode: undefined,
});
const episodes = [second, pilot, pilotMirror, comeback, bonus];
const mergedPilot: Channel = { ...pilot, sources: [MIRROR] };

const showOmdb = makeOmdb({
	title: "Show",
	genre: "Drama",
	runtime: "49 min",
	director: "Jane Doe",
	plot: "A family runs a hotel by the sea.",
	posterUrl: "https://img.example.test/show.jpg",
});

type Props = ComponentProps<typeof SeriesDetailModal>;

const renderModal = (props: Partial<Props> = {}, client = createTestQueryClient()) => {
	const all: Props = {
		showTitle: "Show",
		episodes,
		seriesChannelId: SERIES,
		onClose: vi.fn(),
		onPlay: vi.fn(),
		...props,
	};
	const ui = (p: Props) => (
		<MemoryRouter>
			<SeriesDetailModal {...p} />
		</MemoryRouter>
	);
	const result = render(ui(all), { wrapper: wrapperFor(client) });
	return {
		...result,
		...all,
		rerenderWith: (more: Partial<Props>) => result.rerender(ui({ ...all, ...more })),
	};
};

/** Waits until the OMDb and Whatson lookups have settled. */
const loaded = async () => {
	await waitFor(() => expect(screen.queryByText("Loading info…")).toBeNull());
	await act(async () => {});
};

/** A download of `ep` that finished just now. */
const epDownload = (ep: Channel, status: DownloadRecord["status"]) =>
	makeDownload({
		id: `dl-${ep.id}`,
		channelId: ep.id,
		title: ep.name,
		kind: "episode",
		seriesChannelId: SERIES,
		status,
		destPath: `/downloads/${ep.id}.mkv`,
		finishedAt: Math.floor(Date.now() / 1000),
	});

const withDownloads = (...records: DownloadRecord[]) => {
	downloads.bySeries = new Map([[SERIES, records]]);
};

/** The header row. The close button sits there in a group with the heart. */
const header = () =>
	screen.getByRole("button", { name: "Close" }).parentElement!.parentElement as HTMLElement;

/** The row around an episode button, which also holds its download button. */
const rowOf = (text: string) =>
	screen.getByText(text).closest("button")!.parentElement as HTMLElement;

const open = (text: string) => fireEvent.click(screen.getByText(text).closest("button")!);

const seasons = () => screen.getByRole("group", { name: "Seasons" });
const seasonChip = (name: string) =>
	within(seasons()).getByRole("button", { name: new RegExp(`^${name}`) });
const openSeason = (name: string) => fireEvent.click(seasonChip(name));
/** The buttons for the whole show, under the main one. */
const showButtons = () =>
	screen.getAllByRole("button", { name: /^Mark as (not )?watched$/ })[0].parentElement!;

const back = (label: string) => fireEvent.click(screen.getByRole("button", { name: label }));

const confirmIn = (label: string) =>
	fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: label }));

/** The ids sent in the one call to `fn`, sorted, since their order doesn't matter. */
const idsSentTo = (fn: typeof tauri.stopDownloads) => {
	expect(fn).toHaveBeenCalledTimes(1);
	return [...fn.mock.calls[0][0]].sort();
};

describe("SeriesDetailModal", () => {
	beforeEach(() => {
		rememberHasOmdbKey(null);
		tauri.getOmdbApiKey.mockResolvedValue("saved-key");
		tauri.fetchOmdbData.mockResolvedValue(showOmdb);
		tauri.fetchWhatsonData.mockResolvedValue(null);
		tauri.enqueueEpisodeDownload.mockResolvedValue("new");
		tauri.enqueueEpisodesBatch.mockResolvedValue([]);
		tauri.stopDownload.mockResolvedValue();
		tauri.stopDownloads.mockResolvedValue();
		tauri.removeDownload.mockResolvedValue();
		tauri.removeDownloads.mockResolvedValue();
		tauri.cacheSeriesEpisodes.mockResolvedValue();
		tauri.setDownloadKeep.mockResolvedValue();
		tauri.getPlaybackPositions.mockResolvedValue([]);
		tauri.setWatched.mockResolvedValue();
		downloads.bySeries = new Map();
		downloads.retentionDays = null;
	});

	afterEach(() => {
		cleanup();
		vi.useRealTimers();
		vi.clearAllMocks();
	});

	describe("show details", () => {
		it("shows the show's OMDb details and how many seasons and episodes it has", async () => {
			const { container } = renderModal();
			await loaded();
			expect(tauri.fetchOmdbData).toHaveBeenCalledExactlyOnceWith("s1e2", "Show", "series");
			expect(tauri.fetchWhatsonData).toHaveBeenCalledExactlyOnceWith("tt1727587", "show");
			expect(screen.getByText("(2010)")).toBeInTheDocument();
			expect(screen.getByText("PG-13")).toBeInTheDocument();
			expect(screen.getByText("7.4")).toBeInTheDocument();
			// The pilot from two providers counts once.
			expect(
				screen.getByText("Drama · 49 min/ep · 3 seasons, 4 episodes")
			).toBeInTheDocument();
			expect(screen.getByText("Created by: Jane Doe")).toBeInTheDocument();
			expect(screen.getByText("Cast: Halina Reijn, Thom Hoffman")).toBeInTheDocument();
			expect(screen.getByText("A family runs a hotel by the sea.")).toBeInTheDocument();
			expect(container.querySelector("img")).toHaveAttribute(
				"src",
				"https://img.example.test/show.jpg"
			);
		});

		it("counts a single season and episode in the singular", async () => {
			renderModal({ episodes: [pilot] });
			await loaded();
			expect(screen.getByText(/1 season, 1 episode$/)).toBeInTheDocument();
			// One season has nothing to pick, and the show's own button downloads it.
			expect(screen.queryByRole("group", { name: "Seasons" })).toBeNull();
			expect(screen.queryByRole("button", { name: /Season 1/ })).toBeNull();
		});

		it("shows a loading line and no plot until OMDb answers", async () => {
			tauri.fetchOmdbData.mockReturnValue(new Promise(() => {}));
			renderModal();
			await act(async () => {});
			expect(screen.getByText("Loading info…")).toBeInTheDocument();
			expect(screen.queryByText("A family runs a hotel by the sea.")).toBeNull();
		});

		it("prefers Whatson's poster, rating and tagline", async () => {
			tauri.fetchOmdbData.mockResolvedValue({ ...showOmdb, plot: "N/A" });
			tauri.fetchWhatsonData.mockResolvedValue({
				image: "https://img.example.test/show-wide.jpg",
				certification: "TV-14",
				tagline: "Check in. Never leave.",
			});
			const { container } = renderModal();
			expect(await screen.findByText("TV-14")).toBeInTheDocument();
			expect(screen.queryByText("PG-13")).toBeNull();
			expect(screen.getByText("Check in. Never leave.")).toBeInTheDocument();
			expect(container.querySelector("img")).toHaveAttribute(
				"src",
				"https://img.example.test/show-wide.jpg"
			);
		});

		it("leaves out N/A fields, shortens a long cast and falls back to the episode logo", async () => {
			const actors =
				"Halina Reijn, Thom Hoffman, Jan Kuijpers, Ton Kortooms, Cord Bothmann, Pierre Chevalier";
			tauri.fetchOmdbData.mockResolvedValue(
				makeOmdb({
					year: "N/A",
					rated: "N/A",
					genre: "N/A",
					director: "N/A",
					plot: "N/A",
					posterUrl: "N/A",
					runtime: "49 min",
					actors,
				})
			);
			const { container } = renderModal({
				episodes: [{ ...pilot, logoUrl: "https://img.example.test/show-logo.png" }],
			});
			await loaded();
			expect(container.textContent).not.toContain("N/A");
			expect(screen.getByText("49 min/ep · 1 season, 1 episode")).toBeInTheDocument();
			expect(screen.queryByText(/Created by:/)).toBeNull();
			expect(screen.getByText(`Cast: ${actors.slice(0, 57)}...`)).toBeInTheDocument();
			expect(container.querySelector("img")).toHaveAttribute(
				"src",
				"https://img.example.test/show-logo.png"
			);
		});

		it("still shows the OMDb details when Whatson fails", async () => {
			tauri.fetchWhatsonData.mockRejectedValue(new Error("offline"));
			renderModal();
			await loaded();
			expect(tauri.fetchWhatsonData).toHaveBeenCalled();
			expect(screen.getByText(/^Drama · 49 min\/ep/)).toBeInTheDocument();
		});

		it("shows the empty placeholder when OMDb fails", async () => {
			tauri.fetchOmdbData.mockRejectedValue(new Error("offline"));
			const { container } = renderModal();
			expect(await screen.findByText("Series · —")).toBeInTheDocument();
			expect(container.querySelector("img")).toBeNull();
		});

		it("uses the player's details without fetching and takes later Whatson details", async () => {
			const { rerenderWith } = renderModal({ prefetchedOmdbData: showOmdb });
			await act(async () => {});
			expect(tauri.fetchOmdbData).not.toHaveBeenCalled();
			expect(screen.getByText("PG-13")).toBeInTheDocument();

			rerenderWith({
				prefetchedOmdbData: showOmdb,
				prefetchedWhatsonData: { certification: "TV-MA" },
			});
			expect(screen.getByText("TV-MA")).toBeInTheDocument();
			expect(tauri.fetchWhatsonData).not.toHaveBeenCalled();
		});

		it("says there are no episodes and looks nothing up for an empty list", async () => {
			renderModal({ episodes: [] });
			expect(await screen.findByText("Series · —")).toBeInTheDocument();
			expect(screen.getByText("No episodes found")).toBeInTheDocument();
			expect(screen.queryByText(/0 seasons/)).toBeNull();
			expect(screen.queryByRole("button", { name: /^(Play|Mark|Download)/ })).toBeNull();
			expect(tauri.fetchOmdbData).not.toHaveBeenCalled();
		});
	});

	describe("browsing", () => {
		it("lists the seasons in order, and opens on the first one with a number", async () => {
			renderModal();
			await loaded();
			const chips = within(seasons()).getAllByRole("button");
			expect(chips.map((chip) => chip.textContent)).toEqual([
				"Unknown Season1",
				"Season 12",
				"Season 21",
			]);
			expect(chips.map((chip) => chip.getAttribute("aria-pressed"))).toEqual([
				"false",
				"true",
				"false",
			]);
			expect(screen.getByText("Pilot")).toBeInTheDocument();
			openSeason("Season 2");
			expect(seasonChip("Season 2")).toHaveAttribute("aria-pressed", "true");
			expect(screen.getByText("Comeback")).toBeInTheDocument();
			expect(screen.queryByText("Pilot")).toBeNull();
		});

		it("lists a season's episodes in order and plays the one clicked", async () => {
			const { onPlay } = renderModal();
			await loaded();
			expect(
				rowOf("Pilot").compareDocumentPosition(rowOf("Second")) &
					Node.DOCUMENT_POSITION_FOLLOWING
			).toBeTruthy();
			expect(within(rowOf("Pilot")).getByText("1")).toBeInTheDocument();
			expect(screen.queryByText("No episodes found")).toBeNull();
			expect(within(rowOf("Second")).getByText("2")).toBeInTheDocument();
			expect(
				within(rowOf("Pilot")).getByRole("button", { name: "Choose from 2 sources" })
			).toHaveTextContent("2sources");
			expect(within(rowOf("Second")).queryByRole("button", { name: /sources/ })).toBeNull();

			open("Second");
			expect(onPlay).toHaveBeenCalledExactlyOnceWith(second, false);
		});

		it("calls an episode without a title by its number, and shows ? without one", async () => {
			renderModal({ episodes: [makeEpisode(1, 3, ""), bonus] });
			await loaded();
			expect(screen.getByText("Episode 3")).toBeInTheDocument();
			openSeason("Unknown Season");
			expect(within(rowOf("Show Bonus Clip")).getByText("?")).toBeInTheDocument();
		});

		it("lists an episode's sources and plays the one picked", async () => {
			const { onPlay } = renderModal({ currentUrl: MIRROR });
			await loaded();
			openSeason("Season 1");
			fireEvent.click(screen.getByRole("button", { name: "Choose from 2 sources" }));

			expect(screen.getByRole("button", { name: "Season 1" })).toBeInTheDocument();
			expect(screen.getByText("Pilot")).toBeInTheDocument();
			expect(screen.getByText("Choose a source to play")).toBeInTheDocument();
			const first = screen.getByText("Source 1").closest("button") as HTMLElement;
			const mirror = screen.getByText("Source 2").closest("button") as HTMLElement;
			expect(first).toHaveTextContent("Default · cdn.example.test · MKV");
			expect(mirror).toHaveTextContent("Playing · mirror.example.test · MP4");

			fireEvent.click(mirror);
			expect(onPlay).toHaveBeenCalledExactlyOnceWith(
				{
					...mergedPilot,
					url: MIRROR,
					sourceList: [pilot.url, MIRROR],
				},
				false
			);
		});

		it("plays the episode as it is from its default source", async () => {
			const { onPlay } = renderModal();
			await loaded();
			openSeason("Season 1");
			fireEvent.click(screen.getByRole("button", { name: "Choose from 2 sources" }));
			const first = screen.getByText("Source 1").closest("button") as HTMLElement;
			expect(first).not.toHaveTextContent("Playing");
			fireEvent.click(first);
			expect(onPlay).toHaveBeenCalledExactlyOnceWith(mergedPilot, false);
		});

		it("steps back from the sources to the season", async () => {
			renderModal();
			await loaded();
			fireEvent.click(screen.getByRole("button", { name: "Choose from 2 sources" }));
			expect(screen.queryByRole("group", { name: "Seasons" })).toBeNull();
			expect(screen.queryByText("Second")).toBeNull();
			back("Season 1");
			expect(screen.getByText("Second")).toBeInTheDocument();
			expect(seasonChip("Season 1")).toHaveAttribute("aria-pressed", "true");
		});

		it("leads back to the unknown season from its episode's sources", async () => {
			renderModal({ episodes: [{ ...bonus, sources: [MIRROR] }] });
			await loaded();
			fireEvent.click(screen.getByRole("button", { name: "Choose from 2 sources" }));
			back("Unknown Season");
			expect(screen.getByText("Show Bonus Clip")).toBeInTheDocument();
		});

		it("goes back to the first season when the open one goes away", async () => {
			const { rerenderWith } = renderModal();
			await loaded();
			openSeason("Season 2");
			rerenderWith({ episodes: [second, pilot] });
			expect(screen.getByText("Second")).toBeInTheDocument();
		});
	});

	describe("the main button", () => {
		it("plays a new show from its first episode", async () => {
			const { onPlay } = renderModal();
			await loaded();
			fireEvent.click(screen.getByRole("button", { name: "Play S1 E1" }));
			expect(onPlay).toHaveBeenCalledExactlyOnceWith(mergedPilot, false);
		});

		it("has no number to say for an episode without one", async () => {
			renderModal({ episodes: [bonus] });
			await loaded();
			expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
			for (const half of [
				{ ...pilot, season: undefined },
				{ ...pilot, episode: undefined },
			]) {
				cleanup();
				renderModal({ episodes: [half] });
				await loaded();
				expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
			}
		});

		it("isn't there in the player, which opens on what plays", async () => {
			renderModal({ currentUrl: comeback.url });
			await loaded();
			expect(screen.queryByRole("button", { name: /^(Play|Resume)/ })).toBeNull();
			expect(seasonChip("Season 2")).toHaveAttribute("aria-pressed", "true");
			expect(rowOf("Comeback")).toHaveAttribute("data-next");
			openSeason("Season 1");
			expect(rowOf("Pilot")).not.toHaveAttribute("data-next");
			// Also when it plays from another source than its first.
			cleanup();
			renderModal({
				episodes: [pilot, { ...comeback, sources: [MIRROR] }],
				currentUrl: MIRROR,
			});
			await loaded();
			expect(seasonChip("Season 2")).toHaveAttribute("aria-pressed", "true");
		});
	});

	describe("favorites", () => {
		it("unstars the series card the list shows, from any step", async () => {
			tauri.toggleFavorite.mockResolvedValue(false);
			const client = createTestQueryClient();
			const card = makeChannel({ id: SERIES, contentType: "series", isFavorite: true });
			client.setQueryData(channelsQuery().queryKey, [card, ...episodes]);
			renderModal({}, client);
			await loaded();
			expect(
				within(header()).getByRole("button", { name: "Remove from favorites" })
			).toBeInTheDocument();
			openSeason("Season 1");
			fireEvent.click(
				within(header()).getByRole("button", { name: "Remove from favorites" })
			);
			expect(
				await within(header()).findByRole("button", { name: "Add to favorites" })
			).toBeInTheDocument();
			expect(tauri.toggleFavorite).toHaveBeenCalledExactlyOnceWith(SERIES);
		});
	});

	describe("downloads", () => {
		it("downloads the series' missing episodes from the show's button after saving the list", async () => {
			withDownloads(epDownload(pilot, "completed"));
			renderModal();
			await loaded();
			fireEvent.click(
				within(showButtons()).getByRole("button", { name: "Partially downloaded" })
			);
			expect(tauri.cacheSeriesEpisodes).toHaveBeenCalledExactlyOnceWith(SERIES, episodes);
			expect(tauri.enqueueEpisodesBatch).toHaveBeenCalledExactlyOnceWith(
				[second, comeback, bonus],
				SERIES,
				"Show",
				null
			);
			expect(tauri.cacheSeriesEpisodes.mock.invocationCallOrder[0]).toBeLessThan(
				tauri.enqueueEpisodesBatch.mock.invocationCallOrder[0]
			);
		});

		it("says whether the audio is for one episode or several", async () => {
			const two = [pilot, second];
			withDownloads(epDownload(pilot, "completed"));
			renderModal({ episodes: two });
			await loaded();
			fireEvent.click(
				within(showButtons()).getByRole("button", { name: "Partially downloaded" })
			);
			expect(startDownload).toHaveBeenLastCalledWith(
				expect.objectContaining({ url: second.url, many: false })
			);
			cleanup();

			withDownloads();
			renderModal({ episodes: two });
			await loaded();
			fireEvent.click(within(showButtons()).getByRole("button", { name: "Download" }));
			expect(startDownload).toHaveBeenLastCalledWith(expect.objectContaining({ many: true }));
		});

		it("says which audio an episode has in place of the one chosen", async () => {
			withDownloads({
				...epDownload(second, "completed"),
				missingAudio: { wanted: "nld", kept: "eng" },
			});
			renderModal();
			await loaded();
			openSeason("Season 1");
			const note = "No Dutch audio, kept English";
			expect(within(rowOf("Second")).getByText(note)).toBeInTheDocument();
			expect(within(rowOf("Pilot")).queryByText(note)).toBeNull();
		});

		it("downloads nine episodes without asking", async () => {
			const nine = Array.from({ length: 9 }, (_, i) =>
				makeEpisode(1, i + 1, `Part ${i + 1}`)
			);
			renderModal({ episodes: nine });
			await loaded();

			fireEvent.click(within(showButtons()).getByRole("button", { name: "Download" }));
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(tauri.enqueueEpisodesBatch).toHaveBeenCalledExactlyOnceWith(
				nine,
				SERIES,
				"Show",
				null
			);
		});

		it("asks before downloading ten or more episodes", async () => {
			const many = Array.from({ length: 10 }, (_, i) =>
				makeEpisode(1, i + 1, `Part ${i + 1}`)
			);
			renderModal({ episodes: many });
			await loaded();

			fireEvent.click(within(showButtons()).getByRole("button", { name: "Download" }));
			expect(screen.getByRole("dialog", { name: "Download episodes?" })).toHaveTextContent(
				"Download 10 episodes? This may use significant disk space and bandwidth."
			);
			confirmIn("Cancel");
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(tauri.enqueueEpisodesBatch).not.toHaveBeenCalled();

			fireEvent.click(within(showButtons()).getByRole("button", { name: "Download" }));
			confirmIn("Download");
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(tauri.cacheSeriesEpisodes).toHaveBeenCalledExactlyOnceWith(SERIES, many);
			expect(tauri.enqueueEpisodesBatch).toHaveBeenCalledExactlyOnceWith(
				many,
				SERIES,
				"Show",
				null
			);
		});

		it("downloads one season's episodes beside the seasons and stays on the list", async () => {
			renderModal();
			await loaded();
			openSeason("Season 2");
			fireEvent.click(screen.getByRole("button", { name: "Download Season 2" }));
			expect(tauri.enqueueEpisodesBatch).toHaveBeenCalledExactlyOnceWith(
				[comeback],
				SERIES,
				"Show",
				null
			);
			expect(screen.getByText("Comeback")).toBeInTheDocument();
		});

		it("stops the series' running downloads from the show's button", async () => {
			withDownloads(epDownload(pilot, "downloading"), epDownload(second, "queued"));
			renderModal();
			await loaded();
			fireEvent.click(within(showButtons()).getByRole("button", { name: "Downloading" }));
			expect(screen.getByRole("dialog")).toHaveTextContent(
				"Stop 2 downloads? Partial files are discarded."
			);
			confirmIn("Stop");
			expect(idsSentTo(tauri.stopDownloads)).toEqual(["dl-s1e1", "dl-s1e2"]);
		});

		it("stops a season's one running download", async () => {
			withDownloads(epDownload(comeback, "downloading"));
			renderModal();
			await loaded();
			openSeason("Season 2");
			fireEvent.click(screen.getByRole("button", { name: "Downloading Season 2" }));
			expect(screen.getByRole("dialog")).toHaveTextContent(
				"Stop this download? The partial file is discarded."
			);
			confirmIn("Stop");
			expect(tauri.stopDownloads).toHaveBeenCalledExactlyOnceWith(["dl-s2e1"]);
		});

		it("removes every finished episode from the show's button", async () => {
			withDownloads(
				epDownload(pilot, "completed"),
				epDownload(second, "completed"),
				epDownload(comeback, "completed"),
				epDownload(bonus, "completed")
			);
			renderModal();
			await loaded();
			fireEvent.click(within(showButtons()).getByRole("button", { name: "Downloaded" }));
			expect(screen.getByRole("dialog")).toHaveTextContent(
				"Remove 4 episodes? This deletes the downloaded file(s)."
			);
			confirmIn("Remove");
			expect(idsSentTo(tauri.removeDownloads)).toEqual([
				"dl-bonus",
				"dl-s1e1",
				"dl-s1e2",
				"dl-s2e1",
			]);
		});

		it("removes a season's one finished episode", async () => {
			withDownloads(epDownload(comeback, "completed"));
			renderModal();
			await loaded();
			openSeason("Season 2");
			fireEvent.click(screen.getByRole("button", { name: "Downloaded Season 2" }));
			expect(screen.getByRole("dialog")).toHaveTextContent(
				"Remove 1 episode? This deletes the downloaded file(s)."
			);
			confirmIn("Remove");
			expect(tauri.removeDownloads).toHaveBeenCalledExactlyOnceWith(["dl-s2e1"]);
		});

		it("downloads a single episode without playing it", async () => {
			const { onPlay } = renderModal();
			await loaded();
			openSeason("Season 1");
			fireEvent.click(within(rowOf("Second")).getByRole("button", { name: "Download" }));
			expect(tauri.cacheSeriesEpisodes).toHaveBeenCalledExactlyOnceWith(SERIES, episodes);
			expect(tauri.enqueueEpisodeDownload).toHaveBeenCalledExactlyOnceWith(
				second,
				SERIES,
				"Show",
				null
			);
			expect(onPlay).not.toHaveBeenCalled();
		});

		it("stops one episode's download and removes another's", async () => {
			withDownloads(epDownload(pilot, "downloading"), epDownload(second, "completed"));
			renderModal();
			await loaded();
			openSeason("Season 1");

			fireEvent.click(within(rowOf("Pilot")).getByRole("button", { name: "Downloading" }));
			confirmIn("Stop");
			expect(tauri.stopDownload).toHaveBeenCalledExactlyOnceWith("dl-s1e1");

			fireEvent.click(within(rowOf("Second")).getByRole("button", { name: "Downloaded" }));
			expect(screen.getByRole("dialog")).toHaveTextContent(
				"Remove this download? This deletes the downloaded file."
			);
			confirmIn("Remove");
			expect(tauri.removeDownload).toHaveBeenCalledExactlyOnceWith("dl-s1e2");
		});

		it("retries a failed episode download", async () => {
			withDownloads(epDownload(second, "failed"));
			renderModal();
			await loaded();
			openSeason("Season 1");
			fireEvent.click(
				within(rowOf("Second")).getByRole("button", { name: "Download failed — retry" })
			);
			expect(tauri.enqueueEpisodeDownload).toHaveBeenCalledExactlyOnceWith(
				second,
				SERIES,
				"Show",
				null
			);
		});

		it("says when finished episodes get deleted and can keep one", async () => {
			downloads.retentionDays = 30;
			withDownloads(epDownload(second, "completed"));
			renderModal();
			await loaded();
			expect(
				within(header()).getByRole("button", { name: "Deletes in 30 days. Keep" })
			).toBeInTheDocument();

			openSeason("Season 1");
			fireEvent.click(
				within(rowOf("Second")).getByRole("button", { name: "Deletes in 30 days. Keep" })
			);
			expect(tauri.setDownloadKeep).toHaveBeenCalledExactlyOnceWith("dl-s1e2", true);
			expect(within(rowOf("Pilot")).queryByRole("button", { name: /Deletes/ })).toBeNull();
		});
	});

	describe("closing", () => {
		beforeEach(() => {
			vi.useFakeTimers();
		});

		const advance = (ms: number) =>
			act(() => {
				vi.advanceTimersByTime(ms);
			});

		it("closes after sliding away when the close button is clicked", () => {
			const { onClose } = renderModal({ prefetchedOmdbData: showOmdb });
			fireEvent.click(screen.getByRole("button", { name: "Close" }));
			advance(299);
			expect(onClose).not.toHaveBeenCalled();
			advance(1);
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("closes when the backdrop is clicked", () => {
			const { container, onClose } = renderModal({ prefetchedOmdbData: showOmdb });
			fireEvent.click(container.firstElementChild!.firstElementChild!);
			advance(300);
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("closes once an episode starts playing", () => {
			const { onClose } = renderModal({ prefetchedOmdbData: showOmdb });
			openSeason("Season 2");
			open("Comeback");
			advance(300);
			expect(onClose).toHaveBeenCalledTimes(1);
		});

		it("closes once a source starts playing", () => {
			const { onClose, onPlay } = renderModal({ prefetchedOmdbData: showOmdb });
			openSeason("Season 1");
			fireEvent.click(screen.getByRole("button", { name: "Choose from 2 sources" }));
			open("Source 2");
			expect(onPlay).toHaveBeenCalledTimes(1);
			advance(300);
			expect(onClose).toHaveBeenCalledTimes(1);
		});
	});

	describe("what's been watched", () => {
		const place = (episode: string, position: number, finished = false): PlaybackPosition => ({
			contentKey: `series:show:${episode}`,
			positionSeconds: position,
			durationSeconds: 3000,
			updatedAt: 1,
			finished,
		});

		it("counts a season's watched episodes, with a check once it's all of them", async () => {
			tauri.getPlaybackPositions.mockResolvedValue([
				place("s1e1", 3000, true),
				place("s2e1", 3000, true),
			]);
			renderModal();
			await loaded();
			expect(seasonChip("Season 1")).toHaveTextContent("Season 11 of 2");
			expect(within(seasonChip("Season 1")).queryByLabelText("Watched")).toBeNull();
			expect(seasonChip("Season 2")).toHaveTextContent(/^Season 2$/);
			expect(within(seasonChip("Season 2")).getByLabelText("Watched")).toBeInTheDocument();
			expect(seasonChip("Unknown Season")).toHaveTextContent("Unknown Season1");
		});

		describe("a show that's started", () => {
			// Loaded by the page the drawer opens on.
			const client = () => {
				const made = createTestQueryClient();
				const places = [place("s1e1", 3000, true), place("s1e2", 3000, true)];
				places.push({ ...place("s2e1", 750), updatedAt: 2 });
				tauri.getPlaybackPositions.mockResolvedValue(places);
				made.setQueryData(playbackPositionsQuery().queryKey, places);
				return made;
			};

			it("opens on the episode to go on with, which the main button resumes", async () => {
				const { onPlay } = renderModal({}, client());
				await loaded();
				expect(seasonChip("Season 2")).toHaveAttribute("aria-pressed", "true");
				expect(rowOf("Comeback")).toHaveAttribute("data-next", "true");
				const main = screen.getByRole("button", { name: "Resume S2 E138 min left" });
				expect(main.querySelector<HTMLElement>("[style]")?.style.width).toBe("25%");
				fireEvent.click(main);
				expect(onPlay).toHaveBeenCalledExactlyOnceWith(comeback, true);
			});

			it("stays on its season as the marks change", async () => {
				const made = client();
				renderModal({}, made);
				await loaded();
				await act(async () => {
					made.setQueryData(playbackPositionsQuery().queryKey, []);
					await new Promise((done) => setTimeout(done, 0));
				});
				expect(screen.getByRole("button", { name: "Play S1 E1" })).toBeInTheDocument();
				expect(screen.getByText("Comeback")).toBeInTheDocument();
			});

			it("scrolls a long season to that episode", async () => {
				vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(900);
				vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
				renderModal({}, client());
				await loaded();
				expect(rowOf("Comeback").parentElement!.scrollTop).toBe(800);
				vi.restoreAllMocks();
			});
		});

		it("marks the whole show, and takes the marks off", async () => {
			renderModal();
			await loaded();
			const all = [
				"series:show bonus clip",
				"series:show:s1e1",
				"series:show:s1e2",
				"series:show:s2e1",
			];
			const [mark] = screen.getAllByRole("button", { name: "Mark as watched" });
			tauri.getPlaybackPositions.mockResolvedValue(
				["s1e1", "s1e2", "s2e1"].map((ep) => place(ep, 3000, true))
			);
			await act(async () => void fireEvent.click(mark));
			expect([...tauri.setWatched.mock.lastCall![0]].sort()).toEqual(all);
			expect(tauri.setWatched.mock.lastCall![1]).toBe(true);
		});

		it("goes on inside a season, and takes every mark off", async () => {
			tauri.getPlaybackPositions.mockResolvedValue([place("s1e1", 3000, true)]);
			renderModal({ episodes: [pilot, second] });
			await loaded();
			expect(await screen.findByRole("button", { name: "Play S1 E2" })).toBeInTheDocument();
			const [all] = screen.getAllByRole("button", { name: "Mark as watched" });
			expect(all).toHaveTextContent(/^Mark as watched$/);
			tauri.getPlaybackPositions.mockResolvedValue([
				place("s1e1", 3000, true),
				place("s1e2", 3000, true),
			]);
			await act(async () => void fireEvent.click(all));
			const [off] = screen.getAllByRole("button", { name: "Mark as not watched" });
			expect(off).toHaveTextContent(/^Mark as not watched$/);
			await act(async () => void fireEvent.click(off));
			expect(tauri.setWatched).toHaveBeenLastCalledWith(
				["series:show:s1e1", "series:show:s1e2"],
				false
			);
		});

		it("has a menu for an episode, which marks the ones before it too", async () => {
			const { onPlay } = renderModal();
			await loaded();
			fireEvent.contextMenu(rowOf("Second"), { clientX: 5, clientY: 5 });
			const menu = within(screen.getByRole("dialog", { name: "Second" }));
			await act(
				async () =>
					void fireEvent.click(
						menu.getByRole("button", { name: "Mark 1 to 2 as watched" })
					)
			);
			expect(tauri.setWatched).toHaveBeenLastCalledWith(
				["series:show:s1e1", "series:show:s1e2"],
				true
			);
			expect(screen.queryByRole("dialog", { name: "Second" })).toBeNull();

			fireEvent.contextMenu(rowOf("Pilot"), { clientX: 5, clientY: 5 });
			const first = within(screen.getByRole("dialog", { name: "Pilot" }));
			expect(first.queryByRole("button", { name: /^Mark 1 to/ })).toBeNull();
			await act(
				async () =>
					void fireEvent.click(first.getByRole("button", { name: "Mark as watched" }))
			);
			expect(tauri.setWatched).toHaveBeenLastCalledWith(["series:show:s1e1"], true);
			fireEvent.contextMenu(rowOf("Second"), { clientX: 5, clientY: 5 });
			await act(
				async () =>
					void fireEvent.click(
						within(screen.getByRole("dialog", { name: "Second" })).getByRole("button", {
							name: "Play",
						})
					)
			);
			expect(onPlay).toHaveBeenCalledExactlyOnceWith(second, false);
		});

		it("shows how far an episode is, and marks it on a click", async () => {
			tauri.getPlaybackPositions.mockResolvedValue([
				place("s1e1", 3000, true),
				place("s1e2", 1500),
			]);
			const { onPlay } = renderModal();
			await loaded();
			openSeason("Season 1");
			expect(screen.getByText("Pilot")).toHaveClass("text-muted-foreground");
			expect(rowOf("Pilot")).not.toHaveTextContent("left");
			expect(screen.getByText("Second")).not.toHaveClass("text-muted-foreground");
			expect(rowOf("Second")).toHaveTextContent("25 min left");

			const press = (title: string, name: string) =>
				act(
					async () =>
						void fireEvent.click(within(rowOf(title)).getByRole("button", { name }))
				);
			await press("Pilot", "Mark as not watched");
			expect(tauri.setWatched).toHaveBeenLastCalledWith(["series:show:s1e1"], false);
			await press("Second", "Mark as watched");
			expect(tauri.setWatched).toHaveBeenLastCalledWith(["series:show:s1e2"], true);
			expect(onPlay).not.toHaveBeenCalled();
		});

		it("logs a mark that couldn't be saved", async () => {
			const logged = vi.spyOn(console, "error").mockImplementation(() => {});
			const failure = new Error("locked");
			tauri.setWatched.mockRejectedValue(failure);
			renderModal();
			await loaded();
			openSeason("Season 2");
			await act(
				async () =>
					void fireEvent.click(
						within(rowOf("Comeback")).getByRole("button", { name: "Mark as watched" })
					)
			);
			expect(logged).toHaveBeenCalledExactlyOnceWith(failure);
			await act(
				async () =>
					void fireEvent.click(
						screen.getAllByRole("button", { name: "Mark as watched" })[0]
					)
			);
			expect(logged).toHaveBeenCalledTimes(2);
			expect(logged).toHaveBeenCalledWith(failure);
			logged.mockRestore();
		});

		it("only shows the marks of another device's library", async () => {
			tauri.remoteLibrary.mockImplementation(async (_link, call: { name: string }) =>
				call.name === "playbackPositions" ? [place("s1e1", 3000, true)] : null
			);
			const Query = wrapperFor();
			render(
				<Query>
					<MemoryRouter>
						<LibraryProvider value={{ source: remoteSource(4) }}>
							<SeriesDetailModal
								showTitle="Show"
								episodes={episodes}
								seriesChannelId={SERIES}
								onClose={vi.fn()}
								onPlay={vi.fn()}
							/>
						</LibraryProvider>
					</MemoryRouter>
				</Query>
			);
			await act(async () => {});
			openSeason("Season 1");
			expect(within(rowOf("Pilot")).getByLabelText("Watched")).toBeInTheDocument();
			expect(within(rowOf("Second")).queryByLabelText("Watched")).toBeNull();
			expect(screen.queryByRole("button", { name: /as (not )?watched/ })).toBeNull();
		});
	});
});
