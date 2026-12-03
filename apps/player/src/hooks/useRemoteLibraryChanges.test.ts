// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type { EventCallback } from "@tauri-apps/api/event";

const handlers = vi.hoisted(() => new Map<string, EventCallback<unknown>>());
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn((event: string, handler: EventCallback<unknown>) => {
		handlers.set(event, handler);
		return Promise.resolve(() => handlers.delete(event));
	}),
}));

import type { QueryClient } from "@tanstack/react-query";
import { LOCAL, remoteSource } from "@/lib/library";
import {
	channelsQuery,
	historyKey,
	pinnedGroupsQuery,
	providersQuery,
	watchHistoryQuery,
} from "@/lib/queries";
import type { Channel } from "@/lib/types";
import { createTestQueryClient, wrapperFor } from "@/test/query";
import { useRemoteLibraryChanges, type LibraryChange } from "./useRemoteLibraryChanges";

const EVENT = "remote://link-library-changed";
const LINK = 2;

const channel = (id: string): Channel => ({ id, name: id, url: "", isFavorite: false }) as Channel;

/** Every key of a list that a change could load again. */
const keys = (link: number) => {
	const source = remoteSource(link);
	return {
		history: watchHistoryQuery(20, undefined, source).queryKey,
		pinnedGroups: pinnedGroupsQuery("p1", "live", source).queryKey,
		channels: channelsQuery(source).queryKey,
		providers: providersQuery(source).queryKey,
	};
};

/** The client with every list loaded for this link, another link and this device. */
const loaded = (): QueryClient => {
	const client = createTestQueryClient();
	for (const key of [
		...Object.values(keys(LINK)),
		...Object.values(keys(LINK + 1)),
		[...historyKey(LOCAL), "all", 20],
	]) {
		client.setQueryData(key, []);
	}
	return client;
};

/** The keys a change marked to load again. */
const invalidated = (client: QueryClient) =>
	client
		.getQueryCache()
		.getAll()
		.filter((q) => q.state.isInvalidated)
		.map((q) => q.queryKey);

const listening = async (client: QueryClient) => {
	renderHook(() => useRemoteLibraryChanges(), { wrapper: wrapperFor(client) });
	await waitFor(() => expect(handlers.has(EVENT)).toBe(true));
};

const changed = (change: LibraryChange, link = LINK) =>
	handlers.get(EVENT)?.({ event: EVENT, id: 0, payload: { link, change } });

beforeEach(() => handlers.clear());

describe("useRemoteLibraryChanges", () => {
	it.each(["history", "pinnedGroups", "channels", "providers"] as const)(
		"loads %s again for that link only",
		async (part) => {
			const client = loaded();
			await listening(client);
			changed({ part });
			expect(invalidated(client)).toEqual([keys(LINK)[part]]);
		}
	);

	it("marks a favorite in that link's channels only", async () => {
		const client = createTestQueryClient();
		const mine = channelsQuery(LOCAL).queryKey;
		const theirs = keys(LINK).channels;
		client.setQueryData(mine, [channel("live-1")]);
		client.setQueryData(theirs, [channel("live-1"), channel("live-2")]);
		await listening(client);

		changed({ part: "favorite", id: "live-2", favorite: true });
		expect(client.getQueryData<Channel[]>(theirs)?.map((c) => c.isFavorite)).toEqual([
			false,
			true,
		]);
		changed({ part: "favorite", id: "live-2", favorite: false });
		expect(client.getQueryData<Channel[]>(theirs)?.map((c) => c.isFavorite)).toEqual([
			false,
			false,
		]);
		expect(client.getQueryData<Channel[]>(mine)?.[0].isFavorite).toBe(false);
		expect(invalidated(client)).toEqual([]);
	});
});
