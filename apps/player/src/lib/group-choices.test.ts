// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { QueryObserver, type QueryClient } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeChannel } from "@/test/channel-fixtures";
import { deferred } from "@/test/deferred";
import { createTestQueryClient } from "@/test/query";
import type { Channel, GroupChoices, ProviderGroup } from "./types";

vi.mock("./tauri", () => ({
	getAllChannels: vi.fn(),
	getGroupChoices: vi.fn(),
	chooseGroups: vi.fn(),
}));

import { createGroupPicking, hideGroups } from "./group-choices";
import { channelsQuery, groupChoicesQuery, liveChannelsQuery } from "./queries";
import { chooseGroups, getAllChannels, getGroupChoices } from "./tauri";

const channel = (id: string, groupTitle: string, overrides: Partial<Channel> = {}) =>
	makeChannel({ id, name: id, groupTitle, ...overrides });
const BBC = channel("p1-bbc", "News");
const CNN = channel("p1-cnn", "News", { isFavorite: true });
const ESPN = channel("p1-espn", "Sports");
const SKY = channel("p2-sky", "News");
const FILM = channel("p1-film", "News", { contentType: "movie" });
const ALL = [BBC, CNN, ESPN, SKY, FILM];

const group = (
	providerId: string,
	name: string,
	hidden = false,
	contentType: ProviderGroup["contentType"] = "live"
): ProviderGroup => ({ providerId, name, hidden, contentType, channelCount: 1 });
const NEWS1 = group("p1", "News");
const NEWS2 = group("p2", "News");
const SPORTS = group("p1", "Sports");
const FILMS = group("p1", "News", false, "movie");
const OLD = group("p1", "Old", true);
const GROUPS = [NEWS1, NEWS2, SPORTS, FILMS, OLD];

/** What's sent for `groups`, all hidden or all shown. */
const sent = (groups: ProviderGroup[], hidden: boolean) =>
	groups.map(({ providerId, contentType, name }) => ({ providerId, contentType, name, hidden }));

let client: QueryClient;
const listed = () => client.getQueryData(channelsQuery().queryKey);
const choices = () => client.getQueryData(groupChoicesQuery().queryKey);
const hiddenNames = () =>
	choices()
		?.groups.filter((g) => g.hidden)
		.map((g) => `${g.providerId} ${g.contentType} ${g.name}`);

beforeEach(async () => {
	client = createTestQueryClient();
	vi.mocked(getAllChannels).mockReset().mockResolvedValue(ALL);
	await client.fetchQuery(channelsQuery());
	vi.mocked(getAllChannels).mockReset().mockResolvedValue([]);
	vi.mocked(getGroupChoices).mockReset().mockResolvedValue({ groups: GROUPS, hidingNew: [] });
	vi.mocked(chooseGroups).mockReset().mockResolvedValue(undefined);
});

/** Keeps a list of channels loading as a screen does, so a reload runs. */
const watchChannels = () =>
	new QueryObserver(client, { ...channelsQuery(), staleTime: Infinity }).subscribe(() => {});

describe("hideGroups", () => {
	it("leaves the groups out before anything is saved, but for the favorites", async () => {
		const loading = deferred<GroupChoices>();
		vi.mocked(getGroupChoices).mockReturnValue(loading.promise);
		client.setQueryData(liveChannelsQuery().queryKey, [BBC, ESPN]);
		const done = hideGroups(client, "live", new Set(["News"]));
		expect(listed()).toEqual([{ ...CNN, groupHidden: true }, ESPN, FILM]);
		expect(client.getQueryData(liveChannelsQuery().queryKey)).toEqual([ESPN]);
		expect(chooseGroups).not.toHaveBeenCalled();

		loading.resolve({ groups: GROUPS, hidingNew: [] });
		await done;
		expect(chooseGroups).toHaveBeenCalledExactlyOnceWith(sent([NEWS1, NEWS2], true));
		expect(hiddenNames()).toEqual(["p1 live News", "p2 live News", "p1 live Old"]);
		expect(getAllChannels).not.toHaveBeenCalled();
	});

	it("puts the very same lists back on undo, with no load", async () => {
		const undo = await hideGroups(client, "live", new Set(["News", "Old"]));
		await undo();
		expect(listed()).toBe(ALL);
		// What was hidden before stays hidden.
		expect(chooseGroups).toHaveBeenLastCalledWith(sent([NEWS1, NEWS2], false));
		expect(hiddenNames()).toEqual(["p1 live Old"]);
		expect(getAllChannels).not.toHaveBeenCalled();
	});

	it("loads the channels on undo when they changed since", async () => {
		const stop = watchChannels();
		const undo = await hideGroups(client, "live", new Set(["News"]));
		client.setQueryData(channelsQuery().queryKey, [ESPN]);
		vi.mocked(getAllChannels).mockImplementation(async () => {
			expect(chooseGroups).toHaveBeenLastCalledWith(sent([NEWS1, NEWS2], false));
			return [BBC];
		});
		await undo();
		expect(listed()).toEqual([BBC]);
		stop();
	});

	it("puts the lists back when it fails", async () => {
		vi.mocked(chooseGroups).mockRejectedValue("locked");
		await expect(hideGroups(client, "live", new Set(["News"]))).rejects.toBe("locked");
		expect(listed()).toBe(ALL);
		expect(hiddenNames()).toEqual(["p1 live Old"]);
	});

	it("loads the channels when it fails and they changed since", async () => {
		const stop = watchChannels();
		vi.mocked(chooseGroups).mockImplementation(async () => {
			client.setQueryData(channelsQuery().queryKey, [ESPN]);
			throw "locked";
		});
		vi.mocked(getAllChannels).mockResolvedValue([BBC]);
		await expect(hideGroups(client, "live", new Set(["News"]))).rejects.toBe("locked");
		await vi.waitFor(() => expect(listed()).toEqual([BBC]));
		stop();
	});

	it("tells the providers and groups apart whose names run together", async () => {
		const [a, b] = [group("p", "liveNews"), group("plive", "News")];
		vi.mocked(getGroupChoices).mockResolvedValue({ groups: [a, b], hidingNew: [] });
		await hideGroups(client, "live", new Set(["News"]));
		expect(hiddenNames()).toEqual(["plive live News"]);
	});

	it("doesn't load the channels because the groups are loading", async () => {
		const stop = watchChannels();
		void client.prefetchQuery({
			queryKey: [...channelsQuery().queryKey, "other"],
			queryFn: () => new Promise(() => {}),
		});
		await hideGroups(client, "live", new Set(["News"]));
		expect(getAllChannels).not.toHaveBeenCalled();
		stop();
	});

	it("asks again for channels that were on their way, which may be from before", async () => {
		const early = deferred<Channel[]>();
		vi.mocked(getAllChannels).mockReturnValueOnce(early.promise).mockResolvedValue([ESPN]);
		const stop = watchChannels();
		void client.refetchQueries({ queryKey: channelsQuery().queryKey, exact: true });
		await hideGroups(client, "live", new Set(["News"]));
		early.resolve(ALL);
		await vi.waitFor(() => expect(listed()).toEqual([ESPN]));
		expect(getAllChannels).toHaveBeenCalledTimes(2);
		stop();
	});
});

