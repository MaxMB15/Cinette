// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./tauri", () => ({
	getProviders: vi.fn(async () => [{ id: "p1" }]),
	getAllChannels: vi.fn(async () => [{ id: "c1" }]),
	getGroupHierarchy: vi.fn(async () => [{ groupName: "News" }]),
	getPinnedGroups: vi.fn(async () => [{ groupName: "Sport" }]),
	getEpgForLiveChannels: vi.fn(),
	getEpgProgrammes: vi.fn(async () => [{ title: "News" }]),
	searchEpgProgrammes: vi.fn(async () => [{ title: "Found" }]),
	fetchOmdbData: vi.fn(async () => ({ title: "Sintel" })),
	fetchWhatsonData: vi.fn(async () => ({ certification: "12A" })),
	remoteLibrary: vi.fn(async () => [{ id: "remote" }]),
	toggleFavorite: vi.fn(async () => true),
}));

import {
	fetchOmdbData,
	fetchWhatsonData,
	getAllChannels,
	getEpgForLiveChannels,
	getEpgProgrammes,
	getGroupHierarchy,
	getPinnedGroups,
	getProviders,
	remoteLibrary,
	searchEpgProgrammes,
	toggleFavorite,
} from "./tauri";
import { remoteSource } from "./library";
import {
	channelGuideQuery,
	channelsQuery,
	GUIDE_IDS_PER_CALL,
	groupHierarchyQuery,
	guideQuery,
	guideSearchQuery,
	loadChannelGuide,
	LOCAL,
	omdbQuery,
	pinnedGroupsQuery,
	providersQuery,
	reloadClearedCaches,
	SCHEDULE_STEP,
	scheduleQuery,
	showFavorite,
	toggleFavoriteIn,
	watchHistoryQuery,
	whatsonQuery,
} from "./queries";
import type { Channel, EpgProgram } from "./types";
import { answerFrom } from "@/test/guide-answers";
import { deferred } from "@/test/deferred";
import { createTestQueryClient } from "@/test/query";

const program = (channelId: string, title: string): EpgProgram => ({
	channelId,
	title,
	startTime: 1000,
	endTime: 2800,
});
const guide = [program("news.tv", "Noon News"), program("sport.tv", "Match Day")];
const morning = { from: 1000, to: 8000 };

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(getEpgForLiveChannels).mockImplementation(answerFrom(guide));
});

describe("queries", () => {
	it("start each key with where the data comes from", () => {
		expect(LOCAL).toBe("local");
		expect(providersQuery().queryKey).toEqual(["local", "providers"]);
		expect(channelsQuery().queryKey).toEqual(["local", "channels"]);
		expect(providersQuery(LOCAL).queryKey).toEqual(providersQuery().queryKey);
		expect(groupHierarchyQuery("p1", "movie").queryKey).toEqual([
			"local",
			"groupHierarchy",
			"p1",
			"movie",
		]);
		expect(pinnedGroupsQuery("p1", "live").queryKey).toEqual([
			"local",
			"pinnedGroups",
			"p1",
			"live",
		]);
		expect(groupHierarchyQuery("p1", "movie", LOCAL).queryKey).toEqual(
			groupHierarchyQuery("p1", "movie").queryKey
		);
		expect(pinnedGroupsQuery("p1", "live", LOCAL).queryKey).toEqual(
			pinnedGroupsQuery("p1", "live").queryKey
		);
	});

	it("ask the backend for one provider's groups of one type", async () => {
		const client = createTestQueryClient();
		await expect(client.fetchQuery(groupHierarchyQuery("p1", "movie"))).resolves.toEqual([
			{ groupName: "News" },
		]);
		expect(getGroupHierarchy).toHaveBeenCalledExactlyOnceWith("p1", "movie");
		await expect(client.fetchQuery(pinnedGroupsQuery("p2", "live"))).resolves.toEqual([
			{ groupName: "Sport" },
		]);
		expect(getPinnedGroups).toHaveBeenCalledExactlyOnceWith("p2", "live");
	});

	it("ask the backend for the providers", async () => {
		const client = createTestQueryClient();
		await expect(client.fetchQuery(providersQuery())).resolves.toEqual([{ id: "p1" }]);
		expect(getProviders).toHaveBeenCalledTimes(1);
		expect(getProviders).toHaveBeenCalledWith();
		expect(getAllChannels).not.toHaveBeenCalled();
	});

	it("ask the backend for the channels", async () => {
		const client = createTestQueryClient();
		await expect(client.fetchQuery(channelsQuery())).resolves.toEqual([{ id: "c1" }]);
		expect(getAllChannels).toHaveBeenCalledTimes(1);
		expect(getAllChannels).toHaveBeenCalledWith();
		expect(getProviders).not.toHaveBeenCalled();
	});
});

