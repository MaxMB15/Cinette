// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { GROUP_ORDERS } from "@/lib/queries";
import { learnGroupOrder } from "@/lib/tauri";

/**
 * Gets the order of the groups of providers that last refreshed before Cinette
 * saved it, once as the app starts. When it fails, the next start tries again.
 */
export const useLearnGroupOrder = () => {
	const queryClient = useQueryClient();
	useEffect(
		() => {
			learnGroupOrder()
				.then((learned) => {
					if (learned) void queryClient.invalidateQueries(GROUP_ORDERS);
				})
				.catch(() => {});
		},
		// Stryker disable next-line ArrayDeclaration: the app has one client for as long as it runs.
		[queryClient]
	);
};
