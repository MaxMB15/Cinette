// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { Heart } from "lucide-react";
import { cn } from "@/lib/utils";
import { TvButton } from "./ui";

/** Adds what's on screen to the favorites, or takes it out again. */
export const TvFavoriteButton = ({
	isFavorite,
	onToggle,
	className,
}: {
	isFavorite: boolean;
	onToggle: () => void;
	className?: string;
}) => (
	<TvButton onClick={onToggle} className={className}>
		<Heart aria-hidden className={cn("size-[1.25rem]", isFavorite && "fill-current")} />
		{isFavorite ? "Remove from favorites" : "Add to favorites"}
	</TvButton>
);
