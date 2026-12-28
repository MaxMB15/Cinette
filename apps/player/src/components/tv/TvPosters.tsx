// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { ChannelLogo } from "@/components/channels/ChannelLogo";
import type { Channel } from "@/lib/types";
import { ALL_GROUPS, TvGroupList, groupIndex, useTvGroups } from "./TvGroups";
import { useTvGroupTools } from "./TvGroupTools";
import { TvList } from "./TvList";
import { COLUMN_HEIGHT, TvHeader } from "./ui";
import { useRemembered } from "./tv-nav";

const POSTER_ROW = 12.75;
/** Eight fit the 56.5rem beside the rail, and six fit beside the groups. */
const POSTER_WIDTH = 7.0625;

/** A poster with its title under it. */
const PosterCell = ({ channel }: { channel: Channel }) => (
	<div className="flex h-full flex-col rounded-[0.375rem] p-[0.25rem]">
		<ChannelLogo
			url={channel.logoUrl}
			className="min-h-0 flex-1 rounded-[0.25rem] bg-[hsl(220_14%_14%)] text-white"
			imgClassName="object-cover"
			fallback={
				<span className="text-[2rem] font-semibold">
					{channel.name.charAt(0).toUpperCase()}
				</span>
			}
		/>
		<p className="tv-name mt-[0.25rem] truncate px-[0.125rem] text-[0.8rem] leading-[1.1rem] font-medium">
			{channel.name}
		</p>
	</div>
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
}: {
	title: string;
	/** Also the name its place is remembered under. */
	contentType: "movie" | "series";
	items: readonly Channel[];
	onOpen: (item: Channel) => void;
}) => {
	const [place, setPlace] = useRemembered(contentType, {
		group: ALL_GROUPS,
		item: 0,
		inGroups: false,
	});
	const { groups, itemsOf, sorting } = useTvGroups(items, "All", contentType);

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
						rowHeight={POSTER_ROW}
						height={COLUMN_HEIGHT}
						columns={showGroups ? 6 : 8}
						columnWidth={POSTER_WIDTH}
						start={!showGroups || !place.inGroups}
						itemClassName="rounded-[0.375rem]"
						renderItem={(ch) => <PosterCell channel={ch} />}
					/>
				</div>
			)}
		</div>
	);
};
