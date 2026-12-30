// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { act } from "@testing-library/react";

type Handler = (event: { payload: unknown }) => void;

const handlers = new Map<string, Set<Handler>>();

/** Stands in for Tauri's `listen`, for `vi.mock("@tauri-apps/api/event", …)`. */
export const listen = async (event: string, handler: Handler) => {
	const listening = handlers.get(event) ?? new Set();
	handlers.set(event, listening.add(handler));
	return () => void listening.delete(handler);
};

/** Sends `event` to everything that listens for it, and lets the work it
 *  starts finish. */
export const emitTauriEvent = (event: string, payload: unknown) =>
	act(async () => handlers.get(event)?.forEach((handler) => handler({ payload })));
