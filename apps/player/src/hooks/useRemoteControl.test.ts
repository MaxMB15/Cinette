// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { EventCallback } from "@tauri-apps/api/event";

const handlers = vi.hoisted(() => new Map<string, EventCallback<unknown>>());
const stops = vi.hoisted(() => [] as ReturnType<typeof vi.fn>[]);
vi.mock("@tauri-apps/api/event", () => ({
	listen: vi.fn((event: string, handler: EventCallback<unknown>) => {
		handlers.set(event, handler);
		const stop = vi.fn();
		stops.push(stop);
		return Promise.resolve(stop);
	}),
}));

const bridge = vi.hoisted(() => ({
	remoteDevices: vi.fn(() => Promise.resolve([])),
	remoteSessions: vi.fn(() => Promise.resolve([])),
	remoteConnect: vi.fn(() => Promise.resolve()),
	remoteLink: vi.fn(() => Promise.resolve(null)),
	remoteLeave: vi.fn(() => Promise.resolve()),
	remoteCommand: vi.fn(() => Promise.resolve(4)),
}));
vi.mock("@/lib/tauri", () => bridge);

import { listen } from "@tauri-apps/api/event";

const { remoteCommand, remoteConnect, remoteLeave } = bridge;
// The store is the module's own, so each test loads the module afresh.
let remoteControl: typeof import("./useRemoteControl").remoteControl;
let useRemoteControl: typeof import("./useRemoteControl").useRemoteControl;

const tv = {
	deviceId: "tv1",
	name: "Living Room",
	deviceType: "fire-tv",
	controlAllowed: true,
	available: true,
};

beforeEach(async () => {
	handlers.clear();
	stops.length = 0;
	vi.clearAllMocks();
	vi.resetModules();
	({ remoteControl, useRemoteControl } = await import("./useRemoteControl"));
});

describe("useRemoteControl", () => {
	it("shares one store and follows events while used", async () => {
		expect(remoteControl()).toBe(remoteControl());
		const a = renderHook(() => useRemoteControl());
		const b = renderHook(() => useRemoteControl());
		await waitFor(() => expect(handlers.has("remote://devices")).toBe(true));
		expect(vi.mocked(listen)).toHaveBeenCalledTimes(5);
		expect(handlers.has("remote://sessions")).toBe(true);
		expect(bridge.remoteSessions).toHaveBeenCalledTimes(1);
		act(() => handlers.get("remote://devices")!({ event: "", id: 0, payload: [tv] }));
		expect(a.result.current.devices).toStrictEqual([tv]);
		expect(b.result.current.devices).toStrictEqual([tv]);
		a.unmount();
		await act(async () => {});
		expect(stops.every((s) => s.mock.calls.length === 0)).toBe(true);
		b.unmount();
		await waitFor(() => expect(stops.every((s) => s.mock.calls.length === 1)).toBe(true));
	});

	it("connects and leaves through the backend", async () => {
		const { result, unmount } = renderHook(() => useRemoteControl());
		await act(() => result.current.connect(tv));
		const id = result.current.link!.id;
		expect(remoteConnect).toHaveBeenCalledWith("tv1", id);
		expect(result.current.link?.deviceId).toBe("tv1");
		act(() =>
			handlers.get("remote://state")!({
				event: "",
				id: 0,
				payload: {
					deviceId: "tv1",
					link: id,
					state: {
						epoch: "e",
						version: 1,
						state: {
							status: "paused",
							item: { id: "live-1", name: "News", contentType: "live", group: "" },
							position: 0,
							duration: 0,
							volume: 10,
							subtitles: [],
							subtitleId: null,
							audio: [],
							audioId: null,
							capabilities: {
								pause: true,
								seek: false,
								volume: true,
								subtitles: false,
								audioTracks: false,
								resumeAt: false,
								externalSubtitles: false,
							},
							error: null,
						},
					},
				},
			})
		);
		// When it arrived, by this page's clock.
		const at = result.current.link!.destination.getState().positionAt;
		expect(at).toBeGreaterThan(0);
		expect(at).toBeLessThanOrEqual(performance.now());
		await act(() => result.current.link!.destination.play());
		expect(remoteCommand).toHaveBeenCalledWith(id, { action: "play", itemId: "live-1" });
		await act(() => result.current.leave());
		expect(remoteLeave).toHaveBeenCalledTimes(1);
		expect(result.current.link).toBeNull();
		unmount();
	});

	it("dismisses why a link ended", async () => {
		const { result, unmount } = renderHook(() => useRemoteControl());
		await waitFor(() => expect(handlers.has("remote://controller")).toBe(true));
		await act(() => result.current.connect(tv));
		const id = result.current.link!.id;
		act(() =>
			handlers.get("remote://controller")!({
				event: "",
				id: 0,
				payload: { deviceId: "tv1", link: id, phase: "closed", reason: "lost" },
			})
		);
		expect(result.current.ended).toStrictEqual({ name: "Living Room", reason: "lost" });
		act(() => result.current.dismiss());
		expect(result.current.ended).toBeNull();
		unmount();
	});

	it("keeps working when listening fails", async () => {
		vi.mocked(listen).mockRejectedValueOnce(new Error("no Tauri"));
		const { unmount } = renderHook(() => useRemoteControl());
		await act(async () => {});
		unmount();
		await act(async () => {});
	});

	it("keeps following events while a link is open, after its users went", async () => {
		const { result, unmount } = renderHook(() => useRemoteControl());
		await waitFor(() => expect(handlers.has("remote://controller")).toBe(true));
		await act(() => result.current.connect(tv));
		const id = result.current.link!.id;
		unmount();
		await act(async () => {});
		expect(
			stops.some((s) => s.mock.calls.length > 0),
			"still listening"
		).toBe(false);
		// The link ends while no one looks; the store still hears it.
		act(() =>
			handlers.get("remote://controller")!({
				event: "",
				id: 0,
				payload: { deviceId: "tv1", link: id, phase: "closed", reason: "lost" },
			})
		);
		expect(remoteControl().getState().link).toBeNull();
		await waitFor(() => expect(stops.every((s) => s.mock.calls.length === 1)).toBe(true));
	});

	it("stops waiting for a link to end once someone uses it again", async () => {
		const first = renderHook(() => useRemoteControl());
		await waitFor(() => expect(handlers.has("remote://controller")).toBe(true));
		await act(() => first.result.current.connect(tv));
		first.unmount();
		const again = renderHook(() => useRemoteControl());
		await act(async () => {});
		expect(vi.mocked(listen), "the same listeners go on").toHaveBeenCalledTimes(5);
		await act(() => again.result.current.leave());
		await act(async () => {});
		expect(
			stops.some((s) => s.mock.calls.length > 0),
			"someone still uses it"
		).toBe(false);
		again.unmount();
		await waitFor(() => expect(stops.every((s) => s.mock.calls.length === 1)).toBe(true));
	});
});