describe("queries of another device", () => {
	const tv = remoteSource(4);

	it("ask that device, not this one", async () => {
		const client = createTestQueryClient();
		await expect(client.fetchQuery(channelsQuery(tv))).resolves.toEqual([{ id: "remote" }]);
		await client.fetchQuery(watchHistoryQuery(20, "movie", tv));
		expect(vi.mocked(remoteLibrary).mock.calls).toEqual([
			[4, { name: "channels" }],
			[4, { name: "history", limit: 20, contentType: "movie" }],
		]);
		expect(getAllChannels).not.toHaveBeenCalled();
	});

	it("keep their answers apart from this device's", () => {
		expect(channelsQuery(tv).queryKey).toEqual(["remote:4", "channels"]);
		expect(watchHistoryQuery(20, undefined, tv).queryKey).toEqual([
			"remote:4",
			"history",
			"all",
			20,
		]);
	});
});

describe("showFavorite", () => {
	const ch = (id: string) => ({ id, isFavorite: false }) as Channel;

	it("marks one channel of the source's list and leaves the rest", () => {
		const client = createTestQueryClient();
		client.setQueryData(channelsQuery().queryKey, [ch("a"), ch("b")]);
		client.setQueryData(channelsQuery(remoteSource(1)).queryKey, [ch("a")]);
		showFavorite(client, LOCAL, "a", true);
		expect(client.getQueryData(channelsQuery().queryKey)).toEqual([
			{ id: "a", isFavorite: true },
			{ id: "b", isFavorite: false },
		]);
		expect(client.getQueryData(channelsQuery(remoteSource(1)).queryKey)).toEqual([
			{ id: "a", isFavorite: false },
		]);
	});

	it("leaves a list that isn't loaded unloaded", () => {
		const client = createTestQueryClient();
		showFavorite(client, LOCAL, "a", true);
		expect(client.getQueryData(channelsQuery().queryKey)).toBeUndefined();
	});
});

