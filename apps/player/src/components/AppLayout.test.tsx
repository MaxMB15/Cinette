// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { useEffect } from "react";
import { MemoryRouter, Routes, Route } from "react-router";
import type { LayoutMode, Platform } from "@/lib/types";
import type { RemoteSession } from "@/lib/tauri";

const platform = vi.hoisted(() => ({
	os: "ios" as Platform,
	layoutMode: "desktop" as LayoutMode,
	controller: true,
}));

const remote = vi.hoisted(() => ({ sessions: [] as RemoteSession[] }));

vi.mock("@/lib/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/platform")>()),
	controlsOthers: () => platform.controller,
}));

vi.mock("@/hooks/usePlatform", () => ({
	usePlatform: () => ({ platform: platform.os, layoutMode: platform.layoutMode }),
}));

vi.mock("@/lib/tauri", () => ({
	mpvSetVisible: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/hooks/useRemoteTarget", () => ({
	useRemoteSessions: () => remote.sessions,
}));

// Remote control has tests of its own. These show where the layout puts it.
vi.mock("@/components/remote/RemoteControls", () => ({
	DevicesButton: () => <button type="button">Devices</button>,
	RemoteBar: () => <p>Remote bar</p>,
	TvBar: () => <p>TV bar</p>,
	ControllersBar: () => <p>Controllers bar</p>,
	ControllersNotice: () => <p>Controllers notice</p>,
	ProvidersAddedNotice: () => <p>Providers added</p>,
}));
vi.mock("@/components/remote/HistoryImportedNotice", () => ({
	HistoryImportedNotice: () => <p>History imported</p>,
}));

import { AppLayout } from "./AppLayout";
import { FullscreenContext } from "@/lib/fullscreen-context";
import { mpvSetVisible } from "@/lib/tauri";

const mounts = vi.fn();

const Page = () => {
	useEffect(() => {
		mounts();
	}, []);
	return <p>page</p>;
};

const tree = (path: string) => (
	<MemoryRouter initialEntries={[path]}>
		<Routes>
			<Route element={<AppLayout />}>
				<Route path="*" element={<Page />} />
			</Route>
		</Routes>
	</MemoryRouter>
);

const fullscreen = (path: string) => (
	<FullscreenContext.Provider value={{ isFullscreen: true, setFullscreen: () => {} }}>
		{tree(path)}
	</FullscreenContext.Provider>
);

