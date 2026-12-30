// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropNextClick } from "./drop-click";

const onClick = vi.fn();
const click = () => {
	const e = new MouseEvent("click", { bubbles: true, cancelable: true });
	document.body.dispatchEvent(e);
	return e;
};

describe("dropNextClick", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		document.body.addEventListener("click", onClick);
	});
	afterEach(() => {
		document.body.removeEventListener("click", onClick);
		vi.runAllTimers();
		vi.useRealTimers();
		vi.clearAllMocks();
	});

	it("keeps the click that comes with a press from the page, and what it would do", () => {
		dropNextClick();
		expect(click().defaultPrevented).toBe(true);
		expect(onClick).not.toHaveBeenCalled();
	});

	it("leaves the ones after it alone", () => {
		dropNextClick();
		vi.advanceTimersByTime(0);
		expect(click().defaultPrevented).toBe(false);
		expect(onClick).toHaveBeenCalledOnce();
	});
});
