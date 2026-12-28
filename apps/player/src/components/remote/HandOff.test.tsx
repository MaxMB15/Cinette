// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { createTestQueryClient, wrapperFor } from "@/test/query";
import { makeChannel } from "@/test/channel-fixtures";
import { fakeDestination } from "@/test/destination-fixtures";
import { lastPageChannel } from "@/hooks/useRemoteTarget";
import { playThere, takePlaying, type Taker } from "@/lib/hand-off";
import { libraryOf } from "@/lib/library";
import { writeHandOff } from "@/lib/player-prefs";
import { getMountedPlayer } from "@/lib/remote-target";
import type { Link } from "@/lib/remote-control";
import { HandOff } from "./HandOff";

/** The app's remote control store, with only what the hand-off reads. */
const store = vi.hoisted(() => {
	let link: unknown = null;
	const listeners = new Set<() => void>();
	return {
		getState: () => ({ devices: [], link, ended: null }),
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		/** Sets the link and tells the listeners, as the store does. */
		setLink: (next: unknown) => {
			link = next;
			for (const listener of listeners) listener();
		},
	};
});

vi.mock("@/hooks/useRemoteControl", () => ({ remoteControl: () => store }));
vi.mock("@/hooks/useRemoteTarget", () => ({ lastPageChannel: vi.fn() }));
vi.mock("@/lib/remote-target", () => ({ getMountedPlayer: vi.fn() }));
vi.mock("@/lib/hand-off", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/hand-off")>()),
	takePlaying: vi.fn(),
	playThere: vi.fn(),
}));
vi.mock("@/lib/library", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/library")>()),
	libraryOf: vi.fn(() => ({})),
}));

const movie = makeChannel({ id: "m1", name: "The Matrix", contentType: "movie" });
const player = fakeDestination("local", "This device");
const mac = fakeDestination("cinette", "Living room Mac");

const link = (id: number, phase: Link["phase"]["phase"]) =>
	({ id, name: "Living room Mac", phase: { phase }, destination: mac }) as unknown as Link;

/** The device the last hand-off went to. */
const lastTaker = (): Taker => vi.mocked(playThere).mock.lastCall![1];

beforeEach(() => {
	store.setLink(null);
	localStorage.clear();
	vi.mocked(lastPageChannel).mockReturnValue(movie);
	vi.mocked(getMountedPlayer).mockReturnValue(player);
	vi.mocked(takePlaying).mockReset().mockResolvedValue({ channel: movie, at: 125 });
	vi.mocked(playThere).mockReset().mockResolvedValue(null);
});

const renderHandOff = () => render(<HandOff />, { wrapper: wrapperFor() });

describe("HandOff", () => {
	it("takes what plays as the link connects, before React renders, and plays it there", async () => {
		renderHandOff();
		act(() => store.setLink(link(7, "pending")));
		expect(takePlaying).not.toHaveBeenCalled();

		store.setLink(link(7, "connected"));

		expect(takePlaying).toHaveBeenCalledExactlyOnceWith(movie, player, expect.any(Number));
		await waitFor(() => expect(playThere).toHaveBeenCalledOnce());
		expect(vi.mocked(playThere).mock.lastCall![0]).toEqual({ channel: movie, at: 125 });
		expect(lastTaker()).toMatchObject({ name: "Living room Mac", destination: mac });
	});

	it("hands off once for each link, and not for one open before it mounted", async () => {
		store.setLink(link(6, "connected"));
		renderHandOff();
		act(() => store.setLink(link(6, "connected")));
		expect(takePlaying).not.toHaveBeenCalled();

		act(() => store.setLink(link(7, "connected")));
		act(() => store.setLink(link(7, "reconnecting")));
		act(() => store.setLink(link(7, "connected")));
		expect(takePlaying).toHaveBeenCalledOnce();

		act(() => store.setLink(link(8, "connected")));
		expect(takePlaying).toHaveBeenCalledTimes(2);
		await waitFor(() => expect(playThere).toHaveBeenCalledTimes(2));
	});

	it("only stops what plays here when the setting is off", async () => {
		writeHandOff(false);
		renderHandOff();
		act(() => store.setLink(link(7, "connected")));
		await waitFor(() => expect(takePlaying).toHaveBeenCalledOnce());
		await act(async () => {});
		expect(playThere).not.toHaveBeenCalled();
	});

	it("hands nothing off when nothing plays", async () => {
		vi.mocked(takePlaying).mockResolvedValue(null);
		renderHandOff();
		act(() => store.setLink(link(7, "connected")));
		await act(async () => {});
		expect(playThere).not.toHaveBeenCalled();
	});

	it("says why the other device couldn't play it, until dismissed", async () => {
		vi.mocked(playThere).mockResolvedValue("Couldn't find The Matrix on Living room Mac.");
		renderHandOff();
		act(() => store.setLink(link(7, "connected")));

		expect(
			await screen.findByText("Couldn't find The Matrix on Living room Mac.")
		).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("shows nothing when taking what plays fails", async () => {
		vi.mocked(takePlaying).mockRejectedValue(new Error("mpv is gone"));
		renderHandOff();
		act(() => store.setLink(link(7, "connected")));
		await act(async () => {});
		expect(playThere).not.toHaveBeenCalled();
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("finds the item in the other device's library, which its screens share", async () => {
		const getAllChannels = vi.fn().mockResolvedValue([movie]);
		const getXtreamSeriesEpisodes = vi.fn().mockResolvedValue([]);
		vi.mocked(libraryOf).mockReturnValue({
			getAllChannels,
			getXtreamSeriesEpisodes,
		} as unknown as ReturnType<typeof libraryOf>);
		const client = createTestQueryClient();
		render(<HandOff />, { wrapper: wrapperFor(client) });
		act(() => store.setLink(link(7, "connected")));
		await waitFor(() => expect(playThere).toHaveBeenCalledOnce());
		const taker = lastTaker();

		expect(await taker.channels()).toEqual([movie]);
		expect(await taker.channels()).toEqual([movie]);
		expect(getAllChannels).toHaveBeenCalledOnce();
		expect(client.getQueryData(["remote:7", "channels"])).toEqual([movie]);
		expect(client.getQueryCache().find({ queryKey: ["remote:7", "channels"] })!.gcTime).toBe(
			60 * 60 * 1000
		);

		await taker.episodesOf("s9");
		expect(libraryOf).toHaveBeenLastCalledWith("remote:7");
		expect(getXtreamSeriesEpisodes).toHaveBeenCalledExactlyOnceWith("s9");
	});

	it("hands nothing off when the link closes", () => {
		renderHandOff();
		act(() => store.setLink(link(7, "pending")));
		expect(() => act(() => store.setLink(null))).not.toThrow();
		expect(takePlaying).not.toHaveBeenCalled();
	});

	it("stops listening once unmounted", () => {
		renderHandOff().unmount();
		store.setLink(link(7, "connected"));
		expect(takePlaying).not.toHaveBeenCalled();
	});
});
