// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import type { Channel, DownloadRecord, EpgProgram } from "@/lib/types";
import { nowSeconds } from "@/lib/date";
import type { WatchMark } from "@/lib/watched";
import { makeChannel, makeDownload } from "@/test/channel-fixtures";
import { makeMovieDownload, makeEpisode, makeMovie } from "@/test/detail-fixtures";

const tauri = vi.hoisted(() => ({
	enqueueMovieDownload: vi.fn<(id: string) => Promise<string>>(),
	stopDownload: vi.fn<(id: string) => Promise<void>>(),
	stopDownloads: vi.fn<(ids: string[]) => Promise<void>>(),
	removeDownload: vi.fn<(id: string) => Promise<void>>(),
}));

vi.mock("@/lib/tauri", () => tauri);

const downloads = vi.hoisted(() => ({
	byChannel: new Map<string, DownloadRecord>(),
	bySeries: new Map<string, DownloadRecord[]>(),
}));

vi.mock("@/hooks/useDownloads", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/hooks/useDownloads")>()),
	useDownloads: () => downloads,
}));

import { ChannelCard } from "./ChannelCard";

const channel: Channel = {
	id: "ch1",
	name: "News 24",
	url: "http://example.test/news.ts",
	groupTitle: "News",
	isFavorite: false,
	contentType: "live",
	sources: [],
};

const now = nowSeconds();
const programme = (title: string, start: number, end: number): EpgProgram => ({
	channelId: "news24",
	title,
	startTime: now + start,
	endTime: now + end,
});

describe("ChannelCard compact variant", () => {
	afterEach(cleanup);

	it("shows the programme on now and not the ones around it", () => {
		render(
			<ChannelCard
				channel={channel}
				onPlay={vi.fn()}
				variant="compact"
				epgPrograms={[
					programme("Morning Show", -7200, -1800),
					programme("Midday Report", -1800, 1800),
					programme("Evening News", 1800, 5400),
				]}
			/>
		);
		expect(screen.getByText("Midday Report")).toBeDefined();
		expect(screen.queryByText("Morning Show")).toBeNull();
		expect(screen.queryByText("Evening News")).toBeNull();
	});

	it("shows the group when there's no guide data", () => {
		render(<ChannelCard channel={channel} onPlay={vi.fn()} variant="compact" />);
		expect(screen.getByText("News")).toBeDefined();
	});

	it("toggles the favorite without starting playback", () => {
		const onPlay = vi.fn();
		const onToggleFavorite = vi.fn();
		render(
			<ChannelCard
				channel={channel}
				onPlay={onPlay}
				variant="compact"
				onToggleFavorite={onToggleFavorite}
			/>
		);
		fireEvent.click(screen.getByLabelText("Add to favorites"));
		expect(onToggleFavorite).toHaveBeenCalledWith(channel);
		expect(onPlay).not.toHaveBeenCalled();

		fireEvent.click(screen.getByText("News 24"));
		expect(onPlay).toHaveBeenCalledWith(channel);
	});

	it("keeps the play and favorite buttons apart for VoiceOver", () => {
		render(
			<ChannelCard
				channel={channel}
				onPlay={vi.fn()}
				variant="compact"
				onToggleFavorite={vi.fn()}
			/>
		);
		const play = screen.getByRole("button", { name: /News 24/ });
		const favorite = screen.getByRole("button", { name: "Add to favorites" });
		expect(play.contains(favorite)).toBe(false);
		expect(favorite.contains(play)).toBe(false);
	});
});

