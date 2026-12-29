// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

// Hiding and showing groups. The page takes a hidden group's channels out of
// the lists it has, since a big library takes a TV many seconds to load.

import type { QueryClient } from "@tanstack/react-query";
import { channelsQuery, groupChoicesQuery, liveChannelsQuery } from "./queries";
import { providerOf } from "./recordings";
import { chooseGroups } from "./tauri";
import type { Channel, ContentKind, ProviderGroup } from "./types";

/**
 * Takes the channels `gone` picks out of this device's loaded lists. A
 * favorite stays, marked as from a hidden group. Returns how to put the old
 * lists back, which does nothing and says false when they changed meanwhile.
 */
export const leaveOut = (
	client: QueryClient,
	gone: (channel: Channel) => boolean
): (() => boolean) => {
	const edits = [channelsQuery().queryKey, liveChannelsQuery().queryKey].map((key) => {
		const before = client.getQueryData<Channel[]>(key);
		const after = before?.flatMap((ch) => {
			if (!gone(ch)) return ch;
			return ch.isFavorite ? { ...ch, groupHidden: true } : [];
		});
		client.setQueryData<Channel[]>(key, after);
		return { key, before, after };
	});
	return () => {
		if (edits.some(({ key, after }) => client.getQueryData(key) !== after)) return false;
		for (const { key, before } of edits) client.setQueryData<Channel[]>(key, before);
		return true;
	};
};

/** Loads the channels again, in place of a load that's on its way. */
export const reloadChannels = (client: QueryClient): Promise<void> =>
	client.refetchQueries({ queryKey: channelsQuery().queryKey, exact: true });

const channelsLoading = (client: QueryClient): boolean =>
	client.isFetching({ queryKey: channelsQuery().queryKey, exact: true }) > 0;

/** Names one provider's group of one kind. */
const keyOf = (providerId: string | undefined, contentType: string, name: string): string =>
	[providerId, contentType, name].join("\0");
const groupKey = (g: ProviderGroup): string => keyOf(g.providerId, g.contentType, g.name);

/** Shows in the loaded groups whether `groups` are hidden. */
const markHidden = (client: QueryClient, groups: readonly ProviderGroup[], hidden: boolean) => {
	const keys = new Set(groups.map(groupKey));
	client.setQueryData(
		groupChoicesQuery().queryKey,
		(prev) =>
			prev && {
				...prev,
				groups: prev.groups.map((g) => (keys.has(groupKey(g)) ? { ...g, hidden } : g)),
			}
	);
};

const save = (groups: readonly ProviderGroup[], hidden: boolean): Promise<void> =>
	chooseGroups(
		groups.map(({ providerId, contentType, name }) => ({
			providerId,
			contentType,
			name,
			hidden,
		}))
	);

/**
 * Hides every provider's groups of one kind that have one of these names.
 * The page leaves them out before the backend has saved it, and puts them
 * back if that fails. Resolves with how to show them again.
 */
export const hideGroups = async (
	client: QueryClient,
	contentType: ContentKind,
	names: ReadonlySet<string>
): Promise<() => Promise<void>> => {
	const putBack = leaveOut(
		client,
		(ch) => ch.contentType === contentType && names.has(ch.groupTitle)
	);
	const hide = async (): Promise<ProviderGroup[]> => {
		const { groups } = await client.ensureQueryData(groupChoicesQuery());
		const shown = groups.filter(
			(g) => !g.hidden && g.contentType === contentType && names.has(g.name)
		);
		await save(shown, true);
		return shown;
	};
	const hidden = await hide().catch((e) => {
		if (!putBack()) void reloadChannels(client);
		throw e;
	});
	markHidden(client, hidden, true);
	// The list on its way may have been read before this was saved.
	if (channelsLoading(client)) void reloadChannels(client);
	return async () => {
		const back = putBack();
		await save(hidden, false);
		markHidden(client, hidden, false);
		if (!back) await reloadChannels(client);
	};
};

/** The choices made while the viewer picks groups. */
export interface GroupPicking {
	/** Hides or shows `groups`, those that aren't yet. */
	set: (groups: readonly ProviderGroup[], hidden: boolean) => Promise<void>;
	/**
	 * Brings the channel lists up to date. Groups that are hidden now leave
	 * them. Any that show now load the lists again, once.
	 */
	finish: (providerIds: string[]) => Promise<void>;
}

/**
 * Saves the choices one after the other, and shows them in the loaded groups
 * at once. The channel lists wait for the end.
 */
export const createGroupPicking = (client: QueryClient): GroupPicking => {
	/** Whether the groups that changed were hidden at the start. */
	const before = new Map<string, boolean>();
	let saved = Promise.resolve();
	return {
		set: (groups, hidden) => {
			const changed = groups.filter((g) => g.hidden !== hidden);
			for (const g of changed) {
				if (!before.has(groupKey(g))) before.set(groupKey(g), g.hidden);
			}
			markHidden(client, changed, hidden);
			const saving = saved.then(() => save(changed, hidden));
			// The groups then say what's saved again.
			saved = saving.catch(() =>
				client.refetchQueries({ queryKey: groupChoicesQuery().queryKey })
			);
			return saving;
		},
		finish: async (providerIds) => {
			await saved;
			// Stryker disable next-line ArrayDeclaration: nothing was picked while no groups were there, so none of these counts as changed.
			const groups = client.getQueryData(groupChoicesQuery().queryKey)?.groups ?? [];
			const changed = groups.filter((g) => before.get(groupKey(g)) === !g.hidden);
			if (changed.length === 0) return;
			const hidden = changed.filter((g) => g.hidden);
			const keys = new Set(hidden.map(groupKey));
			// Finding a channel's provider takes longer than looking here first.
			const names = new Set(hidden.map((g) => g.name));
			leaveOut(
				client,
				(ch) =>
					names.has(ch.groupTitle) &&
					keys.has(keyOf(providerOf(ch.id, providerIds), ch.contentType, ch.groupTitle))
			);
			if (channelsLoading(client) || hidden.length < changed.length) {
				await reloadChannels(client);
			}
		},
	};
};
