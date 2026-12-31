// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.
// @vitest-environment jsdom

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { COPY_NOTE, setUpCopy } from "./copy";

const writeText = vi.fn<(text: string) => Promise<void>>();
const button = () => document.querySelector("button")!;
/** Clicks and lets the copy finish. */
const click = async () => {
	button().click();
	await vi.advanceTimersByTimeAsync(0);
};

beforeEach(() => {
	vi.useFakeTimers();
	writeText.mockReset().mockResolvedValue();
	document.body.innerHTML =
		'<code id="link">\n\thttps://example.com/a.apk\n</code><button hidden data-copy="link">Copy</button>';
});
afterEach(() => {
	vi.useRealTimers();
});

test("copies the text and says so for a moment", async () => {
	setUpCopy(button(), { writeText });
	expect(button().hidden).toBe(false);
	await click();
	expect(writeText.mock.calls).toEqual([["https://example.com/a.apk"]]);
	expect(button().textContent).toBe("Copied");
	vi.advanceTimersByTime(COPY_NOTE - 1);
	expect(button().textContent).toBe("Copied");
	vi.advanceTimersByTime(1);
	expect(button().textContent).toBe("Copy");
});

test("a second copy starts the moment over", async () => {
	setUpCopy(button(), { writeText });
	await click();
	vi.advanceTimersByTime(COPY_NOTE - 1);
	await click();
	vi.advanceTimersByTime(COPY_NOTE - 1);
	expect(button().textContent).toBe("Copied");
	vi.advanceTimersByTime(1);
	expect(button().textContent).toBe("Copy");
});

test("says when the browser didn't allow it", async () => {
	writeText.mockRejectedValue(new Error("not allowed"));
	setUpCopy(button(), { writeText });
	await click();
	expect(button().textContent).toBe("Couldn't copy");
});

test("stays hidden where nothing can be copied", () => {
	setUpCopy(button(), undefined);
	expect(button().hidden).toBe(true);
	button().dataset.copy = "missing";
	setUpCopy(button(), { writeText });
	expect(button().hidden).toBe(true);
	delete button().dataset.copy;
	setUpCopy(button(), { writeText });
	expect(button().hidden).toBe(true);
});
