// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { Provider } from "./types";

/** Whether a changed provider fetches its channels from another place or with another login. */
export const sourceChanged = (
	before: Provider,
	url: string,
	username?: string,
	password?: string
): boolean =>
	url !== before.url ||
	(username ?? "") !== (before.username ?? "") ||
	(password ?? "") !== (before.password ?? "");
