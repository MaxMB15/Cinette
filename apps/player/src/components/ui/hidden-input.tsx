// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Input, type InputProps } from "@/components/ui/input";
import { cn } from "@/lib/utils";

interface HiddenInputProps extends Omit<InputProps, "type"> {
	/** What the field holds, as in "Show EPG URL". */
	name: string;
}

/**
 * A field for something others in the room shouldn't read, such as an API key
 * or an address with a login in it. It shows dots until its button is pressed.
 */
export const HiddenInput = ({ name, className, ...props }: HiddenInputProps) => {
	const [visible, setVisible] = useState(false);
	const Icon = visible ? EyeOff : Eye;
	return (
		<div className="relative flex-1">
			<Input
				type={visible ? "text" : "password"}
				autoComplete="off"
				autoCapitalize="none"
				autoCorrect="off"
				spellCheck={false}
				className={cn("pr-10", className)}
				{...props}
			/>
			<button
				type="button"
				className="absolute inset-y-0 right-2 flex items-center text-muted-foreground hover:text-foreground"
				onClick={() => setVisible((v) => !v)}
				aria-label={`Show ${name}`}
				aria-pressed={visible}
			>
				<Icon className="h-4 w-4" aria-hidden="true" />
			</button>
		</div>
	);
};