describe("toggleFavoriteIn", () => {
	const ch = (id: string, isFavorite = false) => ({ id, isFavorite }) as Channel;
	const local = channelsQuery().queryKey;

	it("stars a channel on this device and shows it in this device's list", async () => {
		const client = createTestQueryClient();
		client.setQueryData(local, [ch("a"), ch("b")]);
		await toggleFavoriteIn(client, LOCAL, "a");
		expect(toggleFavorite).toHaveBeenCalledExactlyOnceWith("a");
		expect(remoteLibrary).not.toHaveBeenCalled();
		expect(client.getQueryData(local)).toEqual([ch("a", true), ch("b")]);
	});

	it("changes the favorite on the device this one controls, not here", async () => {
		const client = createTestQueryClient();
		const tv = channelsQuery(remoteSource(3)).queryKey;
		client.setQueryData(local, [ch("a", true)]);
		client.setQueryData(tv, [ch("a", true)]);
		vi.mocked(remoteLibrary).mockResolvedValueOnce(false);
		await toggleFavoriteIn(client, remoteSource(3), "a");
		expect(vi.mocked(remoteLibrary).mock.calls).toEqual([
			[3, { name: "toggleFavorite", id: "a" }],
		]);
		expect(toggleFavorite).not.toHaveBeenCalled();
		expect(client.getQueryData(tv)).toEqual([ch("a", false)]);
		expect(client.getQueryData(local)).toEqual([ch("a", true)]);
	});

	it("loads the list again when a copy read before the change was loading", async () => {
		const client = createTestQueryClient();
		await client.fetchQuery(providersQuery());
		vi.mocked(getAllChannels).mockResolvedValueOnce([ch("a")]);
		await client.fetchQuery(channelsQuery());
		const stale = deferred<Channel[]>();
		vi.mocked(getAllChannels)
			.mockReturnValueOnce(stale.promise)
			.mockResolvedValueOnce([ch("a", true)]);
		void client.refetchQueries({ queryKey: local });
		await toggleFavoriteIn(client, LOCAL, "a");
		await vi.waitFor(() => expect(getAllChannels).toHaveBeenCalledTimes(3));
		// The copy read before the star is dropped.
		stale.resolve([ch("a")]);
		await vi.waitFor(() => expect(client.isFetching()).toBe(0));
		expect(client.getQueryData(local)).toEqual([ch("a", true)]);
		// Only the channels load again.
		expect(getProviders).toHaveBeenCalledOnce();
	});

	it("leaves a list alone that wasn't loading, even while others load", async () => {
		const client = createTestQueryClient();
		vi.mocked(getAllChannels).mockResolvedValueOnce([ch("a")]);
		await client.fetchQuery(channelsQuery());
		vi.mocked(getProviders).mockReturnValueOnce(new Promise(() => {}));
		void client.fetchQuery(providersQuery());
		await toggleFavoriteIn(client, LOCAL, "a");
		expect(client.getQueryData(local)).toEqual([ch("a", true)]);
		expect(getAllChannels).toHaveBeenCalledOnce();
	});

	it("fails and leaves the list as it was when the change fails", async () => {
		const client = createTestQueryClient();
		client.setQueryData(local, [ch("a")]);
		vi.mocked(toggleFavorite).mockRejectedValueOnce(new Error("gone"));
		await expect(toggleFavoriteIn(client, LOCAL, "a")).rejects.toThrow("gone");
		expect(client.getQueryData(local)).toEqual([ch("a")]);
	});
});

describe("guide queries", () => {
	it("key every channel's guide and one channel's by range and version", () => {
		expect(guideQuery(morning, "v1").queryKey).toEqual([
			"local",
			"guide",
			1000,
			8000,
			"v1",
			"all",
		]);
		expect(channelGuideQuery(morning, "v1", "news.tv").queryKey).toEqual([
			"local",
			"guide",
			1000,
			8000,
			"v1",
			"channel",
			"news.tv",
		]);
		expect(guideQuery(morning, "v1", LOCAL).queryKey).toEqual(
			guideQuery(morning, "v1").queryKey
		);
		expect(channelGuideQuery(morning, "v1", "a", LOCAL).queryKey).toEqual(
			channelGuideQuery(morning, "v1", "a").queryKey
		);
	});

	it("load every channel's guide with no ids", async () => {
		const client = createTestQueryClient();
		await expect(client.fetchQuery(guideQuery(morning, "v1"))).resolves.toEqual(guide);
		expect(getEpgForLiveChannels).toHaveBeenCalledExactlyOnceWith(1000, 8000);
	});

	it("load one channel's guide through the batch", async () => {
		const client = createTestQueryClient();
		await expect(
			client.fetchQuery(channelGuideQuery(morning, "v1", "sport.tv"))
		).resolves.toEqual([program("sport.tv", "Match Day")]);
		expect(getEpgForLiveChannels).toHaveBeenCalledExactlyOnceWith(1000, 8000, ["sport.tv"]);
	});
});

