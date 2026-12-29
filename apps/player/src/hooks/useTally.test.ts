// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countToday, getTally, setTallyAllowed } from "@/lib/tauri";
import { wrapperFor } from "@/test/query";
import { useCountDays, useTally } from "./useTally";

vi.mock("@/lib/tauri", () => ({
	countToday: vi.fn(),
	getTally: vi.fn(),
	setTallyAllowed: vi.fn(),
}));

const HOUR = 60 * 60 * 1000;
const hide = (hidden: boolean) => {
	vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
	document.dispatchEvent(new Event("visibilitychange"));
};

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(countToday).mockResolvedValue(undefined);
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("useCountDays", () => {
	it("counts as the app opens, comes back, and stays open", () => {
		vi.useFakeTimers();
		const { unmount } = renderHook(useCountDays);
		expect(countToday).toHaveBeenCalledTimes(1);
		hide(true);
		vi.advanceTimersByTime(2 * HOUR);
		expect(countToday).toHaveBeenCalledTimes(1);
		hide(false);
		expect(countToday).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(HOUR);
		expect(countToday).toHaveBeenCalledTimes(3);
		unmount();
		vi.advanceTimersByTime(HOUR);
		hide(false);
		expect(countToday).toHaveBeenCalledTimes(3);
	});

	it("keeps a failure to itself", async () => {
		vi.mocked(countToday).mockRejectedValue(new Error("offline"));
		renderHook(useCountDays);
		await act(async () => {});
		expect(countToday).toHaveBeenCalledOnce();
	});
});

describe("useTally", () => {
	const show = async (allowed: boolean | null) => {
		vi.mocked(getTally).mockResolvedValue({ allowed, firstDay: null, lastDay: null });
		vi.mocked(setTallyAllowed).mockImplementation(async (allowed) => ({
			allowed,
			firstDay: null,
			lastDay: null,
		}));
		const { result } = renderHook(useTally, { wrapper: wrapperFor() });
		expect(result.current.allowed).toBeUndefined();
		await waitFor(() => expect(result.current.allowed).toBe(allowed));
		return result;
	};

	it("saves a yes, and counts today at once", async () => {
		const result = await show(null);
		expect(result.current.answeredNow).toBe(false);
		await act(() => result.current.answer(true));
		expect(setTallyAllowed).toHaveBeenCalledExactlyOnceWith(true);
		expect(result.current).toMatchObject({ allowed: true, answeredNow: true });
		expect(countToday).toHaveBeenCalledOnce();
	});

	it("saves a no, and counts nothing", async () => {
		const result = await show(true);
		await act(() => result.current.answer(false));
		expect(result.current).toMatchObject({ allowed: false, answeredNow: true });
		expect(countToday).not.toHaveBeenCalled();
	});
});