describe("ChannelCard poster variant", () => {
	beforeEach(() => {
		downloads.byChannel = new Map();
		downloads.bySeries = new Map();
		tauri.enqueueMovieDownload.mockResolvedValue("dl1");
		tauri.stopDownload.mockResolvedValue();
		tauri.stopDownloads.mockResolvedValue();
		tauri.removeDownload.mockResolvedValue();
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	const movie: Channel = { ...channel, id: "mv1", name: "The Film", contentType: "movie" };

	it("keeps the favorite button out of the play button", () => {
		render(
			<ChannelCard
				channel={movie}
				onPlay={vi.fn()}
				variant="poster"
				onToggleFavorite={vi.fn()}
			/>
		);
		const play = screen.getByRole("button", { name: /The Film/ });
		const favorite = screen.getByRole("button", { name: "Add to favorites" });
		expect(favorite.tagName).toBe("BUTTON");
		expect(play.contains(favorite)).toBe(false);
	});

	it("toggles the favorite without starting playback", () => {
		const onPlay = vi.fn();
		const onToggleFavorite = vi.fn();
		render(
			<ChannelCard
				channel={movie}
				onPlay={onPlay}
				variant="poster"
				onToggleFavorite={onToggleFavorite}
			/>
		);
		fireEvent.click(screen.getByRole("button", { name: "Add to favorites" }));
		expect(onToggleFavorite).toHaveBeenCalledWith(movie);
		expect(onPlay).not.toHaveBeenCalled();
	});

	const withDownload = (overrides: Partial<DownloadRecord>) => {
		downloads.byChannel = new Map([["mv1", makeMovieDownload(overrides)]]);
	};

	/** The bar along the poster's bottom edge that fills as a download runs. */
	/** The fill of the poster's download bar, or null when there's no bar. */
	const progressBar = () =>
		(screen.queryByRole("progressbar", { name: "Downloading Sintel" })?.firstElementChild ??
			null) as HTMLElement | null;

	const confirmIn = (label: string) =>
		fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: label }));

	it("starts a movie download without playing it", () => {
		const onPlay = vi.fn();
		render(<ChannelCard channel={makeMovie()} onPlay={onPlay} variant="poster" />);
		fireEvent.click(screen.getByRole("button", { name: "Download" }));
		expect(tauri.enqueueMovieDownload).toHaveBeenCalledExactlyOnceWith("mv1", null);
		expect(onPlay).not.toHaveBeenCalled();
	});

	it("shows how far a download has got and stops it after asking", () => {
		withDownload({ status: "downloading", totalBytes: 1000, downloadedBytes: 250 });
		render(<ChannelCard channel={makeMovie()} onPlay={vi.fn()} variant="poster" />);
		expect(progressBar()).toHaveStyle({ width: "25%" });

		fireEvent.click(screen.getByRole("button", { name: "Downloading" }));
		confirmIn("Stop");
		expect(tauri.stopDownload).toHaveBeenCalledExactlyOnceWith("dl1");
	});

	it("keeps the progress bar empty while queued and full past the size", () => {
		withDownload({ status: "queued", totalBytes: null, downloadedBytes: 0 });
		const { rerender } = render(
			<ChannelCard channel={makeMovie()} onPlay={vi.fn()} variant="poster" />
		);
		expect(progressBar()).toHaveStyle({ width: "0%" });

		withDownload({ status: "downloading", totalBytes: 1000, downloadedBytes: 1500 });
		rerender(<ChannelCard channel={makeMovie()} onPlay={vi.fn()} variant="poster" />);
		expect(progressBar()).toHaveStyle({ width: "100%" });
	});

	it("keeps the progress bar outside the play button for screen readers", () => {
		withDownload({ status: "downloading", totalBytes: 1000, downloadedBytes: 250 });
		render(<ChannelCard channel={makeMovie()} onPlay={vi.fn()} variant="poster" />);
		const bar = screen.getByRole("progressbar", { name: "Downloading Sintel" });
		expect(bar.closest("button")).toBeNull();
	});

	it("removes a finished download after asking", () => {
		withDownload({ status: "completed" });
		render(<ChannelCard channel={makeMovie()} onPlay={vi.fn()} variant="poster" />);
		expect(progressBar()).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Downloaded" }));
		confirmIn("Remove");
		expect(tauri.removeDownload).toHaveBeenCalledExactlyOnceWith("dl1");
	});

	it("retries a failed download", () => {
		withDownload({ status: "failed" });
		render(<ChannelCard channel={makeMovie()} onPlay={vi.fn()} variant="poster" />);
		fireEvent.click(screen.getByRole("button", { name: "Download failed — retry" }));
		expect(tauri.enqueueMovieDownload).toHaveBeenCalledExactlyOnceWith("mv1", null);
	});

	it("opens a series' page to download it, and stops the episodes that are downloading", () => {
		const series = makeChannel({ id: "series-1", name: "Show", contentType: "series" });
		const episode = makeEpisode(1, 1, "Pilot");
		const onPlay = vi.fn();
		const { rerender } = render(
			<ChannelCard channel={series} onPlay={onPlay} variant="poster" />
		);
		fireEvent.click(screen.getByRole("button", { name: "Download" }));
		expect(onPlay).toHaveBeenCalledExactlyOnceWith(series);
		expect(tauri.enqueueMovieDownload).not.toHaveBeenCalled();

		downloads.bySeries = new Map([
			[
				"series-1",
				[
					makeDownload({
						id: "dl-ep",
						channelId: episode.id,
						kind: "episode",
						seriesChannelId: "series-1",
						status: "downloading",
					}),
					makeDownload({
						id: "dl-done",
						channelId: "done",
						kind: "episode",
						seriesChannelId: "series-1",
						status: "completed",
					}),
				],
			],
		]);
		rerender(<ChannelCard channel={{ ...series }} onPlay={vi.fn()} variant="poster" />);
		fireEvent.click(screen.getByRole("button", { name: "Downloading" }));
		confirmIn("Stop");
		expect(tauri.stopDownloads).toHaveBeenCalledExactlyOnceWith(["dl-ep"]);
		expect(screen.queryByRole("progressbar")).toBeNull();

		// The card doesn't know how many episodes there are, so it never says all are done.
		downloads.bySeries = new Map([
			[
				"series-1",
				[
					makeDownload({
						id: "dl-ep",
						channelId: episode.id,
						kind: "episode",
						seriesChannelId: "series-1",
						status: "completed",
					}),
				],
			],
		]);
		rerender(<ChannelCard channel={{ ...series }} onPlay={vi.fn()} variant="poster" />);
		expect(screen.getByRole("button", { name: "Partially downloaded" })).toBeInTheDocument();
	});

	it("shows the poster and falls back to a placeholder when it fails to load", () => {
		const { container } = render(
			<ChannelCard
				channel={makeMovie({ logoUrl: "https://img.example.test/broken-poster.jpg" })}
				onPlay={vi.fn()}
				variant="poster"
			/>
		);
		const img = container.querySelector("img") as HTMLImageElement;
		expect(img).toHaveAttribute("src", "https://img.example.test/broken-poster.jpg");
		expect(screen.queryByText("No poster")).toBeNull();

		fireEvent.error(img);
		expect(container.querySelector("img")).toBeNull();
		expect(screen.getByText("No poster")).toBeInTheDocument();
	});

	it("counts every source on the poster", () => {
		render(
			<ChannelCard
				channel={makeMovie({
					sources: [
						"https://mirror.example.test/sintel.mp4",
						"https://backup.example.test/sintel.ts",
					],
				})}
				onPlay={vi.fn()}
				variant="poster"
			/>
		);
		expect(
			within(screen.getByRole("button", { name: /Sintel/ })).getByText("3")
		).toBeInTheDocument();
	});
});

