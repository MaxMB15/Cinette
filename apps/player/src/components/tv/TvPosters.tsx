// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { ChannelLogo } from "@/components/channels/ChannelLogo";
import { PosterMark } from "@/components/ui/watch-mark";
import { useCardMarks } from "@/hooks/useWatchMarks";
import type { Channel } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { WatchMark } from "@/lib/watched";
import { ALL_GROUPS, TvGroupList, groupIndex, useTvGroups } from "./TvGroups";
import { useTvGroupTools } from "./TvGroupTools";
import { TvList } from "./TvList";
import { COLUMN_HEIGHT, TV_FADED, TvHeader } from "./ui";
import { useRemembered } from "./tv-nav";

/** A poster cell's size in rem. */
export const POSTER_ROW = 12.75;
/** Eight fit the 56.5rem beside the rail, and six fit beside the groups. */
export const POSTER_WIDTH = 7.0625;

/** A poster with its title under it, and how far it's watched on it. */
export const TvPosterCell = ({
	channel,
	mark,
}: {
	channel: Pick<Channel, "name" | "logoUrl">;
	mark: WatchMark | null;
}) => {
	const faded = mark?.done && TV_FADED;
	return (
		<div className="flex h-full flex-col rounded-[0.375rem] p-[0.25rem]">
			<div className="relative flex min-h-0 flex-1 overflow-clip rounded-[0.25rem]">
				<ChannelLogo
					url={channel.logoUrl}
					className={cn("size-full bg-[hsl(220_14%_14%)] text-white", faded)}
					imgClassName="object-cover"
					fallback={
						<span className="text-[2rem] font-semibold">
							{channel.name.charAt(0).toUpperCase()}
						</span>
					}
				/>
				{mark && <PosterMark mark={mark} />}
			</div>
			<p
				className={cn(
					"tv-name mt-[0.25rem] truncate px-[0.125rem] text-[0.8rem] leading-[1.1rem] font-medium",
					faded
				)}
			>
				{channel.name}
			</p>
		</div>
	);
};

/**
 * Movies or shows as a list of groups beside a grid of posters. A provider
 * with one group or none skips the list, and the grid gets its room.
 */
export const TvPosters = ({
	title,
	contentType,
	items,
	onOpen,
	onMenu,
}: {
	title: string;
	/** Also the name its place is remembered under. */
	contentType: "movie" | "series";
	items: readonly Channel[];
	onOpen: (item: Channel) => void;
	onMenu?: (item: Channel) => void;
}) => {
	const [place, setPlace] = useRemembered(contentType, {
		group: ALL_GROUPS,
		item: 0,
		inGroups: false,
	});
	const { groups, itemsOf, sorting } = useTvGroups(items, "All", contentType);
	const markOf = useCardMarks();

	// "All" and one group show the same items.
	const showGroups = groups.length > 2;
	const groupAt = showGroups ? groupIndex(groups, place.group) : 0;

	const tools = useTvGroupTools({
		contentType,
		groups,
		group: groups[groupAt],
		sorting,
		onGoTo: (id) => setPlace({ group: id, item: 0, inGroups: true }),
	});

	return (
		<div className="flex h-full flex-col">
			<TvHeader title={title}>{tools.buttons}</TvHeader>
			{tools.panels}
			{tools.empty ?? (
				<div className="flex gap-[1rem] px-[1.5rem]">
					{showGroups && (
						<TvGroupList
							groups={groups}
							active={groupAt}
							onActiveChange={(i) =>
								setPlace({ group: groups[i].id, item: 0, inGroups: true })
							}
							start={place.inGroups}
							onMenu={tools.openMenu}
						/>
					)}
					<TvList
						className="min-w-0 flex-1"
						items={itemsOf(groups[groupAt])}
						label={title}
						itemKey={(ch) => ch.id}
						active={place.item}
						onActiveChange={(i) => setPlace({ ...place, item: i, inGroups: false })}
						onSelect={onOpen}
						onMenu={onMenu}
						rowHeight={POSTER_ROW}
						height={COLUMN_HEIGHT}
						columns={showGroups ? 6 : 8}
						columnWidth={POSTER_WIDTH}
						start={!showGroups || !place.inGroups}
						itemClassName="rounded-[0.375rem]"
						renderItem={(ch) => <TvPosterCell channel={ch} mark={markOf(ch)} />}
					/>
				</div>
			)}
		</div>
	);
};
