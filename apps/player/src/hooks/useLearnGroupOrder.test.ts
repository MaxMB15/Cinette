// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useQuery } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { channelsQuery, groupOrderQuery } from "@/lib/queries";
import { getGroupOrder, learnGroupOrder } from "@/lib/tauri";
import { deferred } from "@/test/deferred";
import { createTestQueryClient, wrapperFor } from "@/test/query";
import { useLearnGroupOrder } from "./useLearnGroupOrder";

vi.mock("@/lib/tauri", () => ({ getGroupOrder: vi.fn(), learnGroupOrder: vi.fn() }));

/** The order a screen shows, with the hook running beside it. */
const setUp = () => {
	const client = createTestQueryClient();
	client.setQueryData(channelsQuery().queryKey, []);
	const view = renderHook(
		() => {
			useLearnGroupOrder();
			return useQuery(groupOrderQuery("live")).data;
		},
		{ wrapper: wrapperFor(client) }
	);
	return { ...view, client };
};

describe("useLearnGroupOrder", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(getGroupOrder).mockResolvedValueOnce([]).mockResolvedValue(["Sports"]);
	});
	afterEach(cleanup);

	it("loads the order again once it learned one, and not the channels", async () => {
		const learned = deferred<boolean>();
		vi.mocked(learnGroupOrder).mockReturnValue(learned.promise);
		const { result, rerender, client } = setUp();
		await waitFor(() => expect(result.current).toEqual([]));
		await act(async () => learned.resolve(true));
		await waitFor(() => expect(result.current).toEqual(["Sports"]));
		expect(client.getQueryState(channelsQuery().queryKey)?.isInvalidated).toBe(false);
		rerender();
		expect(learnGroupOrder).toHaveBeenCalledOnce();
	});

	it.each([
		[
			"there's nothing to learn",
			(answer: ReturnType<typeof deferred<boolean>>) => answer.resolve(false),
		],
		[
			"it fails",
			(answer: ReturnType<typeof deferred<boolean>>) => answer.reject(new Error("offline")),
		],
	])("leaves it when %s", async (_, settle) => {
		const learned = deferred<boolean>();
		vi.mocked(learnGroupOrder).mockReturnValue(learned.promise);
		const { result } = setUp();
		await waitFor(() => expect(result.current).toEqual([]));
		await act(async () => settle(learned));
		expect(getGroupOrder).toHaveBeenCalledOnce();
	});
});
