// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { createCinetteDestination, type RemoteSnapshot } from "@/lib/cinette-destination";
import { playHere } from "@/lib/hand-off";
import { REMOTE_URL, remoteSource } from "@/lib/library";
import { channelsQuery } from "@/lib/queries";
import type { Link } from "@/lib/remote-control";
import { getXtreamSeriesEpisodes } from "@/lib/tauri";
import type { Channel } from "@/lib/types";
import { makeChannel } from "@/test/channel-fixtures";
import { deferred } from "@/test/deferred";
import { createTestQueryClient, wrapperFor } from "@/test/query";
import { RemoteAway } from "./RemoteAway";

vi.mock("@/lib/tauri", () => ({
	getAllChannels: vi.fn(async () => []),
	getHistoryChannels: vi.fn(async () => []),
	getXtreamSeriesEpisodes: vi.fn(),
	remoteLibrary: vi.fn(async () => []),
}));
vi.mock("@/lib/hand-off", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/hand-off")>()),
	playHere: vi.fn(),
}));

const dune: RemoteSnapshot = {
	status: "paused",
	item: { id: "m1", name: "Dune: Part Two", contentType: "movie", group: "Films" },
	position: 67,
	duration: 9960,
	volume: 50,
	subtitles: [],
	subtitleId: null,
	audio: [],
	audioId: null,
	capabilities: {
		pause: true,
		seek: true,
		volume: true,
		subtitles: false,
		audioTracks: false,
		resumeAt: true,
		externalSubtitles: false,
	},
	error: null,
};
const theirs = makeChannel({
	id: "m1",
	name: "Dune: Part Two",
	contentType: "movie",
	url: `${REMOTE_URL}m1`,
});
const ours = makeChannel({ id: "own1", name: "Dune: Part Two", contentType: "movie" });

const onLeave = vi.fn();
const Where = () => <p data-testid="path">{useLocation().pathname}</p>;
const path = () => screen.getByTestId("path").textContent;

/** The page for a device whose player is at `snapshot`, where this device has
 *  `own` and that one `library`. */
const show = (
	snapshot: RemoteSnapshot,
	{
		own = [ours],
		library = [theirs],
		deviceType = "fire-tv",
	}: { own?: Channel[]; library?: Channel[]; deviceType?: string } = {}
) => {
	const destination = createCinetteDestination("tv1", "Den", async () => undefined);
	let version = 0;
	const set = (state: RemoteSnapshot) =>
		destination.receive({ epoch: "e", version: ++version, state }, 0);
	set(snapshot);
	const client = createTestQueryClient();
	client.setQueryData(channelsQuery().queryKey, own);
	client.setQueryData(channelsQuery(remoteSource(3)).queryKey, library);
	const Cache = wrapperFor(client);
	const link: Link = {
		id: 3,
		deviceId: "tv1",
		name: "Den",
		deviceType,
		phase: { phase: "connected" },
		code: null,
		features: [],
		away: true,
		destination,
	};
	render(
		<Cache>
			<MemoryRouter initialEntries={["/"]}>
				<RemoteAway link={link} onLeave={onLeave} />
				<Where />
			</MemoryRouter>
		</Cache>
	);
	return { destination, set: (state: RemoteSnapshot) => act(() => set(state)) };
};

const text = () => screen.getByRole("status").querySelector("p")!.textContent;
const playButton = () => screen.queryByRole("button", { name: /^Play here/ });
/** Lets the search of this device's library finish. */
const searched = () => act(async () => {});

beforeEach(() => {
	onLeave.mockClear();
	vi.mocked(playHere).mockReset().mockResolvedValue();
	vi.mocked(getXtreamSeriesEpisodes).mockReset();
});

