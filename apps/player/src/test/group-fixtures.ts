// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { ContentKind, ProviderGroup } from "@/lib/types";

/** A provider's group with ten channels, shown unless `overrides` hides it. */
export const makeGroup = (name: string, overrides: Partial<ProviderGroup> = {}): ProviderGroup => ({
	providerId: "p1",
	contentType: "live" as ContentKind,
	name,
	channelCount: 10,
	hidden: false,
	...overrides,
});

/** What's saved to hide or show `groups`. */
export const choicesFor = (groups: ProviderGroup[], hidden: boolean) =>
	groups.map(({ providerId, contentType, name }) => ({ providerId, contentType, name, hidden }));
