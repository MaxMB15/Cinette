// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** One of a row of small buttons that pick what a list shows. */
export const Chip = ({
	active = false,
	className,
	...props
}: ComponentProps<"button"> & {
	/** The one that's picked. */
	active?: boolean;
}) => (
	<button
		type="button"
		className={cn(
			"flex shrink-0 items-center rounded-md px-3 py-1 text-xs font-medium transition-colors",
			active
				? "bg-primary text-primary-foreground"
				: "bg-secondary text-secondary-foreground hover:bg-accent hover:text-foreground",
			className
		)}
		{...props}
	/>
);

/** What a chip counts, after its name. */
export const ChipCount = (props: ComponentProps<"span">) => (
	<span className="ml-1.5 text-[10px] opacity-60" {...props} />
);
