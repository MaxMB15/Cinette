// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useState } from "react";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { useChannels } from "@/hooks/useChannels";
import { useLatestRef } from "@/hooks/useLatestRef";
import { hideGroups } from "@/lib/group-choices";
import { channelsQuery, groupChoicesQuery } from "@/lib/queries";
import type { Category, ContentKind } from "@/lib/types";

/** What was hidden last, to say so and take it back. */
export interface HiddenLast {
	/** What was hidden, such as "US| News" or "2 US groups", or why it wasn't. */
	text: string;
	/** Where it was, by how many of the groups that are left come before it. */
	at: number;
	/** Shows it again. Not there when hiding failed. */
	undo?: () => void;
}

/** Hides groups of one kind from the page they're on, and takes the last time back. */
export const useHideGroups = (contentType: ContentKind) => {
	const queryClient = useQueryClient();
	const [last, setLast] = useState<HiddenLast | null>(null);
	/**
	 * Hides `these`, picked on `group` of the ones the page lists. `text` is
	 * what they're called. Returns the group to go on with, which is `group`
	 * itself or the next one that's left, if any is.
	 */
	const hide = (
		groups: readonly Category[],
		group: Category,
		these: readonly Category[],
		text: string
	): Category | undefined => {
		const names = new Set(these.map((g) => g.id));
		const left = (g: Category) => !names.has(g.id);
		const place = groups.indexOf(group);
		const at = groups.slice(0, place).filter(left).length;
		const hidden = hideGroups(queryClient, contentType, names);
		const failed = (text: string) => () => setLast({ text, at });
		const undo = () => {
			setLast(null);
			hidden
				.then((showAgain) => showAgain())
				.catch(failed("Couldn't show them again. Try it in Choose groups."));
		};
		setLast({ text, at, undo });
		hidden.catch(failed("Couldn't hide them. Try again."));
		return groups.slice(place).find(left) ?? [...groups].reverse().find(left);
	};
	return { hide, last, dismiss: () => setLast(null) };
};

/** How long what was hidden waits in its place to be taken back. */
export const HIDDEN_LIFE = 8_000;

/** Calls `onGone` when the time to take `last` back is up. A change of `restart` starts it again. */
export const useHiddenLife = (last: HiddenLast | null, restart: unknown, onGone: () => void) => {
	const undo = last?.undo;
	const goneRef = useLatestRef(onGone);
	useEffect(() => {
		if (!undo) return;
		const timer = setTimeout(() => goneRef.current(), HIDDEN_LIFE);
		return () => clearTimeout(timer);
	}, [undo, restart, goneRef]);
};

/**
 * Whether any group is hidden, of one kind or of any. It's for a list with
 * little or nothing in it, which may be why, so it only looks when `ask` is
 * set. `checking` until that's known, or while the channels load.
 */
export const useHiddenGroups = (ask: boolean, contentType?: ContentKind) => {
	const { initialized, providers } = useChannels();
	const loading = useIsFetching({ queryKey: channelsQuery().queryKey, exact: true }) > 0;
	const { data, isLoading } = useQuery({
		...groupChoicesQuery(),
		// Counting a big library's groups would hold up its first load.
		enabled: ask && initialized && providers.length > 0 && !loading,
	});
	const hidden = data?.groups.some(
		(g) => g.hidden && (!contentType || g.contentType === contentType)
	);
	return {
		anyHidden: ask && !loading && hidden === true,
		checking: ask && (loading || isLoading),
	};
};
