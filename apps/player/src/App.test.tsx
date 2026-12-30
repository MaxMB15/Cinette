// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { check } from "@tauri-apps/plugin-updater";
import { listen } from "@tauri-apps/api/event";
import { platform as osPlatform } from "@tauri-apps/plugin-os";
import type { UpdateState } from "@/hooks/useUpdateChecker";
import type { Provider } from "@/lib/types";
import { resetFakeWindow } from "@/test/fake-window";
import { fakeUpdate, makeProvider } from "@/test/app-fixtures";
import { makeChannel } from "@/test/channel-fixtures";
import { answerInParts } from "@/test/ipc-channel";
import App from "./App";
import { TV_SPLASH_HOLD_MS } from "./components/SplashScreen";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async () => ({
	invoke,
	Channel: (await import("@/test/ipc-channel")).FakeIpcChannel,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/window", () => import("@/test/fake-window"));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: vi.fn() }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));

// The pages have their own tests. Here they only show which route is open.
vi.mock("./components/channels/ChannelList", () => ({
	ChannelList: () => <p>Channel list page</p>,
}));
vi.mock("./components/player/VideoPlayer", () => ({ PlayerView: () => <p>Player page</p> }));
vi.mock("./components/playlist/PlaylistManager", () => ({
	PlaylistManager: () => <p>Playlists page</p>,
}));
vi.mock("./components/settings/Settings", () => ({
	Settings: ({ updateState }: { updateState: UpdateState }) => (
		<p>Settings page, update {updateState.update?.version ?? "none"}</p>
	),
}));

vi.mock("./components/tv/TvSettings", () => ({
	TvSettings: ({ updateState }: { updateState: UpdateState }) => (
		<p>TV settings page, update {updateState.update?.version ?? "none"}</p>
	),
}));

// The connect dialog has its own tests. Here it only shows that it's mounted.
vi.mock("./components/remote/RemoteControls", async (importOriginal) => ({
	...(await importOriginal<typeof import("./components/remote/RemoteControls")>()),
	ConnectStatusDialog: () => <p>Connect dialog</p>,
}));
vi.mock("./components/remote/HandOff", () => ({ HandOff: () => <p>Hand-off</p> }));

let providers: Provider[] = [];
let allowed: boolean | null = false;

/** What the Rust side answers, by command. */
const backend = (command: string, args: Record<string, unknown>): unknown => {
	switch (command) {
		case "get_providers":
			return providers;
		case "get_all_channels":
			return answerInParts(args, []);
		case "get_live_channels":
		case "list_downloads":
			return [];
		case "get_download_retention":
			return null;
		case "get_tally":
			return { allowed, firstDay: null, lastDay: null };
		case "set_tally_allowed":
			return { allowed: args.allowed, firstDay: null, lastDay: null };
		case "get_install_info":
			return {
				installType: "native",
				releaseUrl: "https://github.com/MaxMB15/Cinette/releases/latest",
			};
		default:
			return undefined;
	}
};

const callsTo = (command: string) => invoke.mock.calls.filter(([c]) => c === command);

const renderApp = (path = "/") =>
	render(
		<MemoryRouter initialEntries={[path]}>
			<App />
		</MemoryRouter>
	);

const getStarted = () => screen.getByRole("button", { name: "Get Started →" });
const waitForStartupChecks = () => waitFor(() => expect(getStarted()).toBeEnabled());

const autoRefreshPlaylist = (id: string) =>
	localStorage.setItem(
		`provider-settings-${id}`,
		JSON.stringify({
			autoRefresh: true,
			refreshIntervalHours: 24,
			epgAutoRefresh: false,
			epgRefreshIntervalHours: 24,
		})
	);

beforeEach(() => {
	providers = [];
	allowed = false;
	sessionStorage.clear();
	localStorage.clear();
	invoke.mockImplementation(async (command: string, args = {}) => backend(command, args));
	vi.mocked(osPlatform).mockReturnValue("macos");
	vi.mocked(check).mockResolvedValue(null);
});

afterEach(() => {
	cleanup();
	resetFakeWindow();
	vi.clearAllMocks();
	delete window.__CINETTE_TV__;
	delete window.__CINETTE_STORE__;
});

describe("App", () => {
	it("shows the start screen until the startup checks finish, then opens the app", async () => {
		renderApp();

		expect(screen.getByText("Welcome to Cinette")).toBeInTheDocument();
		expect(getStarted()).toBeDisabled();

		await waitForStartupChecks();
		expect(screen.getByText("Up to date")).toBeInTheDocument();
		expect(check).toHaveBeenCalled();

		fireEvent.click(getStarted());
		expect(screen.queryByText("Welcome to Cinette")).not.toBeInTheDocument();
		expect(screen.getByText("Channel list page")).toBeInTheDocument();
		expect(sessionStorage.getItem("splash-shown")).toBe("true");
	});

	it("asks for the order of the groups that have none, once as it starts", async () => {
		renderApp();
		await waitForStartupChecks();
		expect(callsTo("learn_group_order")).toHaveLength(1);
	});

	it("asks for no donation before there's a playlist, or over the player", async () => {
		const first = renderApp();
		await waitForStartupChecks();
		fireEvent.click(getStarted());
		expect(screen.queryByText("Enjoying Cinette?")).not.toBeInTheDocument();
		first.unmount();

		providers = [makeProvider({ lastUpdated: new Date().toISOString() })];
		renderApp("/player");
		await waitFor(() => expect(callsTo("get_providers")).toHaveLength(2));
		await act(async () => {});
		expect(screen.queryByText("Enjoying Cinette?")).not.toBeInTheDocument();
	});

	it("asks desktop users for a donation once they leave the start screen", async () => {
		providers = [makeProvider({ lastUpdated: new Date().toISOString() })];
		renderApp();
		await waitForStartupChecks();
		expect(screen.queryByText("Enjoying Cinette?")).not.toBeInTheDocument();

		fireEvent.click(getStarted());
		expect(screen.getByText("Enjoying Cinette?")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Dismiss donation prompt" }));
		expect(screen.queryByText("Enjoying Cinette?")).not.toBeInTheDocument();
		expect(localStorage.getItem("donation-last-shown")).toMatch(/^\d+$/);
	});

	it("asks once whether it may count the device, and for no donation then", async () => {
		allowed = null;
		providers = [makeProvider({ lastUpdated: new Date().toISOString() })];
		renderApp();
		await waitForStartupChecks();
		expect(screen.queryByText("Can we count you?")).not.toBeInTheDocument();

		fireEvent.click(getStarted());
		expect(screen.getByText("Can we count you?")).toBeInTheDocument();
		expect(screen.queryByText("Enjoying Cinette?")).not.toBeInTheDocument();
		// It asks to count today as it opens. Nothing leaves before a yes.
		expect(callsTo("count_today")).toHaveLength(1);

		fireEvent.click(screen.getByRole("button", { name: "Yes, that's fine" }));
		await waitFor(() =>
			expect(screen.queryByText("Can we count you?")).not.toBeInTheDocument()
		);
		expect(callsTo("set_tally_allowed")).toEqual([["set_tally_allowed", { allowed: true }]]);
		expect(callsTo("count_today")).toHaveLength(2);
		expect(screen.queryByText("Enjoying Cinette?")).not.toBeInTheDocument();
	});

	it("doesn't ask to count before there's a playlist, over the player, or on a yes", async () => {
		allowed = null;
		sessionStorage.setItem("splash-shown", "true");
		const settled = async (path = "/") => {
			const { unmount } = renderApp(path);
			await waitFor(() => expect(callsTo("get_tally").length).toBeGreaterThan(0));
			await act(async () => {});
			expect(screen.queryByText("Can we count you?")).not.toBeInTheDocument();
			unmount();
			invoke.mockClear();
		};
		await settled();
		providers = [makeProvider({ lastUpdated: new Date().toISOString() })];
		await settled("/player");
		allowed = true;
		await settled();
	});

	it("listens for consent requests and its own links on the desktop", async () => {
		renderApp();
		await waitFor(() =>
			expect(listen).toHaveBeenCalledWith("remote://consent", expect.any(Function))
		);
		await waitFor(() =>
			expect(listen).toHaveBeenCalledWith("remote://controller", expect.any(Function))
		);
		expect(screen.getByText("Connect dialog")).toBeInTheDocument();
		expect(screen.getByText("Hand-off")).toBeInTheDocument();
	});

	it("listens for both on an Android phone or tablet, which can be either side", async () => {
		vi.mocked(osPlatform).mockReturnValue("android");
		renderApp();
		await waitFor(() =>
			expect(listen).toHaveBeenCalledWith("remote://consent", expect.any(Function))
		);
		expect(screen.getByText("Connect dialog")).toBeInTheDocument();
		expect(screen.getByText("Hand-off")).toBeInTheDocument();
	});

	it("asks for consent on a TV, which is only controlled, but makes no links", async () => {
		vi.mocked(osPlatform).mockReturnValue("android");
		window.__CINETTE_TV__ = true;
		renderApp();
		await waitFor(() =>
			expect(listen).toHaveBeenCalledWith("remote://consent", expect.any(Function))
		);
		expect(listen).not.toHaveBeenCalledWith("remote://controller", expect.any(Function));
		expect(screen.queryByText("Connect dialog")).toBeNull();
		expect(screen.queryByText("Hand-off")).toBeNull();
	});

	it("listens for both on iOS", async () => {
		vi.mocked(osPlatform).mockReturnValue("ios");
		renderApp();
		await waitFor(() =>
			expect(listen).toHaveBeenCalledWith("remote://consent", expect.any(Function))
		);
		expect(screen.getByText("Connect dialog")).toBeInTheDocument();
		expect(screen.getByText("Hand-off")).toBeInTheDocument();
	});

	it("takes commands from other Cinette devices", async () => {
		renderApp();
		await waitFor(() =>
			expect(listen).toHaveBeenCalledWith("remote://command", expect.any(Function))
		);
	});

	it("opens the player when the viewer comes back from picture in picture", async () => {
		renderApp();
		await waitForStartupChecks();
		const change = vi.mocked(listen).mock.calls.find(([event]) => event === "mpv://pip")![1];
		await act(async () =>
			change({ event: "mpv://pip", id: 1, payload: { active: false, show: true } })
		);
		expect(screen.getByText("Player page")).toBeInTheDocument();
	});

	it("follows changes to the library of the device it controls", async () => {
		renderApp();
		await waitFor(() =>
			expect(listen).toHaveBeenCalledWith(
				"remote://link-library-changed",
				expect.any(Function)
			)
		);
	});

	it.each([
		["a phone", "ios", false],
		["a computer", "macos", false],
		["a TV", "android", true],
	] as const)(
		"takes the start screen of %s away when another device plays something there",
		async (_, os, tv) => {
			vi.mocked(osPlatform).mockReturnValue(os);
			if (tv) window.__CINETTE_TV__ = true;
			renderApp();
			expect(screen.getByText("IPTV Player")).toBeInTheDocument();

			const channel = makeChannel({ id: "mv1" });
			const play = vi
				.mocked(listen)
				.mock.calls.find(([event]) => event === "remote://command")![1];
			await act(async () =>
				play({
					event: "remote://command",
					id: 1,
					payload: {
						token: 1,
						command: { action: "load", itemId: "mv1" },
						channel,
					},
				})
			);
			expect(screen.getByText("Player page")).toBeInTheDocument();
			expect(screen.queryByText("IPTV Player")).not.toBeInTheDocument();
			expect(sessionStorage.getItem("splash-shown")).toBe("true");
		}
	);

	it("skips the start screen for the rest of the session", async () => {
		sessionStorage.setItem("splash-shown", "true");
		localStorage.setItem("donation-last-shown", String(Date.now()));
		renderApp();

		expect(screen.queryByRole("button", { name: "Get Started →" })).not.toBeInTheDocument();
		expect(screen.getByText("Channel list page")).toBeInTheDocument();
		await waitFor(() => expect(check).toHaveBeenCalledOnce());
		expect(screen.queryByText("Enjoying Cinette?")).not.toBeInTheDocument();
	});

	it.each([
		["/", "Channel list page"],
		["/player", "Player page"],
		["/playlists", "Playlists page"],
		["/settings", "Settings page, update none"],
	])("opens %s on its page inside the app layout", (path, page) => {
		sessionStorage.setItem("splash-shown", "true");
		localStorage.setItem("donation-last-shown", String(Date.now()));
		renderApp(path);

		expect(screen.getByText(page)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Settings" })).toBeInTheDocument();
		expect(invoke).toHaveBeenCalledWith("plugin:mpv|mpv_set_visible", {
			visible: path === "/player",
		});
	});

	it.each([
		["/playlists", "TV settings page, update none"],
		["/settings", "TV settings page, update none"],
	])("opens %s on a TV on the TV's own page", (path, page) => {
		vi.mocked(osPlatform).mockReturnValue("android");
		window.__CINETTE_TV__ = true;
		sessionStorage.setItem("splash-shown", "true");
		localStorage.setItem("donation-last-shown", String(Date.now()));
		renderApp(path);

		expect(screen.getByText(page)).toBeInTheDocument();
		expect(screen.queryByText("Playlists page")).not.toBeInTheDocument();
		expect(screen.queryByText(/^Settings page/)).not.toBeInTheDocument();
	});

	it("reloads playlists and channels after the start screen refreshed a playlist", async () => {
		providers = [makeProvider({ lastUpdated: new Date(0).toISOString() })];
		autoRefreshPlaylist("p1");
		renderApp();

		await waitForStartupChecks();
		expect(screen.getByText("Playlists refreshed")).toBeInTheDocument();
		expect(callsTo("refresh_provider")).toEqual([["refresh_provider", { id: "p1" }]]);
		await waitFor(() => expect(callsTo("get_providers")).toHaveLength(2));
		expect(callsTo("get_all_channels")).toHaveLength(2);
	});

	it("loads playlists only once when none was due for a refresh", async () => {
		providers = [makeProvider({ lastUpdated: new Date().toISOString() })];
		autoRefreshPlaylist("p1");
		renderApp();

		await waitForStartupChecks();
		expect(screen.getByText("Playlists up to date")).toBeInTheDocument();
		expect(callsTo("refresh_provider")).toEqual([]);
		expect(callsTo("get_providers")).toHaveLength(1);
		expect(callsTo("get_all_channels")).toHaveLength(1);
	});

	it("offers an update on the start screen, then in a banner that holds back the donation prompt", async () => {
		vi.mocked(check).mockResolvedValue(
			fakeUpdate({ version: "2.1.0", body: "Faster startup" })
		);
		providers = [makeProvider({ lastUpdated: new Date().toISOString() })];
		renderApp("/settings");

		await screen.findByRole("button", { name: "Install Update" });
		// The banner waits for the start screen to close.
		expect(screen.queryByRole("button", { name: "Dismiss update" })).not.toBeInTheDocument();
		expect(screen.getByText("Settings page, update 2.1.0")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Skip for now →" }));
		expect(screen.queryByRole("button", { name: "Install Update" })).not.toBeInTheDocument();
		expect(screen.getByText("Update available — v2.1.0")).toBeInTheDocument();
		expect(screen.queryByText("Enjoying Cinette?")).not.toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Dismiss update" }));
		expect(screen.queryByText("Update available — v2.1.0")).not.toBeInTheDocument();
		expect(screen.getByText("Enjoying Cinette?")).toBeInTheDocument();
	});

	describe("with an update for the Android build from GitHub, on a TV", () => {
		const UPDATE = "Update available — v2.1.0";

		beforeEach(() => {
			vi.mocked(osPlatform).mockReturnValue("android");
			window.__CINETTE_TV__ = true;
			window.__CINETTE_STORE__ = "github";
			invoke.mockImplementation(async (command: string, args = {}) => {
				if (command === "get_install_info") return { installType: "apk", releaseUrl: "" };
				if (command === "check_android_update") return { version: "2.1.0", body: null };
				return backend(command, args);
			});
		});

		it("offers it in a notice once the start screen has gone, not in the banner", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			renderApp();
			await waitFor(() => expect(callsTo("check_android_update")).toHaveLength(1));
			await act(async () => {});
			// The start screen would have nothing to press for it.
			expect(screen.getByText("IPTV Player")).toBeInTheDocument();
			expect(screen.queryByText(UPDATE)).not.toBeInTheDocument();

			await act(() => vi.advanceTimersByTimeAsync(TV_SPLASH_HOLD_MS));

			expect(screen.queryByText("IPTV Player")).not.toBeInTheDocument();
			expect(screen.getByRole("status")).toHaveTextContent(UPDATE);
			expect(screen.getByRole("status")).toHaveFocus();
			expect(
				screen.queryByRole("button", { name: "Dismiss update" })
			).not.toBeInTheDocument();

			// The page behind gets the focus back.
			fireEvent.click(screen.getByRole("button", { name: "Later" }));
			expect(screen.queryByText(UPDATE)).not.toBeInTheDocument();
			expect(document.body).not.toHaveFocus();
			vi.useRealTimers();
		});

		it("keeps it off the player, and offers it when the video closes", async () => {
			sessionStorage.setItem("splash-shown", "true");
			renderApp("/player");
			await waitFor(() => expect(callsTo("check_android_update")).toHaveLength(1));
			await act(async () => {});

			expect(screen.getByText("Player page")).toBeInTheDocument();
			expect(screen.queryByText(UPDATE)).not.toBeInTheDocument();

			act(() => void window.__cinetteBack!());

			expect(screen.queryByText("Player page")).not.toBeInTheDocument();
			expect(screen.getByRole("status")).toHaveTextContent(UPDATE);
		});

		it("leaves it to the row in Settings there", async () => {
			sessionStorage.setItem("splash-shown", "true");
			renderApp("/settings");

			expect(await screen.findByText("TV settings page, update 2.1.0")).toBeInTheDocument();
			expect(screen.queryByText(UPDATE)).not.toBeInTheDocument();
		});
	});

	it("leaves out the update check, the support panel and the donation prompt on iOS", async () => {
		vi.mocked(osPlatform).mockReturnValue("ios");
		renderApp();

		await waitForStartupChecks();
		expect(screen.getByText("No EPG configured")).toBeInTheDocument();
		expect(screen.queryByText("Checking for updates")).not.toBeInTheDocument();
		expect(screen.queryByText("Up to date")).not.toBeInTheDocument();
		expect(screen.queryByText("Support Cinette")).not.toBeInTheDocument();
		expect(check).not.toHaveBeenCalled();
		// The lock screen's skip buttons get the default lengths.
		expect(invoke).toHaveBeenCalledWith("plugin:mpv|mpv_set_skip_intervals", {
			back: 10,
			forward: 10,
		});

		fireEvent.click(getStarted());
		expect(screen.getByText("Channel list page")).toBeInTheDocument();
		expect(screen.queryByText("Enjoying Cinette?")).not.toBeInTheDocument();
	});
});
