// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { useChannels } from "@/hooks/useChannels";
import { hideGroups } from "@/lib/group-choices";
import { channelsQuery, groupChoicesQuery } from "@/lib/queries";
import type { ContentKind } from "@/lib/types";

/** What was hidden last, for the notice that says so. */
export interface HiddenLast {
	/** Such as "US| News is hidden", or why it isn't. */
	text: string;
	/** Shows it again. Not there when hiding failed. */
	undo?: () => void;
}

/** Hides groups of one kind from the page they're on, and takes the last time back. */
export const useHideGroups = (contentType: ContentKind) => {
	const queryClient = useQueryClient();
	const [last, setLast] = useState<HiddenLast | null>(null);
	/** Hides the groups called `names`. `text` says so. */
	const hide = (names: readonly string[], text: string) => {
		const hidden = hideGroups(queryClient, contentType, new Set(names));
		const failed = (text: string) => () => setLast({ text });
		const undo = () => {
			setLast(null);
			hidden
				.then((showAgain) => showAgain())
				.catch(failed("Couldn't show them again. Try it in Choose groups."));
		};
		setLast({ text, undo });
		hidden.catch(failed("Couldn't hide them. Try again."));
	};
	return { hide, last, dismiss: () => setLast(null) };
};

/**
 * Whether a list with nothing in it (`empty`) is empty because every group of
 * its kind is hidden. Without a kind, groups of any kind count. `checking`
 * until that's known, or while the channels load.
 */
export const useAllHidden = (empty: boolean, contentType?: ContentKind) => {
	const { initialized, providers } = useChannels();
	const loading = useIsFetching({ queryKey: channelsQuery().queryKey, exact: true }) > 0;
	const { data, isLoading } = useQuery({
		...groupChoicesQuery(),
		// Counting a big library's groups would hold up its first load.
		enabled: empty && initialized && providers.length > 0 && !loading,
	});
	const hidden = data?.groups.some(
		(g) => g.hidden && (!contentType || g.contentType === contentType)
	);
	return {
		allHidden: empty && !loading && hidden === true,
		checking: empty && (loading || isLoading),
	};
};