describe("createGroupPicking", () => {
	beforeEach(async () => {
		await client.fetchQuery(groupChoicesQuery());
	});

	it("shows a choice at once and leaves the channels for the end", async () => {
		const picking = createGroupPicking(client);
		const saving = picking.set([NEWS1, OLD], true);
		expect(hiddenNames()).toEqual(["p1 live News", "p1 live Old"]);
		await saving;
		// Old was hidden already.
		expect(chooseGroups).toHaveBeenCalledExactlyOnceWith(sent([NEWS1], true));
		expect(listed()).toBe(ALL);

		await picking.finish(["p1", "p2"]);
		// Only that provider's, and only its live channels.
		expect(listed()).toEqual([{ ...CNN, groupHidden: true }, ESPN, SKY, FILM]);
		expect(getAllChannels).not.toHaveBeenCalled();
	});

	it("saves the choices in the order they're made", async () => {
		const first = deferred<void>();
		vi.mocked(chooseGroups).mockReturnValueOnce(first.promise);
		const picking = createGroupPicking(client);
		void picking.set([SPORTS], true);
		void picking.set([{ ...SPORTS, hidden: true }], false);
		await Promise.resolve();
		expect(chooseGroups).toHaveBeenCalledTimes(1);
		const done = picking.finish(["p1"]);
		first.resolve();
		await done;
		expect(chooseGroups).toHaveBeenLastCalledWith(sent([SPORTS], false));
		// It ended as it began.
		expect(listed()).toBe(ALL);
		expect(getAllChannels).not.toHaveBeenCalled();
	});

	it("loads the channels once when a group shows again", async () => {
		const stop = watchChannels();
		vi.mocked(getAllChannels).mockResolvedValue([ESPN]);
		const picking = createGroupPicking(client);
		await picking.set([OLD], false);
		await picking.set([NEWS1], true);
		await picking.finish(["p1", "p2"]);
		expect(getAllChannels).toHaveBeenCalledOnce();
		expect(listed()).toEqual([ESPN]);
		// The groups were up to date already.
		expect(getGroupChoices).toHaveBeenCalledOnce();
		stop();
	});

	it("says what's saved again when a choice fails, and goes on with the next", async () => {
		vi.mocked(chooseGroups).mockRejectedValueOnce("locked");
		const picking = createGroupPicking(client);
		const failed = picking.set([NEWS1], true);
		const next = picking.set([SPORTS], true);
		await expect(failed).rejects.toBe("locked");
		vi.mocked(getGroupChoices).mockResolvedValue({
			groups: [NEWS1, NEWS2, { ...SPORTS, hidden: true }, FILMS, OLD],
			hidingNew: [],
		});
		await next;
		await client.refetchQueries({ queryKey: groupChoicesQuery().queryKey });
		await picking.finish(["p1", "p2"]);
		expect(listed()).toEqual([BBC, CNN, SKY, FILM]);
	});

	it("does nothing without a choice", async () => {
		await createGroupPicking(client).finish(["p1"]);
		expect(listed()).toBe(ALL);
		expect(getAllChannels).not.toHaveBeenCalled();
	});
});
