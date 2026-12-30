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
import { TvList, type TvListProps } from "./TvList";
import { COLUMN_HEIGHT, TV_FADED, TvHeader } from "./ui";
import { useRemembered } from "./tv-nav";

/** A poster cell's size in rem. */
export const POSTER_ROW = 12.75;
const POSTER_WIDTH = 7.0625;
/** How many posters fit a row: all of the page's width, and what a column beside them leaves. */
export const POSTERS_WIDE = 8;
export const POSTERS_BESIDE = 6;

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
		<div className="flex h-full flex-col p-[0.25rem]">
			<div className="relative flex min-h-0 flex-1 overflow-clip rounded-[0.35rem]">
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

/** Posters in rows, for whatever a screen lists. */
export const TvPosterGrid = <T,>({
	className,
	height = COLUMN_HEIGHT,
	...props
}: Omit<TvListProps<T>, "rowHeight" | "height" | "columnWidth" | "itemClassName"> & {
	columns: number;
	height?: number;
}) => (
	<TvList
		{...props}
		className={cn("min-w-0 flex-1", className)}
		rowHeight={POSTER_ROW}
		height={height}
		columnWidth={POSTER_WIDTH}
		itemClassName="rounded-[0.55rem]"
	/>
);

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
	const { groups, itemsOf, sortPicks } = useTvGroups(items, "All", contentType);
	const markOf = useCardMarks();

	const groupAt = groupIndex(groups, place.group);
	const tools = useTvGroupTools({
		contentType,
		groups,
		group: groups[groupAt],
		sortPicks,
		onGoTo: (id) => setPlace({ group: id, item: 0, inGroups: true }),
	});

	return (
		<div className="flex h-full flex-col">
			<TvHeader title={title} />
			{tools.panels}
			{tools.empty ?? (
				<div className="flex gap-[1rem] px-[1.5rem]">
					{tools.useful && (
						<TvGroupList
							groups={groups}
							active={groupAt}
							onActiveChange={(i) =>
								setPlace({ group: groups[i].id, item: 0, inGroups: true })
							}
							start={place.inGroups}
							onMenu={tools.openMenu}
							hidden={tools.hidden}
						/>
					)}
					<TvPosterGrid
						items={itemsOf(groups[groupAt])}
						label={title}
						itemKey={(ch) => ch.id}
						active={place.item}
						onActiveChange={(i) => setPlace({ ...place, item: i, inGroups: false })}
						onSelect={onOpen}
						onMenu={onMenu}
						columns={tools.useful ? POSTERS_BESIDE : POSTERS_WIDE}
						start={!tools.useful || !place.inGroups}
						renderItem={(ch) => <TvPosterCell channel={ch} mark={markOf(ch)} />}
					/>
				</div>
			)}
		</div>
	);
};
