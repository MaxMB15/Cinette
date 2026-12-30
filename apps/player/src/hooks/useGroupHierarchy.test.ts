// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createTestQueryClient, wrapperFor } from "@/test/query";
import { deferred } from "@/test/deferred";
import { groupHierarchyQuery } from "@/lib/queries";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/tauri", () => ({
	getGroupHierarchy: vi.fn(),
	getPinnedGroups: vi.fn(),
	pinGroup: vi.fn(),
	unpinGroup: vi.fn(),
}));

import { useGroupHierarchy } from "./useGroupHierarchy";
import { getGroupHierarchy, getPinnedGroups, pinGroup, unpinGroup } from "@/lib/tauri";
import type { GroupHierarchyEntry, PinnedGroup } from "@/lib/types";

const mockGetHierarchy = vi.mocked(getGroupHierarchy);
const mockGetPinned = vi.mocked(getPinnedGroups);

/** The groups with channels. */
const TITLES = ["US: Sports", "US: News", "Misc"];

describe("useGroupHierarchy", () => {
	afterEach(cleanup);

	beforeEach(() => {
		vi.clearAllMocks();
		mockGetHierarchy.mockResolvedValue([
			{
				providerId: "p1",
				contentType: "live",
				groupName: "US: Sports",
				superCategory: "United States",
				sortOrder: 0,
				isUserOverride: false,
			},
			{
				providerId: "p1",
				contentType: "live",
				groupName: "US: News",
				superCategory: "United States",
				sortOrder: 100,
				isUserOverride: false,
			},
			{
				providerId: "p1",
				contentType: "live",
				groupName: "Misc",
				superCategory: null,
				sortOrder: 200,
				isUserOverride: false,
			},
		]);
		mockGetPinned.mockResolvedValue([]);
	});

	it("loads hierarchy and derives super-categories", async () => {
		const { result } = renderHook(() => useGroupHierarchy("p1", "live", TITLES), {
			wrapper: wrapperFor(),
		});
		await waitFor(() => expect(result.current.loaded).toBe(true));

		expect(result.current.superCategories).toEqual(["United States"]);
		expect(result.current.topLevelGroups).toEqual(["Misc"]);
		expect(result.current.getGroupsForCategory("United States")).toEqual([
			"US: Sports",
			"US: News",
		]);
	});

	it("leaves out saved and pinned groups with no channels to show", async () => {
		mockGetPinned.mockResolvedValue([pinned("Misc", 0), pinned("US: News", 100)]);
		const shown = ["US: News"];
		const { result } = renderHook(() => useGroupHierarchy("p1", "live", shown), {
			wrapper: wrapperFor(),
		});
		await waitFor(() => expect(result.current.loaded).toBe(true));
		expect(result.current.entries.map((e) => e.groupName)).toEqual(["US: News"]);
		expect(result.current.pinnedGroups.map((p) => p.groupName)).toEqual(["US: News"]);
	});

	const pinned = (groupName: string, sortOrder: number): PinnedGroup => ({
		providerId: "p1",
		contentType: "live",
		groupName,
		sortOrder,
	});

	it("puts the first pinned group at the top of the order", async () => {
		const { result } = renderHook(() => useGroupHierarchy("p1", "live", TITLES), {
			wrapper: wrapperFor(),
		});
		await waitFor(() => expect(result.current.loaded).toBe(true));
		mockGetPinned.mockResolvedValueOnce([pinned("Misc", 0)]);

		await act(() => result.current.pinGroup("Misc"));

		expect(pinGroup).toHaveBeenCalledWith("p1", "live", "Misc", 0);
		expect(result.current.isPinned("Misc")).toBe(true);
		expect(result.current.isPinned("US: News")).toBe(false);
	});

	it("pins a group after the last pinned one", async () => {
		mockGetPinned.mockResolvedValue([pinned("Misc", 0), pinned("US: News", 250)]);
		const { result } = renderHook(() => useGroupHierarchy("p1", "live", TITLES), {
			wrapper: wrapperFor(),
		});
		await waitFor(() => expect(result.current.pinnedGroups).toHaveLength(2));

		await act(() => result.current.pinGroup("US: Sports"));

		expect(pinGroup).toHaveBeenCalledWith("p1", "live", "US: Sports", 350);
		// Only the pinned list loads again. Pinning doesn't change the categories.
		expect(mockGetPinned).toHaveBeenCalledTimes(2);
		expect(mockGetHierarchy).toHaveBeenCalledTimes(1);
	});

	it("unpins a group and reloads the pinned list", async () => {
		mockGetPinned.mockResolvedValueOnce([pinned("Misc", 0)]);
		const { result } = renderHook(() => useGroupHierarchy("p1", "live", TITLES), {
			wrapper: wrapperFor(),
		});
		await waitFor(() => expect(result.current.isPinned("Misc")).toBe(true));

		await act(() => result.current.unpinGroup("Misc"));

		expect(unpinGroup).toHaveBeenCalledWith("p1", "live", "Misc");
		expect(result.current.isPinned("Misc")).toBe(false);
		expect(result.current.pinnedGroups).toEqual([]);
	});

	it("shares the loaded lists with every reader of the same provider and type", async () => {
		const wrapper = wrapperFor();
		const first = renderHook(() => useGroupHierarchy("p1", "live", TITLES), { wrapper });
		await waitFor(() => expect(first.result.current.loaded).toBe(true));
		const second = renderHook(() => useGroupHierarchy("p1", "live", TITLES), { wrapper });

		expect(second.result.current.loaded).toBe(true);
		expect(mockGetHierarchy).toHaveBeenCalledTimes(1);
		expect(mockGetPinned).toHaveBeenCalledTimes(1);

		const movies = renderHook(() => useGroupHierarchy("p1", "movie"), { wrapper });
		await waitFor(() => expect(movies.result.current.loaded).toBe(true));
		expect(mockGetHierarchy).toHaveBeenLastCalledWith("p1", "movie");
	});

	it("starts empty and counts as loaded only once both lists are in", async () => {
		const pinnedLoad = deferred<PinnedGroup[]>();
		mockGetPinned.mockReturnValue(pinnedLoad.promise);
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const { result } = renderHook(() => useGroupHierarchy("p1", "live", TITLES), {
			wrapper: wrapperFor(),
		});
		expect(result.current.entries).toEqual([]);
		expect(result.current.pinnedGroups).toEqual([]);
		await waitFor(() => expect(result.current.hasHierarchy).toBe(true));

		expect(result.current.loaded).toBe(false);
		await act(async () => pinnedLoad.resolve([]));
		expect(result.current.loaded).toBe(true);
		// Nothing failed, so nothing is logged.
		expect(logged).not.toHaveBeenCalled();
		logged.mockRestore();
	});

	it("pins and unpins in the content type it shows now", async () => {
		const { result, rerender } = renderHook(
			({ type }: { type: string }) => useGroupHierarchy("p1", type),
			{ initialProps: { type: "live" }, wrapper: wrapperFor() }
		);
		await waitFor(() => expect(result.current.loaded).toBe(true));
		rerender({ type: "movie" });
		await waitFor(() => expect(result.current.loaded).toBe(true));
		mockGetPinned.mockClear();

		await act(() => result.current.pinGroup("Drama"));
		await act(() => result.current.unpinGroup("Drama"));

		expect(pinGroup).toHaveBeenCalledWith("p1", "movie", "Drama", 0);
		expect(unpinGroup).toHaveBeenCalledWith("p1", "movie", "Drama");
		expect(mockGetPinned.mock.calls).toEqual([
			["p1", "movie"],
			["p1", "movie"],
		]);
	});

	it("shows no group while it isn't told which ones have channels", async () => {
		const { result } = renderHook(() => useGroupHierarchy("p1", "live"), {
			wrapper: wrapperFor(),
		});
		await waitFor(() => expect(result.current.loaded).toBe(true));
		expect(result.current.superCategories).toEqual([]);
		expect(result.current.topLevelGroups).toEqual([]);
	});

	it("does nothing until a provider is chosen", async () => {
		const { result } = renderHook(() => useGroupHierarchy(null, "live"), {
			wrapper: wrapperFor(),
		});

		await act(() => result.current.pinGroup("Misc"));
		await act(() => result.current.unpinGroup("Misc"));

		expect(mockGetHierarchy).not.toHaveBeenCalled();
		expect(mockGetPinned).not.toHaveBeenCalled();
		expect(pinGroup).not.toHaveBeenCalled();
		expect(unpinGroup).not.toHaveBeenCalled();
		expect(result.current.loaded).toBe(false);
		expect(result.current.hasHierarchy).toBe(false);
	});

	it("logs a failed load and still counts as loaded with no groups", async () => {
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		const failure = new Error("database locked");
		mockGetHierarchy.mockRejectedValueOnce(failure);
		try {
			const { result } = renderHook(() => useGroupHierarchy("p1", "live", TITLES), {
				wrapper: wrapperFor(),
			});
			await waitFor(() => expect(result.current.loaded).toBe(true));

			expect(consoleError).toHaveBeenCalledWith("Failed to load group hierarchy:", failure);
			expect(result.current.entries).toEqual([]);
			expect(result.current.hasHierarchy).toBe(false);
		} finally {
			consoleError.mockRestore();
		}
	});

	it("stays loaded while a hierarchy that failed its first load loads again", async () => {
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		mockGetHierarchy.mockRejectedValueOnce(new Error("database locked"));
		const client = createTestQueryClient();
		const seen: boolean[] = [];
		try {
			const { result } = renderHook(
				() => {
					const value = useGroupHierarchy("p1", "live", TITLES);
					seen.push(value.loaded);
					return value;
				},
				{ wrapper: wrapperFor(client) }
			);
			await waitFor(() => expect(result.current.loaded).toBe(true));

			const again = deferred<GroupHierarchyEntry[]>();
			mockGetHierarchy.mockReturnValueOnce(again.promise);
			let reload!: Promise<void>;
			act(() => {
				reload = client.invalidateQueries({
					queryKey: groupHierarchyQuery("p1", "live").queryKey,
				});
			});
			await waitFor(() => expect(mockGetHierarchy).toHaveBeenCalledTimes(2));
			expect(result.current.loaded).toBe(true);
			await act(async () => {
				again.resolve([]);
				await reload;
			});

			expect(seen.slice(seen.indexOf(true))).not.toContain(false);
		} finally {
			consoleError.mockRestore();
		}
	});

	it("shows a group pinned while the computer is offline", async () => {
		const { result } = renderHook(() => useGroupHierarchy("p1", "live", TITLES), {
			wrapper: wrapperFor(),
		});
		await waitFor(() => expect(result.current.loaded).toBe(true));
		act(() => {
			window.dispatchEvent(new Event("offline"));
		});
		try {
			mockGetPinned.mockResolvedValueOnce([pinned("Misc", 0)]);

			await act(() => result.current.pinGroup("Misc"));

			expect(mockGetPinned).toHaveBeenCalledTimes(2);
			expect(result.current.isPinned("Misc")).toBe(true);
		} finally {
			act(() => {
				window.dispatchEvent(new Event("online"));
			});
		}
	});
});
