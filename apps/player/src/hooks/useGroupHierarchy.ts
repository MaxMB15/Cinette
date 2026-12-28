// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { libraryOf } from "@/lib/library";
import { groupHierarchyQuery, pinnedGroupsQuery } from "@/lib/queries";
import { useLibrarySource } from "@/hooks/useLibrary";
import { superCategoryNames, withUnsavedGroups } from "@/lib/group-hierarchy";
import type { GroupHierarchyEntry, PinnedGroup } from "@/lib/types";

// The lists before they load, or when they fail to, kept the same between renders.
const NO_ENTRIES: GroupHierarchyEntry[] = [];
const NO_PINNED: PinnedGroup[] = [];
const NO_TITLES: string[] = [];

/**
 * The categories and pinned groups for one content type. `titles` are the
 * groups that have channels, so the ones that aren't saved with a category
 * still show. Keep the list the same between renders.
 */
export const useGroupHierarchy = (
	providerId: string | null,
	contentType: string,
	titles: string[] = NO_TITLES
) => {
	const queryClient = useQueryClient();
	const source = useLibrarySource();
	// No provider is chosen yet, so nothing loads. The key is never fetched.
	// Stryker disable next-line StringLiteral: no query loads without a provider, so its placeholder id is never seen.
	const id = providerId ?? "";
	const hierarchyResult = useQuery({
		...groupHierarchyQuery(id, contentType, source),
		enabled: providerId !== null,
	});
	const pinnedResult = useQuery({
		...pinnedGroupsQuery(id, contentType, source),
		enabled: providerId !== null,
	});
	const savedEntries = hierarchyResult.data ?? NO_ENTRIES;
	// A saved group whose channels are all hidden or gone has nothing to show.
	const shown = useMemo(() => new Set(titles), [titles]);
	const entries = useMemo(
		() => withUnsavedGroups(savedEntries, titles).filter((e) => shown.has(e.groupName)),
		[savedEntries, titles, shown]
	);
	const pinnedGroups = useMemo(
		() => (pinnedResult.data ?? NO_PINNED).filter((p) => shown.has(p.groupName)),
		[pinnedResult.data, shown]
	);
	// A list that failed to load counts as loaded, with no groups. Without a
	// provider neither loads, so nothing counts as loaded. isFetched stays true
	// once a load has answered, where isPending comes back while a list that
	// failed loads again.
	const loaded = hierarchyResult.isFetched && pinnedResult.isFetched;

	const failure = hierarchyResult.error ?? pinnedResult.error;
	useEffect(() => {
		if (failure) console.error("Failed to load group hierarchy:", failure);
	}, [failure]);

	const superCategories = useMemo(() => superCategoryNames(entries), [entries]);

	const topLevelGroups = useMemo(
		() => entries.filter((e) => !e.superCategory).map((e) => e.groupName),
		[entries]
	);

	const getGroupsForCategory = useCallback(
		(category: string) =>
			entries.filter((e) => e.superCategory === category).map((e) => e.groupName),
		[entries]
	);

	const hasHierarchy = superCategories.length > 0;

	// Pinning only changes the pinned list, so only that loads again.
	const reloadPinned = useCallback(
		(id: string) =>
			queryClient.invalidateQueries({
				queryKey: pinnedGroupsQuery(id, contentType, source).queryKey,
			}),
		[queryClient, contentType, source]
	);

	const pinGroup = useCallback(
		async (groupName: string) => {
			if (!providerId) return;
			const nextOrder =
				pinnedGroups.length > 0 ? pinnedGroups[pinnedGroups.length - 1].sortOrder + 100 : 0;
			await libraryOf(source).pinGroup(providerId, contentType, groupName, nextOrder);
			await reloadPinned(providerId);
		},
		[providerId, contentType, pinnedGroups, reloadPinned, source]
	);

	const unpinGroup = useCallback(
		async (groupName: string) => {
			if (!providerId) return;
			await libraryOf(source).unpinGroup(providerId, contentType, groupName);
			await reloadPinned(providerId);
		},
		[providerId, contentType, reloadPinned, source]
	);

	const isPinned = useCallback(
		(groupName: string) => pinnedGroups.some((p) => p.groupName === groupName),
		[pinnedGroups]
	);

	return {
		entries,
		pinnedGroups,
		loaded,
		superCategories,
		topLevelGroups,
		hasHierarchy,
		getGroupsForCategory,
		pinGroup,
		unpinGroup,
		isPinned,
	};
};
