// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useChannels, useProviderIds } from "@/hooks/useChannels";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useSortedGroups } from "@/hooks/useSortedGroups";
import { createGroupPicking } from "@/lib/group-choices";
import { byPrefix, type PrefixGroups } from "@/lib/group-prefix";
import { groupChoicesQuery } from "@/lib/queries";
import { setHideNewGroups } from "@/lib/tauri";
import type { Category, ContentKind, ProviderGroup } from "@/lib/types";

/** What one thing of each kind is called. */
export const KIND_NOUNS: Readonly<Record<ContentKind, string>> = {
	live: "channel",
	movie: "movie",
	series: "show",
};

/** A group to pick, called as the channel lists call it. */
export type PickableGroup = Category & { group: ProviderGroup };

/** Whether all, some or none of `groups` show. */
export const shownState = (groups: readonly PickableGroup[]): "all" | "some" | "none" => {
	const shown = groups.filter(({ group }) => !group.hidden).length;
	if (shown === 0) return "none";
	return shown === groups.length ? "all" : "some";
};

/** How many of `groups` show, such as "2 of 41". */
export const shownOf = (groups: readonly PickableGroup[]): string =>
	`${groups.filter(({ group }) => !group.hidden).length} of ${groups.length}`;

/** The groups whose names start alike, or all of them. */
export interface PickerPart {
	label: string;
	/** What to call them, such as "US groups". */
	noun: string;
	groups: readonly PickableGroup[];
}

/** All the groups first, then those that start alike. */
const partsOf = (
	groups: readonly PickableGroup[],
	prefixes: readonly PrefixGroups<PickableGroup>[]
): PickerPart[] => [
	{ label: "All groups", noun: "groups", groups },
	...prefixes.map(({ prefix, groups }) => ({
		label: prefix ?? "Other",
		noun: `${prefix ?? "other"} groups`,
		groups,
	})),
];

// Stryker disable next-line ArrayDeclaration: a group of no provider and no kind is filtered out, so it reaches no one.
const NO_GROUPS: ProviderGroup[] = [];

/**
 * Picking which groups of a provider show, on a TV and elsewhere. The channel
 * lists change once, when the picker closes.
 */
export const useGroupPicker = (kind: ContentKind) => {
	const queryClient = useQueryClient();
	const { providers } = useChannels();
	const { data, isError } = useQuery(groupChoicesQuery());
	const [chosen, setChosen] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);

	const [picking] = useState(() => createGroupPicking(queryClient));
	const idsRef = useLatestRef(useProviderIds());
	useEffect(
		() => () => void picking.finish(idsRef.current),
		// Stryker disable next-line ArrayDeclaration: both stay the same while the picker is open, so the effect runs once either way.
		[picking, idsRef]
	);

	const all = data?.groups ?? NO_GROUPS;
	const withGroups = providers.filter((p) => all.some((g) => g.providerId === p.id));
	const provider = withGroups.find((p) => p.id === chosen) ?? withGroups[0];
	const providerId = provider?.id;
	const groups = useMemo(
		() =>
			all
				.filter((g) => g.providerId === providerId && g.contentType === kind)
				.map((group): PickableGroup => ({
					id: group.name,
					name: group.name || "No group",
					channelCount: group.channelCount,
					group,
				})),
		[all, providerId, kind]
	);
	const { sorted } = useSortedGroups(groups, kind);
	const parts = useMemo(() => partsOf(sorted, byPrefix(sorted)), [sorted]);

	/** Runs a change, and says so when it fails. */
	const attempt = (change: Promise<void>) => {
		setFailed(false);
		void change.catch(() => setFailed(true));
	};
	const set = (picked: readonly PickableGroup[], hidden: boolean) =>
		attempt(
			picking.set(
				picked.map(({ group }) => group),
				hidden
			)
		);
	const hidesNew = data?.hidingNew.some((id) => id === providerId) === true;

	return {
		/** The groups are loading, or couldn't load. */
		loading: !data && !isError,
		failed: failed || isError,
		providers: withGroups,
		provider,
		setProvider: setChosen,
		groups: sorted,
		/** The first has every group. There are no others when no groups start alike. */
		parts,
		set,
		/** Shows this group and hides the rest of its kind. */
		only: (one: PickableGroup) => {
			set(
				sorted.filter((g) => g !== one),
				true
			);
			set([one], false);
		},
		hidesNew,
		/** Only for when there's a provider. */
		setHidesNew: (hide: boolean) => {
			const { id } = provider;
			const { queryKey } = groupChoicesQuery();
			attempt(
				setHideNewGroups(id, hide).then(() => {
					queryClient.setQueryData(
						queryKey,
						(prev) =>
							prev && {
								...prev,
								hidingNew: hide
									? [...prev.hidingNew, id]
									: prev.hidingNew.filter((other) => other !== id),
							}
					);
				})
			);
		},
	};
};