describe("loadChannelGuide", () => {
	it("asks for the ids asked for in the same moment in one call, in order", async () => {
		const [news, sport] = await Promise.all([
			loadChannelGuide(morning, "news.tv"),
			loadChannelGuide(morning, "sport.tv"),
		]);
		expect(getEpgForLiveChannels).toHaveBeenCalledExactlyOnceWith(1000, 8000, [
			"news.tv",
			"sport.tv",
		]);
		expect(news).toEqual([program("news.tv", "Noon News")]);
		expect(sport).toEqual([program("sport.tv", "Match Day")]);
	});

	it("makes a call of its own for each range", async () => {
		await Promise.all([
			loadChannelGuide(morning, "news.tv"),
			loadChannelGuide({ from: 5000, to: 12000 }, "news.tv"),
		]);
		expect(vi.mocked(getEpgForLiveChannels).mock.calls).toEqual([
			[1000, 8000, ["news.tv"]],
			[5000, 12000, ["news.tv"]],
		]);
	});

	it("starts a new call for ids asked for after the last one went out", async () => {
		await loadChannelGuide(morning, "news.tv");
		await loadChannelGuide(morning, "sport.tv");
		expect(vi.mocked(getEpgForLiveChannels).mock.calls).toEqual([
			[1000, 8000, ["news.tv"]],
			[1000, 8000, ["sport.tv"]],
		]);
	});

	it("asks for at most GUIDE_IDS_PER_CALL ids in each call", async () => {
		const ids = (n: number) => Array.from({ length: n }, (_, i) => `ch${i}.tv`);
		await Promise.all(ids(GUIDE_IDS_PER_CALL).map((id) => loadChannelGuide(morning, id)));
		expect(getEpgForLiveChannels).toHaveBeenCalledTimes(1);

		vi.mocked(getEpgForLiveChannels).mockClear();
		const asked = ids(GUIDE_IDS_PER_CALL + 1);
		await Promise.all(asked.map((id) => loadChannelGuide(morning, id)));
		expect(vi.mocked(getEpgForLiveChannels).mock.calls).toEqual([
			[1000, 8000, asked.slice(0, GUIDE_IDS_PER_CALL)],
			[1000, 8000, [asked[GUIDE_IDS_PER_CALL]]],
		]);
	});

	it("gives each id its programs from whichever call had it", async () => {
		const asked = Array.from({ length: GUIDE_IDS_PER_CALL }, (_, i) => `ch${i}.tv`);
		const answers = await Promise.all(
			[...asked, "news.tv"].map((id) => loadChannelGuide(morning, id))
		);
		expect(answers[answers.length - 1]).toEqual([program("news.tv", "Noon News")]);
	});

	it("asks this device and another in calls of their own", async () => {
		vi.mocked(remoteLibrary).mockResolvedValueOnce([program("news.tv", "Their News")]);
		const [mine, theirs] = await Promise.all([
			loadChannelGuide(morning, "news.tv"),
			loadChannelGuide(morning, "news.tv", remoteSource(4)),
		]);
		expect(mine).toEqual([program("news.tv", "Noon News")]);
		expect(theirs).toEqual([program("news.tv", "Their News")]);
		expect(remoteLibrary).toHaveBeenCalledExactlyOnceWith(4, {
			name: "guide",
			from: 1000,
			to: 8000,
			ids: ["news.tv"],
		});
	});

	it("gives every id in a call that fails the failure", async () => {
		vi.mocked(getEpgForLiveChannels).mockRejectedValueOnce(new Error("offline"));
		const results = await Promise.allSettled([
			loadChannelGuide(morning, "news.tv"),
			loadChannelGuide(morning, "sport.tv"),
		]);
		expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
		await expect(loadChannelGuide(morning, "news.tv")).resolves.toHaveLength(1);
	});
});

