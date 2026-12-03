// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

/** A setting that's on or off: its title, what it does below, and a button
 *  that turns it the other way. */
export const OnOffRow = ({
	title,
	on,
	onChange,
	children,
}: {
	title: string;
	on: boolean;
	onChange: (on: boolean) => void;
	children: ReactNode;
}) => (
	<div className="flex items-center justify-between gap-4">
		<div>
			<p className="text-sm font-medium">{title}</p>
			{children}
		</div>
		<Button
			variant={on ? undefined : "secondary"}
			size="sm"
			className="shrink-0"
			aria-label={title}
			aria-pressed={on}
			onClick={() => onChange(!on)}
		>
			{on ? "On" : "Off"}
		</Button>
	</div>
);
