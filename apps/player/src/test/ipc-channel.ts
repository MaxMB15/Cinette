// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/** Stands in for Tauri's `Channel`, which needs the app around it. A test
 *  sends a message by calling `onmessage`. */
export class FakeIpcChannel<T> {
	onmessage: (message: T) => void;

	constructor(onmessage: (message: T) => void) {
		this.onmessage = onmessage;
	}
}

/** Answers a command that sends `list` in parts: all of it in one, then its length. */
export const answerInParts = <T>(args: Record<string, unknown>, list: T[]): number => {
	(args.parts as FakeIpcChannel<T[]>).onmessage(list);
	return list.length;
};
