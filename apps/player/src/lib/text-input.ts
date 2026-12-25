// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/** For a text field whose text the system's keyboard shouldn't change, such as a name or a login. */
export const NO_CORRECTIONS = {
	autoComplete: "off",
	autoCapitalize: "none",
	autoCorrect: "off",
	spellCheck: false,
} as const;
