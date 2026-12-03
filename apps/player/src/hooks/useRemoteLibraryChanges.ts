// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useQueryClient } from "@tanstack/react-query";
import { useTauriEvent } from "@/hooks/useRemoteTarget";
import { remoteSource } from "@/lib/library";
import { showFavorite } from "@/lib/queries";

/**
 * A part of the controlled device's library that changed there, by its own
 * screens or by a controller. Each other part is named by its queries' key.
 */
export type LibraryChange =
	| { part: "favorite"; id: string; favorite: boolean }
	| { part: "history" | "pinnedGroups" | "channels" | "providers" };

/**
 * Keeps this device's copy of the library of the device it controls up to
 * date. Mounted once, in `App`, so a list on a page that isn't open loads
 * again when the page opens.
 */
export const useRemoteLibraryChanges = (): void => {
	const queryClient = useQueryClient();
	useTauriEvent<{ link: number; change: LibraryChange }>(
		"remote://link-library-changed",
		({ link, change }) => {
			const source = remoteSource(link);
			if (change.part === "favorite") {
				showFavorite(queryClient, source, change.id, change.favorite);
			} else {
				void queryClient.invalidateQueries({ queryKey: [source, change.part] });
			}
		}
	);
};