describe("ChannelCard row variant", () => {
	afterEach(cleanup);

	it("toggles the favorite without starting playback", () => {
		const onPlay = vi.fn();
		const onToggleFavorite = vi.fn();
		render(
			<ChannelCard channel={channel} onPlay={onPlay} onToggleFavorite={onToggleFavorite} />
		);
		fireEvent.click(screen.getByRole("button", { name: "Add to favorites" }));
		expect(onToggleFavorite).toHaveBeenCalledWith(channel);
		expect(onPlay).not.toHaveBeenCalled();
	});

	it("plays the channel once from its button", () => {
		const onPlay = vi.fn();
		render(<ChannelCard channel={channel} onPlay={onPlay} onToggleFavorite={vi.fn()} />);
		fireEvent.click(screen.getByRole("button", { name: /News 24/ }));
		expect(onPlay).toHaveBeenCalledExactlyOnceWith(channel);
	});

	it("plays the channel from a click on the timeline", () => {
		const onPlay = vi.fn();
		render(<ChannelCard channel={channel} onPlay={onPlay} onToggleFavorite={vi.fn()} />);
		fireEvent.click(screen.getByText("no epg"));
		expect(onPlay).toHaveBeenCalledWith(channel);
	});

	it("leaves an empty timeline blank while the guide loads", () => {
		const { rerender } = render(
			<ChannelCard channel={channel} onPlay={vi.fn()} guidePending />
		);
		expect(screen.queryByText("no epg")).toBeNull();

		rerender(<ChannelCard channel={channel} onPlay={vi.fn()} guidePending={false} />);
		expect(screen.getByText("no epg")).toBeInTheDocument();
	});

	it("keeps the play and favorite buttons apart for screen readers", () => {
		render(<ChannelCard channel={channel} onPlay={vi.fn()} onToggleFavorite={vi.fn()} />);
		const play = screen.getByRole("button", { name: /News 24/ });
		const favorite = screen.getByRole("button", { name: "Add to favorites" });
		expect(play.tagName).toBe("BUTTON");
		expect(play.contains(favorite)).toBe(false);
		expect(favorite.contains(play)).toBe(false);
		expect(screen.getAllByRole("button")).toHaveLength(2);
	});

	it("draws the guide timeline and plays the channel from a click on a programme", () => {
		const onPlay = vi.fn();
		render(
			<ChannelCard
				channel={channel}
				onPlay={onPlay}
				epgPrograms={[programme("Midday Report", -1800, 1800)]}
				windowStart={now - 3600}
				windowEnd={now + 7200}
			/>
		);
		expect(screen.queryByText("no epg")).toBeNull();
		fireEvent.click(screen.getByTitle("Midday Report"));
		expect(onPlay).toHaveBeenCalledExactlyOnceWith(channel);
	});

	describe("what's been watched", () => {
		const started: WatchMark = { done: false, at: 0, share: 0.5, left: 2520 };
		const done: WatchMark = { ...started, done: true };
		const movie = makeMovie({
			logoUrl: "http://img.example.test/a.jpg",
			sources: ["http://b"],
		});

		it("shows what's left on the poster", () => {
			const { container } = render(
				<ChannelCard channel={movie} onPlay={vi.fn()} variant="poster" mark={started} />
			);
			expect(screen.getByText("42 min left")).toBeInTheDocument();
			expect(container.querySelector("img")).not.toHaveClass("opacity-50");
			expect(screen.getByText("Sintel")).not.toHaveClass("text-foreground/55");
			// Nothing to mark it with, so the sources keep their corner.
			expect(screen.getByText("2")).toHaveClass("right-1.5");
			expect(screen.getByText("2")).not.toHaveClass("group-hover:right-9");
			expect(screen.queryByRole("button", { name: /watched/ })).toBeNull();
		});

		it("fades a watched one, with a check beside its sources", () => {
			const { container, rerender } = render(
				<ChannelCard channel={movie} onPlay={vi.fn()} variant="poster" mark={done} />
			);
			expect(screen.getByLabelText("Watched")).toBeInTheDocument();
			expect(container.querySelector("img")).toHaveClass("opacity-50");
			expect(screen.getByText("Sintel")).toHaveClass("text-foreground/55");
			expect(screen.getByText("2")).toHaveClass("right-9");
			rerender(
				<ChannelCard
					channel={{ ...movie, logoUrl: undefined }}
					onPlay={vi.fn()}
					variant="poster"
					mark={done}
				/>
			);
			expect(screen.getByText("No poster").parentElement).toHaveClass("opacity-50");
		});

		it("marks it and takes the mark off without playing it", () => {
			const onPlay = vi.fn();
			const onSetWatched = vi.fn();
			const card = (mark: WatchMark | null) => (
				<ChannelCard
					channel={movie}
					onPlay={onPlay}
					variant="poster"
					mark={mark}
					onSetWatched={onSetWatched}
				/>
			);
			const { rerender } = render(card(null));
			fireEvent.click(screen.getByRole("button", { name: "Mark as watched" }));
			expect(onSetWatched).toHaveBeenLastCalledWith(movie, true);
			// The sources make room for the button once it shows.
			expect(screen.getByText("2")).toHaveClass("right-1.5", "group-hover:right-9");
			rerender(card(done));
			expect(screen.getByText("2")).toHaveClass("right-9");
			fireEvent.click(screen.getByRole("button", { name: "Mark as not watched" }));
			expect(onSetWatched).toHaveBeenLastCalledWith(movie, false);
			// The button is the check.
			expect(screen.queryByLabelText("Watched")).toBeNull();
			expect(onPlay).not.toHaveBeenCalled();
		});

		it("opens its menu on a right click, on a poster only", () => {
			const onMenu = vi.fn();
			const { rerender } = render(
				<ChannelCard channel={movie} onPlay={vi.fn()} variant="poster" onMenu={onMenu} />
			);
			const press = () =>
				fireEvent.contextMenu(screen.getByText("Sintel"), { clientX: 3, clientY: 4 });
			expect(press()).toBe(false);
			expect(onMenu).toHaveBeenCalledExactlyOnceWith(movie, {
				box: { left: 3, right: 3, top: 4, bottom: 4 },
			});
			rerender(<ChannelCard channel={movie} onPlay={vi.fn()} variant="poster" />);
			expect(press()).toBe(true);
		});
	});
});