describe("AppLayout", () => {
	afterEach(() => {
		cleanup();
		mounts.mockClear();
		vi.mocked(mpvSetVisible).mockClear();
		platform.os = "ios";
		platform.layoutMode = "desktop";
	});

	it("keeps the page mounted when an iPad switches between layouts", () => {
		const { rerender } = render(tree("/player"));
		expect(mounts).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("complementary")).not.toBeNull();

		platform.layoutMode = "mobile";
		rerender(tree("/player"));
		expect(screen.queryByRole("complementary")).toBeNull();

		platform.layoutMode = "tablet";
		rerender(tree("/player"));
		expect(screen.queryByRole("complementary")).not.toBeNull();
		expect(mounts).toHaveBeenCalledTimes(1);
	});

	it("shows the tab bar on a phone except in the player", () => {
		platform.layoutMode = "mobile";
		render(tree("/"));
		expect(screen.getByRole("navigation").className).not.toContain("hidden");
		cleanup();
		render(tree("/player"));
		expect(screen.getByRole("navigation").className).toContain("hidden");
	});

	it("keeps a phone's pages clear of the notch, and an iPhone's top only upright", () => {
		platform.layoutMode = "mobile";
		const { unmount } = render(tree("/"));
		// Sideways, an iPhone's notch is at a side and the status bar is hidden.
		expect(screen.getByRole("main")).toHaveClass("portrait:pt-safe", "pl-safe", "pr-safe");
		expect(screen.getByRole("main")).not.toHaveClass("pt-safe");
		unmount();
		// An Android phone shows its status bar sideways too.
		platform.os = "android";
		render(tree("/"));
		expect(screen.getByRole("main")).toHaveClass("pt-safe", "pl-safe", "pr-safe");
		expect(screen.getByRole("main")).not.toHaveClass("portrait:pt-safe");
	});

	it("leaves the insets of the page to the sidebar layout and a phone's player", () => {
		for (const [layoutMode, path] of [
			["desktop", "/"],
			["tablet", "/"],
			["mobile", "/player"],
		] as const) {
			platform.layoutMode = layoutMode;
			const { unmount } = render(tree(path));
			for (const inset of ["pt-safe", "portrait:pt-safe", "pl-safe", "pr-safe"])
				expect(screen.getByRole("main")).not.toHaveClass(inset);
			unmount();
		}
	});

	it("hides the sidebar for a full screen player only", () => {
		platform.layoutMode = "tablet";
		render(fullscreen("/player"));
		expect(screen.getByRole("complementary").className).toContain("hidden");
		cleanup();
		render(fullscreen("/"));
		expect(screen.getByRole("complementary").className).not.toContain("hidden");
	});

	it("shows the native video view only while the player page is open", () => {
		render(tree("/"));
		expect(mpvSetVisible).toHaveBeenLastCalledWith(false);

		fireEvent.click(screen.getByRole("link", { name: "Player" }));
		expect(mpvSetVisible).toHaveBeenLastCalledWith(true);

		fireEvent.click(screen.getByRole("link", { name: "Channels" }));
		expect(mpvSetVisible).toHaveBeenLastCalledWith(false);
		expect(mounts).toHaveBeenCalledTimes(1);
	});

	it("gives the page the TV sizes while the TV layout shows", () => {
		platform.layoutMode = "tv";
		const { unmount } = render(tree("/"));
		expect(document.documentElement).toHaveClass("tv");
		expect(window.__cinetteBack).toBeTypeOf("function");

		unmount();
		expect(document.documentElement).not.toHaveClass("tv");
	});

	it("leaves the TV sizes out of the other layouts", () => {
		render(tree("/"));
		expect(document.documentElement).not.toHaveClass("tv");
		expect(window.__cinetteBack).toBeUndefined();
	});

	describe("remote control", () => {
		afterEach(() => {
			remote.sessions = [];
			platform.os = "ios";
			platform.controller = true;
			platform.layoutMode = "desktop";
		});

		it("puts the devices button in the sidebar and the bar above the page", () => {
			render(tree("/"));
			expect(screen.getByRole("button", { name: "Devices" })).toBeInTheDocument();
			expect(screen.getByText("Remote bar")).toBeInTheDocument();
			expect(screen.getByText("TV bar")).toBeInTheDocument();
			expect(screen.getByText("Controllers bar")).toBeInTheDocument();
			expect(screen.getByText("Providers added")).toBeInTheDocument();
			expect(screen.getByText("History imported")).toBeInTheDocument();
			expect(screen.getByText("page")).toBeInTheDocument();
		});

		it("leaves the TV bar off where there's no AirPlay or Cast", () => {
			platform.os = "android";
			platform.layoutMode = "mobile";
			render(tree("/"));
			expect(screen.getByText("Remote bar")).toBeInTheDocument();
			expect(screen.queryByText("TV bar")).toBeNull();
		});

		it("puts the devices button in a phone's tab bar, beside the pages", () => {
			platform.layoutMode = "mobile";
			render(tree("/"));
			const tabs = screen.getByRole("navigation");
			expect(within(tabs).getByRole("button", { name: "Devices" })).toBeInTheDocument();
			expect(within(tabs).getByRole("link", { name: "Settings" })).toBeInTheDocument();
			expect(screen.getByText("Remote bar")).toBeInTheDocument();
			expect(screen.getByText("Controllers bar")).toBeInTheDocument();
			expect(screen.getByText("Providers added")).toBeInTheDocument();
			expect(screen.getByText("History imported")).toBeInTheDocument();
		});

		it("leaves both bars off a phone's player, which keeps the whole screen", () => {
			platform.layoutMode = "mobile";
			const { unmount } = render(tree("/player"));
			expect(screen.queryByText("Remote bar")).toBeNull();
			expect(screen.queryByText("TV bar")).toBeNull();
			expect(screen.queryByText("Controllers bar")).toBeNull();
			expect(screen.queryByText("Providers added")).toBeNull();
			expect(screen.queryByText("History imported")).toBeNull();
			expect(screen.getByText("page")).toBeInTheDocument();
			unmount();
			// The sidebar layout keeps them on the player.
			platform.layoutMode = "desktop";
			render(tree("/player"));
			expect(screen.getByText("Remote bar")).toBeInTheDocument();
			expect(screen.getByText("TV bar")).toBeInTheDocument();
			expect(screen.getByText("Controllers bar")).toBeInTheDocument();
			expect(screen.getByText("Providers added")).toBeInTheDocument();
			expect(screen.getByText("History imported")).toBeInTheDocument();
		});

		it("leaves the bars off a full screen player, on a Mac and an iPad", () => {
			for (const [os, layoutMode] of [
				["macos", "desktop"],
				["ios", "tablet"],
			] as const) {
				platform.os = os;
				platform.layoutMode = layoutMode;
				const { unmount } = render(fullscreen("/player"));
				expect(screen.queryByText("Remote bar")).toBeNull();
				expect(screen.queryByText("TV bar")).toBeNull();
				expect(screen.queryByText("Controllers bar")).toBeNull();
				// What another device sent floats over the video, and comes
				// only when that device sends it.
				expect(screen.getByText("Providers added")).toBeInTheDocument();
				expect(screen.getByText("History imported")).toBeInTheDocument();
				expect(screen.getByText("page")).toBeInTheDocument();
				unmount();
			}
		});

		it("keeps the bars on the other pages while the window is full screen", () => {
			render(fullscreen("/"));
			expect(screen.getByText("Remote bar")).toBeInTheDocument();
			expect(screen.getByText("TV bar")).toBeInTheDocument();
			expect(screen.getByText("Controllers bar")).toBeInTheDocument();
		});

		it("shows a device that's only controlled who controls it, and nothing to control others with", () => {
			platform.controller = false;
			render(tree("/"));
			expect(screen.queryByRole("button", { name: "Devices" })).toBeNull();
			expect(screen.queryByText("Remote bar")).toBeNull();
			// AirPlay and Cast don't depend on controlling other devices.
			expect(screen.getByText("TV bar")).toBeInTheDocument();
			expect(screen.getByText("Controllers bar")).toBeInTheDocument();
		});

		it("names a TV's controllers in the corner of every page but the player, not in a bar", () => {
			platform.layoutMode = "tv";
			platform.controller = false;
			remote.sessions = [
				{
					sessionId: "s1",
					deviceId: "d1",
					name: "Max's iPhone",
					deviceType: "phone",
					connected: true,
				},
			];
			const { unmount } = render(tree("/settings"));
			expect(
				screen.getByRole("button", { name: "Disconnect Max's iPhone" })
			).toBeInTheDocument();
			expect(screen.queryByText("Controllers bar")).toBeNull();
			expect(screen.getByText("page")).toBeInTheDocument();
			expect(screen.queryByRole("button", { name: "Devices" })).toBeNull();
			unmount();
			render(tree("/player"));
			expect(screen.queryByRole("button", { name: /Disconnect/ })).toBeNull();
			expect(screen.queryByText("Controllers bar")).toBeNull();
			expect(screen.getByText("page")).toBeInTheDocument();
		});
	});
});
