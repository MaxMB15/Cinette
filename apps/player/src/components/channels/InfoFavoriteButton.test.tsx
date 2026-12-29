// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { act, fireEvent, render, screen } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LibraryProvider } from "@/hooks/useLibrary";
import { remoteSource, type Source } from "@/lib/library";
import { LOCAL, channelsQuery, showFavorite } from "@/lib/queries";
import type { Channel } from "@/lib/types";
import { makeChannel } from "@/test/channel-fixtures";
import { deferred } from "@/test/deferred";
import { createTestQueryClient, wrapperFor } from "@/test/query";

const tauri = vi.hoisted(() => ({
	getAllChannels: vi.fn<() => Promise<Channel[]>>(),
	toggleFavorite: vi.fn<(id: string) => Promise<boolean>>(),
	remoteLibrary: vi.fn<(link: number, call: unknown) => Promise<unknown>>(),
}));

vi.mock("@/lib/tauri", () => tauri);

import { InfoFavoriteButton } from "./InfoFavoriteButton";

const news = makeChannel({ id: "news", name: "News" });
const sport = makeChannel({ id: "sport", name: "Sport", isFavorite: true });

/** A cache whose channel list for `source` is `list`. */
const cacheWith = (list: Channel[], source: Source = LOCAL) => {
	const client = createTestQueryClient();
	client.setQueryData(channelsQuery(source).queryKey, list);
	return client;
};

/** The heart for `channelId`, in the library `source` names. */
const show = (client: QueryClient, channelId: string, source: Source = LOCAL) =>
	render(
		<LibraryProvider value={{ source }}>
			<InfoFavoriteButton channelId={channelId} />
		</LibraryProvider>,
		{ wrapper: wrapperFor(client) }
	);

const heart = () => screen.getByRole("button", { name: /favorites/ });

beforeEach(() => {
	vi.resetAllMocks();
	tauri.toggleFavorite.mockResolvedValue(true);
});

describe("InfoFavoriteButton", () => {
	it("shows whether the item is a favorite in the list", () => {
		show(cacheWith([news, sport]), "sport");
		expect(heart()).toHaveAccessibleName("Remove from favorites");
		expect(screen.queryByRole("alert")).toBeNull();
		show(cacheWith([news, sport]), "news");
		expect(screen.getByRole("button", { name: "Add to favorites" })).toBeInTheDocument();
	});

	it("shows no heart for an item the list doesn't have", () => {
		show(cacheWith([news]), "gone");
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("shows no heart and loads nothing while the list isn't loaded", () => {
		show(createTestQueryClient(), "news");
		expect(screen.queryByRole("button")).toBeNull();
		expect(tauri.getAllChannels).not.toHaveBeenCalled();
	});

	it("stars the item on this device", async () => {
		const client = cacheWith([news, sport]);
		show(client, "news");
		fireEvent.click(heart());
		expect(await screen.findByRole("button", { name: "Remove from favorites" })).toBeVisible();
		expect(tauri.toggleFavorite).toHaveBeenCalledExactlyOnceWith("news");
		expect(tauri.remoteLibrary).not.toHaveBeenCalled();
		expect(client.getQueryData(channelsQuery().queryKey)).toEqual([
			{ ...news, isFavorite: true },
			sport,
		]);
	});

	it("unstars the item on the device this one controls, not on this one", async () => {
		const tv = remoteSource(7);
		const client = cacheWith([sport], tv);
		client.setQueryData(channelsQuery().queryKey, [sport]);
		tauri.remoteLibrary.mockResolvedValue(false);
		show(client, "sport", tv);
		fireEvent.click(heart());
		expect(await screen.findByRole("button", { name: "Add to favorites" })).toBeVisible();
		expect(tauri.remoteLibrary).toHaveBeenCalledExactlyOnceWith(7, {
			name: "toggleFavorite",
			id: "sport",
		});
		expect(tauri.toggleFavorite).not.toHaveBeenCalled();
		expect(client.getQueryData(channelsQuery().queryKey)).toEqual([sport]);
	});

	it("says when the favorites didn't change, until the next try works", async () => {
		show(cacheWith([news]), "news");
		tauri.toggleFavorite.mockRejectedValueOnce(new Error("gone"));
		fireEvent.click(heart());
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Couldn't change the favorites."
		);
		expect(heart()).toHaveAccessibleName("Add to favorites");

		const retry = deferred<boolean>();
		tauri.toggleFavorite.mockReturnValueOnce(retry.promise);
		fireEvent.click(heart());
		expect(screen.queryByRole("alert")).toBeNull();
		await act(async () => retry.resolve(true));
		expect(heart()).toHaveAccessibleName("Remove from favorites");
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("shows a change made elsewhere, as from a controller", async () => {
		const client = cacheWith([news]);
		show(client, "news");
		showFavorite(client, LOCAL, "news", true);
		expect(await screen.findByRole("button", { name: "Remove from favorites" })).toBeVisible();
		expect(tauri.toggleFavorite).not.toHaveBeenCalled();
	});
});
