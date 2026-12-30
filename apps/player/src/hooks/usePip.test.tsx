// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import type { ReactNode } from "react";
import type { PipState } from "@/lib/tauri";

const events = vi.hoisted(() => ({
	listeners: new Set<(event: { payload: { active: boolean; show: boolean } }) => void>(),
}));
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn(async (name: string, listener: () => void) => {
		expect(name).toBe("mpv://pip");
		events.listeners.add(listener);
		return () => events.listeners.delete(listener);
	}),
}));
const pipGetState = vi.hoisted(() => vi.fn<() => Promise<PipState>>());
vi.mock("@/lib/tauri", () => ({ pipGetState }));

import { usePip, useReturnFromPip } from "./usePip";

const change = (active: boolean, show = false) =>
	act(async () =>
		events.listeners.forEach((listener) => listener({ payload: { active, show } }))
	);
const settle = () => act(async () => {});

beforeEach(() => {
	pipGetState.mockResolvedValue({ available: true, active: false });
});
afterEach(() => vi.clearAllMocks());

describe("usePip", () => {
	it("has nothing until the device says so", async () => {
		const { result } = renderHook(() => usePip());
		expect(result.current).toEqual({ available: false, active: false });
		await settle();
		expect(result.current).toEqual({ available: true, active: false });
	});

	it("follows it as it starts and ends", async () => {
		const { result } = renderHook(() => usePip());
		await settle();
		await change(true);
		expect(result.current).toEqual({ available: true, active: true });
		await change(false);
		expect(result.current).toEqual({ available: true, active: false });
	});

	it("keeps a change that comes before the first answer", async () => {
		let answer: (state: PipState) => void = () => {};
		pipGetState.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		const { result } = renderHook(() => usePip());
		await change(true);
		await act(async () => answer({ available: true, active: false }));
		expect(result.current.active).toBe(true);
	});

	it("goes without where the device doesn't answer", async () => {
		pipGetState.mockRejectedValue(new Error("no plugin"));
		const { result } = renderHook(() => usePip());
		await settle();
		expect(result.current).toEqual({ available: false, active: false });
	});

	it("stops listening once it's gone", async () => {
		const { unmount } = renderHook(() => usePip());
		await settle();
		expect(events.listeners.size).toBe(1);
		unmount();
		await settle();
		expect(events.listeners.size).toBe(0);
	});
});

describe("useReturnFromPip", () => {
	const render = (from: string) =>
		renderHook(
			() => {
				useReturnFromPip();
				return { location: useLocation(), navigate: useNavigate() };
			},
			{
				wrapper: ({ children }: { children: ReactNode }) => (
					<MemoryRouter initialEntries={[from]}>{children}</MemoryRouter>
				),
			}
		);

	it("opens the player from any page", async () => {
		const { result } = render("/settings");
		await change(false, true);
		expect(result.current.location.pathname).toBe("/player");
	});

	it("stays on the page when the viewer closed the window", async () => {
		const { result } = render("/settings");
		await change(true);
		await change(false);
		expect(result.current.location.pathname).toBe("/settings");
	});

	it("leaves an open player alone, so Back still goes where it did", async () => {
		const { result } = render("/player");
		const { key } = result.current.location;
		await change(false, true);
		expect(result.current.location.key).toBe(key);
	});

	it("knows the page the viewer went to meanwhile", async () => {
		const { result } = render("/player");
		await act(async () => result.current.navigate("/settings"));
		await change(false, true);
		expect(result.current.location.pathname).toBe("/player");
	});
});
