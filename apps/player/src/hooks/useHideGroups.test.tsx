// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { channelsQuery, groupChoicesQuery } from "@/lib/queries";
import { getAllChannels } from "@/lib/tauri";
import { deferred } from "@/test/deferred";
import { makeGroup } from "@/test/group-fixtures";
import { createTestQueryClient, wrapperFor } from "@/test/query";
import type { Channel } from "@/lib/types";
import { useHiddenGroups } from "./useHideGroups";

vi.mock("@/hooks/useChannels", () => ({
	useChannels: () => ({ providers: [{ id: "p1" }], initialized: true }),
}));
vi.mock("@/lib/tauri", () => ({ getAllChannels: vi.fn(), getGroupChoices: vi.fn() }));

const HIDDEN = { groups: [makeGroup("News", { hidden: true })], hidingNew: [] };

describe("useHiddenGroups", () => {
	const setUp = (ask: boolean) => {
		const client = createTestQueryClient();
		client.setQueryData(groupChoicesQuery().queryKey, HIDDEN);
		const view = renderHook(() => useHiddenGroups(ask, "live"), {
			wrapper: wrapperFor(client),
		});
		return { client, view };
	};
	beforeEach(() => vi.clearAllMocks());

	it("only says so when it's asked", () => {
		expect(setUp(true).view.result.current).toEqual({ anyHidden: true, checking: false });
		expect(setUp(false).view.result.current).toEqual({ anyHidden: false, checking: false });
	});

	it("doesn't know while the channels load", async () => {
		const answer = deferred<Channel[]>();
		vi.mocked(getAllChannels).mockReturnValue(answer.promise);
		const { client, view } = setUp(true);
		act(() => void client.prefetchQuery(channelsQuery()));
		await waitFor(() =>
			expect(view.result.current).toEqual({ anyHidden: false, checking: true })
		);
		await act(async () => answer.resolve([]));
		await waitFor(() => expect(view.result.current.anyHidden).toBe(true));
	});
});
