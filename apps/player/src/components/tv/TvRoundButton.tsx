// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { ComponentProps } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** A round button that shows its name under it while it has the focus. */
export const TvRoundButton = ({
	label,
	icon: Icon,
	main = false,
	filled = false,
	className,
	children,
	...props
}: ComponentProps<"button"> & {
	label: string;
	icon: LucideIcon;
	/** The largest one of its row. */
	main?: boolean;
	/** Fills the icon in. */
	filled?: boolean;
}) => (
	<button
		type="button"
		aria-label={label}
		className={cn(
			"tv-cursor group/button relative flex shrink-0 items-center justify-center rounded-full text-white focus:shadow-[0_0.3rem_1.2rem_rgb(0_0_0/.45)]",
			main ? "size-[3.6rem] bg-white/20" : "size-[2.8rem] bg-white/12",
			className
		)}
		{...props}
	>
		<Icon
			aria-hidden
			className={cn(main ? "size-[1.5rem]" : "size-[1.3rem]", filled && "fill-current")}
		/>
		{children}
		<span
			aria-hidden
			className="invisible absolute top-[calc(100%+0.5rem)] left-1/2 -translate-x-1/2 text-[0.8rem] leading-[1rem] font-semibold whitespace-nowrap text-white group-focus/button:visible"
		>
			{label}
		</span>
	</button>
);