describe("scheduleQuery", () => {
	it("asks for 12 hours either side of the step, and one step more", async () => {
		const client = createTestQueryClient();
		expect(SCHEDULE_STEP).toBe(600);
		expect(scheduleQuery("news24.uk", 60_000, 3).queryKey).toEqual([
			"local",
			"schedule",
			"news24.uk",
			60_000,
			3,
		]);
		expect(scheduleQuery("a", 1, 0, LOCAL).queryKey).toEqual(scheduleQuery("a", 1, 0).queryKey);
		await expect(client.fetchQuery(scheduleQuery("news24.uk", 60_000, 0))).resolves.toEqual([
			{ title: "News" },
		]);
		expect(getEpgProgrammes).toHaveBeenCalledExactlyOnceWith(
			"news24.uk",
			60_000 - 12 * 3600,
			60_000 + 12 * 3600 + 600
		);
	});
});

describe("guideSearchQuery", () => {
	it("searches from now and keeps the answer for a minute", async () => {
		vi.useFakeTimers({ toFake: ["Date"], now: 1_700_000_000_500 });
		try {
			const client = createTestQueryClient();
			const query = guideSearchQuery("news");
			expect(query.queryKey).toEqual(["local", "guideSearch", "news"]);
			expect(guideSearchQuery("news", LOCAL).queryKey).toEqual(query.queryKey);
			expect(query.staleTime).toBe(60_000);
			await expect(client.fetchQuery(query)).resolves.toEqual([{ title: "Found" }]);
			expect(searchEpgProgrammes).toHaveBeenCalledExactlyOnceWith("news", 1_700_000_000);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("details queries", () => {
	it("ask OMDb by the channel, title and kind", async () => {
		const client = createTestQueryClient();
		const query = omdbQuery("mv1", "Sintel", "movie");
		expect(query.queryKey).toEqual(["local", "omdb", "mv1", "Sintel", "movie"]);
		expect(omdbQuery("mv1", "Sintel", "movie", LOCAL).queryKey).toEqual(query.queryKey);
		await expect(client.fetchQuery(query)).resolves.toEqual({ title: "Sintel" });
		expect(fetchOmdbData).toHaveBeenCalledExactlyOnceWith("mv1", "Sintel", "movie");
	});

	it("ask Whatson for a movie, and for a series as a show", async () => {
		const client = createTestQueryClient();
		expect(whatsonQuery("tt1", "movie").queryKey).toEqual(["local", "whatson", "tt1", "movie"]);
		expect(whatsonQuery("tt1", "series", LOCAL).queryKey).toEqual(
			whatsonQuery("tt1", "series").queryKey
		);
		await client.fetchQuery(whatsonQuery("tt1", "movie"));
		await client.fetchQuery(whatsonQuery("tt2", "series"));
		expect(vi.mocked(fetchWhatsonData).mock.calls).toEqual([
			["tt1", "movie"],
			["tt2", "show"],
		]);
	});
});

describe("reloadClearedCaches", () => {
	it("marks the details, ratings and guide stale, and nothing else", async () => {
		const client = createTestQueryClient();
		const cleared: (readonly unknown[])[] = [
			omdbQuery("mv1", "Sintel", "movie").queryKey,
			whatsonQuery("tt1", "movie").queryKey,
			guideQuery(morning, "v1").queryKey,
			channelGuideQuery(morning, "v1", "news.tv").queryKey,
			scheduleQuery("news.tv", 3600, 1).queryKey,
			guideSearchQuery("news").queryKey,
		];
		const kept: (readonly unknown[])[] = [
			providersQuery().queryKey,
			channelsQuery().queryKey,
			pinnedGroupsQuery("p1", "live").queryKey,
		];
		for (const key of [...cleared, ...kept]) client.setQueryData(key, "cached");

		await reloadClearedCaches(client);

		const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated;
		expect(cleared.map(stale)).toEqual(cleared.map(() => true));
		expect(kept.map(stale)).toEqual(kept.map(() => false));
	});

	it("leaves another source's details alone", async () => {
		const client = createTestQueryClient();
		const elsewhere = ["tv", "omdb", "mv1"] as const;
		client.setQueryData(elsewhere, { title: "Sintel" });
		await reloadClearedCaches(client);
		expect(client.getQueryState(elsewhere)?.isInvalidated).toBe(false);
	});
});