describe("RemoteAway", () => {
	it("says who was left, what's paused there and where, and offers it here", async () => {
		show(dune);
		expect(
			screen.getByRole("heading", { name: "Someone left Cinette on the TV" })
		).toBeInTheDocument();
		expect(text()).toBe(
			"Dune: Part Two is paused at 1:07. You're still connected, so you can press play once Cinette is open there again."
		);
		expect(
			await screen.findByRole("button", { name: "Play here from 1:07" })
		).toBeInTheDocument();
	});

	it("names the kind of device", () => {
		show(dune, { deviceType: "iphone" });
		expect(
			screen.getByRole("heading", { name: "Someone left Cinette on the iPhone" })
		).toBeInTheDocument();
	});

	it("leaves out the time of a live channel", async () => {
		const news = makeChannel({ id: "n1", name: "News" });
		show(
			{
				...dune,
				item: { id: "n1", name: "News", contentType: "live", group: "UK" },
				duration: 0,
			},
			{ own: [news], library: [{ ...news, url: `${REMOTE_URL}n1` }] }
		);
		expect(text()).toBe(
			"News is paused. You're still connected, so you can press play once Cinette is open there again."
		);
		expect(await screen.findByRole("button", { name: "Play here" })).toBeInTheDocument();
	});

	it.each([
		["nothing plays", { ...dune, status: "idle" as const, item: null }],
		["what played has ended", { ...dune, status: "ended" as const }],
	])("says nothing is playing there when %s", async (_, snapshot) => {
		show(snapshot);
		await searched();
		expect(text()).toBe(
			"Nothing is playing there. You're still connected, so you can pick something once Cinette is open there again."
		);
		expect(playButton()).toBeNull();
	});

	it("doesn't offer an item this device or the other one's library doesn't have", async () => {
		show(dune, { own: [makeChannel()] });
		await searched();
		expect(playButton()).toBeNull();
		expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
	});

	it("doesn't offer an item the other one's library doesn't name", async () => {
		show(dune, { library: [] });
		await searched();
		expect(playButton()).toBeNull();
	});

	it("offers what's paused there now, not what was before", async () => {
		const heat = makeChannel({ id: "own2", name: "Heat", contentType: "movie" });
		const { set } = show(dune, {
			own: [ours, heat],
			library: [theirs, { ...heat, id: "m2", url: `${REMOTE_URL}m2` }],
		});
		await screen.findByRole("button", { name: "Play here from 1:07" });
		set({ ...dune, item: { id: "m2", name: "Heat", contentType: "movie", group: "" } });
		expect(text()).toMatch(/^Heat is paused/);
		fireEvent.click(await screen.findByRole("button", { name: "Play here from 1:07" }));
		expect(vi.mocked(playHere).mock.lastCall![0]).toEqual({ channel: heat });
	});

	it("finds an episode in this device's own Xtream series", async () => {
		const episode = (id: string) =>
			makeChannel({
				id,
				name: "Part 2",
				contentType: "series",
				seriesTitle: "Dark",
				season: 1,
				episode: 2,
			});
		const series = makeChannel({
			id: "s1",
			name: "Dark",
			contentType: "series",
			url: "xtream://series/s1",
		});
		const episodes = [episode("own2")];
		vi.mocked(getXtreamSeriesEpisodes).mockResolvedValue(episodes);
		const { destination } = show(
			{ ...dune, item: { id: "e2", name: "Part 2", contentType: "series", group: "" } },
			{ own: [series], library: [{ ...episode("e2"), url: `${REMOTE_URL}e2` }] }
		);
		fireEvent.click(await screen.findByRole("button", { name: "Play here from 1:07" }));
		expect(getXtreamSeriesEpisodes).toHaveBeenCalledExactlyOnceWith("s1");
		expect(playHere).toHaveBeenCalledExactlyOnceWith(
			{ channel: episodes[0], episodes },
			67,
			destination,
			onLeave,
			expect.any(Function)
		);
	});

	it("plays it here once, and keeps what it says while the other device lets go", async () => {
		const letsGo = deferred();
		vi.mocked(playHere).mockReturnValue(letsGo.promise);
		const { destination, set } = show(dune);
		const button = await screen.findByRole("button", { name: "Play here from 1:07" });
		expect(button).toBeEnabled();
		fireEvent.click(button);
		expect(playHere).toHaveBeenCalledExactlyOnceWith(
			{ channel: ours },
			67,
			destination,
			onLeave,
			expect.any(Function)
		);
		const said = text();
		set({ ...dune, status: "idle", item: null, position: 0 });
		expect(text()).toBe(said);
		expect(playButton()).toBe(button);
		expect(button).toBeDisabled();
		// The player page opens when the hand-off asks for it.
		expect(path()).toBe("/");
		act(() => vi.mocked(playHere).mock.lastCall![4]());
		await waitFor(() => expect(path()).toBe("/player"));
	});

	it("disconnects", () => {
		show(dune);
		fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
		expect(onLeave).toHaveBeenCalledOnce();
		expect(playHere).not.toHaveBeenCalled();
	});
});
