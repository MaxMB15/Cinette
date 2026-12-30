// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeGroupSort } from "@/lib/player-prefs";
import { getGroupOrder } from "@/lib/tauri";
import { deferred } from "@/test/deferred";
import { createTestQueryClient, wrapperFor } from "@/test/query";
import { useSortedGroups } from "./useSortedGroups";

vi.mock("@/lib/tauri", () => ({ getGroupOrder: vi.fn() }));

const GROUPS = ["Kids", "News", "Sports"].map((name, i) => ({
	id: name,
	name,
	channelCount: i + 1,
}));
const SPORTS_FIRST = [...GROUPS].reverse();

const setUp = () =>
	renderHook(({ groups }) => useSortedGroups(groups, "live"), {
		initialProps: { groups: GROUPS },
		wrapper: wrapperFor(createTestQueryClient()),
	});

const keys = (result: ReturnType<typeof setUp>["result"]) =>
	result.current.sortPicks.map((pick) => pick.key);
const current = (result: ReturnType<typeof setUp>["result"]) =>
	result.current.sortPicks.find((pick) => pick.current)!.order;

describe("useSortedGroups", () => {
	beforeEach(() => {
		localStorage.clear();
		vi.mocked(getGroupOrder).mockReset();
		vi.mocked(getGroupOrder).mockResolvedValue(["News", "Sports", "Kids"]);
	});

	it("puts the largest group first until another way is picked", async () => {
		const { result } = setUp();
		expect(result.current.sorted).toEqual(SPORTS_FIRST);
		expect(current(result)).toBe("Largest first");
		act(() => writeGroupSort("size-reversed"));
		expect(result.current.sorted).toEqual(GROUPS);
		expect(current(result)).toBe("Smallest first");
	});

	it("follows the order the backend has for the content type", async () => {
		writeGroupSort("provider");
		const { result } = setUp();
		await waitFor(() =>
			expect(result.current.sorted.map((g) => g.name)).toEqual(["News", "Sports", "Kids"])
		);
		expect(getGroupOrder).toHaveBeenCalledExactlyOnceWith("live");
	});

	it("only leaves the provider's order out once the answer has none", async () => {
		const answer = deferred<string[]>();
		vi.mocked(getGroupOrder).mockReturnValue(answer.promise);
		const { result } = setUp();
		expect(keys(result)).toContain("provider");
		await act(async () => answer.resolve([]));
		await waitFor(() => expect(keys(result)).toEqual(["size", "name"]));
	});

	it("goes by name with a device that can't say", async () => {
		vi.mocked(getGroupOrder).mockRejectedValue(new Error("Invalid"));
		const { result } = setUp();
		await waitFor(() => expect(keys(result)).toEqual(["size", "name"]));
		act(() => writeGroupSort("provider"));
		expect(result.current.sorted).toEqual(GROUPS);
	});

	it("gives the same answer until something changes", async () => {
		const { result, rerender } = setUp();
		await waitFor(() => expect(getGroupOrder).toHaveBeenCalled());
		await act(async () => {});
		const { sorted, sortPicks } = result.current;
		rerender({ groups: GROUPS });
		expect(result.current.sorted).toBe(sorted);
		expect(result.current.sortPicks).toBe(sortPicks);
		rerender({ groups: GROUPS.slice(1) });
		expect(result.current.sorted).toHaveLength(2);
	});
});
