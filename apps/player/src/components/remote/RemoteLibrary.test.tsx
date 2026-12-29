// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ContextType, ReactNode } from "react";
import { render, screen, fireEvent, act, waitFor, within } from "@testing-library/react";

vi.mock("@/lib/tauri", () => ({ remoteLibrary: vi.fn() }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router", () => ({ useNavigate: () => navigate }));

// The channel screens, reduced to what this page hands them.
vi.mock("@/components/channels/ChannelList", async () => {
	const { useChannels } = await import("@/hooks/useChannels");
	const { useLibrarySource, usePlay } = await import("@/hooks/useLibrary");
	const { useDownloads } = await import("@/hooks/useDownloads");
	return {
		ChannelList: () => {
			const { channels, loadingRest, providers, loading, toggleFavorite, guideVersion } =
				useChannels();
			const play = usePlay();
			const { downloads } = useDownloads();
			return (
				<div>
					<p>
						{useLibrarySource()} {loading ? "loading" : "loaded"} guide {guideVersion}
					</p>
					<p>
						{providers.length} providers, {downloads.length} downloads,{" "}
						{loadingRest ? "more to come" : "all here"}
					</p>
					{channels.map((ch) => (
						<div key={ch.id}>
							<button
								type="button"
								onClick={() =>
									play({ url: ch.url, channelName: ch.name, channel: ch })
								}
							>
								{ch.name}
							</button>
							<button
								type="button"
								onClick={() =>
									play({
										url: ch.url,
										channelName: ch.name,
										channel: ch,
										resume: true,
									})
								}
							>
								Resume {ch.name}
							</button>
							<button type="button" onClick={() => void toggleFavorite(ch.id)}>
								{ch.isFavorite ? "Unstar" : "Star"} {ch.name}
							</button>
						</div>
					))}
				</div>
			);
		},
	};
});

// The screen while the library loads, with its own tests.
vi.mock("@/components/remote/RemoteLoading", () => ({
	RemoteLoading: ({ link, onLeave }: { link: Link; onLeave: () => void }) => (
		<button type="button" onClick={onLeave}>
			Loading {link.id}
		</button>
	),
}));

import { remoteLibrary, type LibraryCall } from "@/lib/tauri";
import { RemoteLibrary } from "./RemoteLibrary";
import { ChannelsContext } from "@/hooks/useChannels";
import { channelsQuery } from "@/lib/queries";
import { RemoteCommandError } from "@/lib/cinette-destination";
import { remoteSource } from "@/lib/library";
import type { Link } from "@/lib/remote-control";
import type { Channel } from "@/lib/types";
import { deferred } from "@/test/deferred";
import { createTestQueryClient, wrapperFor } from "@/test/query";

const channel = (id: string, name: string, extra: Partial<Channel> = {}): Channel => ({
	id,
	name,
	url: `cinette-remote:${id}`,
	groupTitle: "UK",
	isFavorite: false,
	contentType: "live",
	sources: [],
	...extra,
});

const news = channel("live-1", "News");
const sport = channel("live-2", "Sport", { groupTitle: "Sports" });

const load = vi.fn<(item: unknown) => Promise<void>>();

const linkTo = (id: number, deviceId = "tv1") =>
	({ id, deviceId, name: "Living Room", destination: { load } }) as unknown as Link;

const link = linkTo(9);

const leave = vi.fn();

/** This device's own channels, which the page keeps everything else of. */
const own = {
	channels: [channel("mine", "Mine")],
	loadingRest: false,
	providers: [],
	loading: false,
	toggleFavorite: vi.fn(),
	guideVersion: 5,
} as unknown as NonNullable<ContextType<typeof ChannelsContext>>;

/** Answers each call by its name, as the other device would, on the links in `links`. */
const answer = (
	answers: Partial<Record<LibraryCall["name"], () => Promise<unknown>>>,
	links = [9]
) =>
	vi.mocked(remoteLibrary).mockImplementation((linkId, call) => {
		if (!links.includes(linkId)) throw new Error(`asked link ${linkId}`);
		const reply = answers[call.name];
		if (!reply) throw new Error(`unexpected ${call.name}`);
		return reply() as Promise<never>;
	});

const show = (client = createTestQueryClient(), shown = link) => {
	const Cache = wrapperFor(client);
	const wrapper = ({ children }: { children: ReactNode }) => (
		<Cache>
			<ChannelsContext.Provider value={own}>{children}</ChannelsContext.Provider>
		</Cache>
	);
	return render(<RemoteLibrary link={shown} onLeave={leave} />, { wrapper });
};

/** How many times link `id` asked for the channels. */
const channelCalls = (id: number) =>
	vi.mocked(remoteLibrary).mock.calls.filter(([l, call]) => l === id && call.name === "channels")
		.length;

beforeEach(() => {
	vi.mocked(remoteLibrary).mockReset();
	navigate.mockClear();
	leave.mockClear();
	load.mockReset().mockResolvedValue(undefined);
	answer({
		channels: async () => [news, sport],
		providers: async () => [{ id: "p1" }],
	});
});

afterEach(() => {
	vi.useRealTimers();
});

describe("RemoteLibrary", () => {
	it("shows the other device's channels in this device's screens", async () => {
		show();
		expect(screen.getByRole("button", { name: "Loading 9" })).toBeInTheDocument();
		expect(await screen.findByText("remote:9 loaded guide 0")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Loading 9" })).not.toBeInTheDocument();
		expect(screen.getByText("1 providers, 0 downloads, all here")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "News" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Mine" })).not.toBeInTheDocument();
	});

	it("keeps the channels loaded for an hour once nothing shows them", async () => {
		const client = createTestQueryClient();
		const view = show(client);
		await screen.findByRole("button", { name: "News" });
		vi.useFakeTimers();
		view.unmount();
		const { queryKey } = channelsQuery(remoteSource(9));
		act(() => vi.advanceTimersByTime(59 * 60 * 1000));
		expect(client.getQueryData(queryKey)).toEqual([news, sport]);
		act(() => vi.advanceTimersByTime(2 * 60 * 1000));
		expect(client.getQueryData(queryKey)).toBeUndefined();
	});

	it("says when the channels didn't load, and tries again", async () => {
		const again = deferred<Channel[]>();
		const channels = vi
			.fn()
			.mockRejectedValueOnce("link_timed_out")
			.mockReturnValue(again.promise);
		answer({ channels, providers: async () => [] });
		show();
		expect(
			await screen.findByText("Couldn't load the channels. Living Room didn't respond.")
		).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(await screen.findByRole("button", { name: "Loading 9" })).toBeInTheDocument();
		await act(async () => again.resolve([news]));
		expect(screen.getByRole("button", { name: "News" })).toBeInTheDocument();
		expect(channels).toHaveBeenCalledTimes(2);
	});

	it("disconnects from the screen it shows while loading", () => {
		answer({ channels: () => new Promise(() => {}), providers: async () => [] });
		show();
		fireEvent.click(screen.getByRole("button", { name: "Loading 9" }));
		expect(leave).toHaveBeenCalledOnce();
	});

	it("shows what the last link to the device loaded, and loads its own copy", async () => {
		const client = createTestQueryClient();
		show(client).unmount();
		await waitFor(() =>
			expect(client.getQueryData(channelsQuery(remoteSource(9)).queryKey)).toBeDefined()
		);
		const fresh = deferred<Channel[]>();
		answer(
			{ channels: () => fresh.promise, providers: async () => [{ id: "p1" }, { id: "p2" }] },
			[10]
		);
		show(client, linkTo(10));
		// Shown at once, before the new link's own copy answers.
		expect(screen.getByRole("button", { name: "Sport" })).toBeInTheDocument();
		expect(screen.getByText("1 providers, 0 downloads, all here")).toBeInTheDocument();
		expect(await screen.findByText("2 providers, 0 downloads, all here")).toBeInTheDocument();
		await act(async () => fresh.resolve([news]));
		expect(screen.queryByRole("button", { name: "Sport" })).not.toBeInTheDocument();
		expect(channelCalls(10)).toBe(1);
	});

	it("keeps its own copy when it shows again", async () => {
		const client = createTestQueryClient();
		show(client).unmount();
		await waitFor(() =>
			expect(client.getQueryData(channelsQuery(remoteSource(9)).queryKey)).toBeDefined()
		);
		answer({ channels: async () => [news], providers: async () => [] }, [10]);
		show(client, linkTo(10)).unmount();
		await waitFor(() => expect(channelCalls(10)).toBe(1));
		await waitFor(() => expect(client.isFetching()).toBe(0));
		show(client, linkTo(10));
		expect(screen.getByRole("button", { name: "News" })).toBeInTheDocument();
		await act(async () => {});
		expect(channelCalls(10)).toBe(1);
	});

	it("keeps showing what the last link loaded when the new copy doesn't load", async () => {
		const client = createTestQueryClient();
		show(client).unmount();
		await waitFor(() =>
			expect(client.getQueryData(channelsQuery(remoteSource(9)).queryKey)).toBeDefined()
		);
		answer(
			{ channels: async () => Promise.reject(new Error("gone")), providers: async () => [] },
			[10]
		);
		show(client, linkTo(10));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Couldn't update the channels. Living Room couldn't do that."
		);
		expect(screen.getByRole("button", { name: "Sport" })).toBeInTheDocument();
		expect(screen.queryByText(/Couldn't load/)).not.toBeInTheDocument();
	});

	it("says when the channels didn't update, and tries again", async () => {
		const client = createTestQueryClient();
		const again = deferred<Channel[]>();
		const channels = vi
			.fn<() => Promise<Channel[]>>()
			.mockResolvedValueOnce([news, sport])
			.mockRejectedValueOnce("link_not_connected")
			.mockReturnValue(again.promise);
		answer({ channels, providers: async () => [] });
		show(client);
		await screen.findByRole("button", { name: "Sport" });
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		// A change on the other device loads them again.
		await act(() =>
			client.invalidateQueries({ queryKey: channelsQuery(remoteSource(9)).queryKey })
		);
		expect(screen.getByRole("alert")).toHaveTextContent(
			"Couldn't update the channels. Couldn't reach Living Room."
		);
		expect(screen.getByRole("button", { name: "Sport" })).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		await act(async () => again.resolve([news]));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Sport" })).not.toBeInTheDocument();
		expect(channels).toHaveBeenCalledTimes(3);
	});

	it("shows nothing another device loaded", async () => {
		const client = createTestQueryClient();
		show(client).unmount();
		await waitFor(() =>
			expect(client.getQueryData(channelsQuery(remoteSource(9)).queryKey)).toBeDefined()
		);
		answer({ channels: () => new Promise(() => {}), providers: async () => [] }, [11]);
		show(client, linkTo(11, "den1"));
		expect(screen.getByRole("button", { name: "Loading 11" })).toBeInTheDocument();
	});

	it("keeps a star made while the channels were loading", async () => {
		const client = createTestQueryClient();
		show(client).unmount();
		await waitFor(() =>
			expect(client.getQueryData(channelsQuery(remoteSource(9)).queryKey)).toBeDefined()
		);
		const stale = deferred<Channel[]>();
		const channels = vi.fn<() => Promise<Channel[]>>().mockReturnValueOnce(stale.promise);
		answer({ channels, providers: async () => [], toggleFavorite: async () => true }, [10]);
		show(client, linkTo(10));
		fireEvent.click(screen.getByRole("button", { name: "Star News" }));
		expect(await screen.findByRole("button", { name: "Unstar News" })).toBeInTheDocument();
		// The other device read them before the star.
		await act(async () => stale.resolve([news, sport]));
		expect(screen.getByRole("button", { name: "Unstar News" })).toBeInTheDocument();
		// A big library isn't loaded a second time for it.
		expect(channels).toHaveBeenCalledOnce();
	});

	it("says there are no channels when the other device has none", async () => {
		answer({ channels: async () => [], providers: async () => [] });
		show();
		expect(await screen.findByText("No channels on Living Room")).toBeInTheDocument();
		expect(screen.getByText("Add a playlist there to watch it from here.")).toBeInTheDocument();
	});

	it("plays a pick on the other device, then opens the player page", async () => {
		show();
		fireEvent.click(await screen.findByRole("button", { name: "News" }));
		await waitFor(() =>
			expect(load).toHaveBeenCalledExactlyOnceWith(
				{ kind: "remote", itemId: "live-1", title: "News" },
				{ startAt: undefined }
			)
		);
		await waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith("/player"));
	});

	it("shows the channels with no provider until the providers come", async () => {
		const providers = deferred<{ id: string }[]>();
		answer({ channels: async () => [news], providers: () => providers.promise });
		show();
		expect(await screen.findByText(/^0 providers,/)).toBeInTheDocument();
		await act(async () => providers.resolve([{ id: "p1" }]));
		expect(screen.getByText(/^1 providers,/)).toBeInTheDocument();
	});

	describe("a movie that device stopped partway through", () => {
		const heat = channel("m1", "Heat", { contentType: "movie" });
		const item = { kind: "remote", itemId: "m1", title: "Heat" };
		const prompt = () => screen.queryByRole("dialog", { name: "Heat" });

		/** Picks Heat, which the other device stopped at 1:16. */
		const pickHeat = async () => {
			answer({
				channels: async () => [heat, news],
				providers: async () => [],
				playbackPosition: async () => ({
					contentKey: "movie:heat",
					positionSeconds: 76,
					durationSeconds: 7200,
					updatedAt: 0,
				}),
			});
			const view = show();
			fireEvent.click(await screen.findByRole("button", { name: "Heat" }));
			return view;
		};

		it("asks where to start, then resumes there", async () => {
			await pickHeat();
			expect(await screen.findByText("1:16")).toBeInTheDocument();
			expect(within(prompt()!).getByText("Heat")).toBeInTheDocument();
			expect(remoteLibrary).toHaveBeenLastCalledWith(9, {
				name: "playbackPosition",
				key: "movie:heat",
			});
			expect(load).not.toHaveBeenCalled();
			fireEvent.click(screen.getByRole("button", { name: "Resume from 1:16" }));
			expect(load).toHaveBeenCalledExactlyOnceWith(item, { startAt: 76 });
			expect(prompt()).toBeNull();
			await waitFor(() => expect(navigate).toHaveBeenCalledExactlyOnceWith("/player"));
		});

		it("starts it from the beginning", async () => {
			await pickHeat();
			fireEvent.click(await screen.findByRole("button", { name: "Start over" }));
			expect(load).toHaveBeenCalledExactlyOnceWith(item, { startAt: undefined });
		});

		it("goes on from there without asking when that's what was picked", async () => {
			await pickHeat();
			await screen.findByText("1:16");
			fireEvent.keyDown(prompt()!, { key: "Escape" });
			fireEvent.click(screen.getByRole("button", { name: "Resume Heat" }));
			await waitFor(() =>
				expect(load).toHaveBeenCalledExactlyOnceWith(item, { startAt: 76 })
			);
			expect(prompt()).toBeNull();
		});

		it("plays nothing when the question is closed", async () => {
			await pickHeat();
			await screen.findByRole("button", { name: "Resume from 1:16" });
			fireEvent.keyDown(prompt()!, { key: "Escape" });
			expect(prompt()).toBeNull();
			expect(load).not.toHaveBeenCalled();
		});

		it("drops the question for a newer pick", async () => {
			await pickHeat();
			await screen.findByRole("button", { name: "Resume from 1:16" });
			fireEvent.click(screen.getByRole("button", { name: "News" }));
			expect(prompt()).toBeNull();
			await waitFor(() =>
				expect(load).toHaveBeenCalledExactlyOnceWith(
					{ kind: "remote", itemId: "live-1", title: "News" },
					{ startAt: undefined }
				)
			);
		});

		it("plays nothing for a pick a newer one replaced before its place came", async () => {
			const place = deferred<null>();
			answer({
				channels: async () => [heat, news],
				providers: async () => [],
				playbackPosition: () => place.promise,
			});
			show();
			fireEvent.click(await screen.findByRole("button", { name: "Heat" }));
			fireEvent.click(screen.getByRole("button", { name: "News" }));
			await act(async () => place.resolve(null));
			expect(load).toHaveBeenCalledExactlyOnceWith(
				{ kind: "remote", itemId: "live-1", title: "News" },
				{ startAt: undefined }
			);
		});
	});

	it("says when the other device couldn't play a pick, until the next one", async () => {
		load.mockRejectedValueOnce(new RemoteCommandError("not_found", "load"));
		show();
		fireEvent.click(await screen.findByRole("button", { name: "News" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Couldn't play News. That isn't in the library on Living Room."
		);
		expect(navigate).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Sport" }));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("opens nothing for a pick a newer one replaced", async () => {
		const first = deferred();
		const second = deferred();
		load.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
		show();
		fireEvent.click(await screen.findByRole("button", { name: "News" }));
		await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
		fireEvent.click(screen.getByRole("button", { name: "Sport" }));
		await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
		await act(async () => first.reject(new Error("replaced")));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		await act(async () => second.resolve());
		expect(navigate).toHaveBeenCalledExactlyOnceWith("/player");
	});

	it("opens nothing for a pick that answers after the screens closed", async () => {
		const pick = deferred();
		load.mockReturnValueOnce(pick.promise);
		const view = show();
		fireEvent.click(await screen.findByRole("button", { name: "News" }));
		await waitFor(() => expect(load).toHaveBeenCalledOnce());
		view.unmount();
		await act(async () => pick.resolve());
		expect(navigate).not.toHaveBeenCalled();
	});

	it("stars a channel on the other device and shows it here", async () => {
		const toggleFavorite = vi.fn(async () => true);
		answer({
			channels: async () => [news, sport],
			providers: () => new Promise(() => {}),
			toggleFavorite,
		});
		show();
		fireEvent.click(await screen.findByRole("button", { name: "Star News" }));
		expect(await screen.findByRole("button", { name: "Unstar News" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Star Sport" })).toBeInTheDocument();
		expect(vi.mocked(remoteLibrary)).toHaveBeenCalledWith(9, {
			name: "toggleFavorite",
			id: "live-1",
		});
		expect(own.toggleFavorite).not.toHaveBeenCalled();
		// The providers are still loading, but the channels aren't, so they don't load again.
		expect(channelCalls(9)).toBe(1);
	});

	it("says when the favorites didn't change", async () => {
		answer({
			channels: async () => [news],
			providers: async () => [],
			toggleFavorite: async () => {
				throw new Error("gone");
			},
		});
		show();
		fireEvent.click(await screen.findByRole("button", { name: "Star News" }));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Couldn't change the favorites on Living Room."
		);
		expect(screen.getByRole("button", { name: "Star News" })).toBeInTheDocument();
	});
});
