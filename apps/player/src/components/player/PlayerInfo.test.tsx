// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import type { LiveInfoDrawer } from "@/components/channels/LiveInfoDrawer";
import type { MovieInfoDrawer } from "@/components/channels/MovieInfoDrawer";
import type { SeriesDetailModal } from "@/components/channels/SeriesDetailModal";
import { makeChannel } from "@/test/channel-fixtures";
import { makeEpisode, makeMovie, makeOmdb } from "@/test/detail-fixtures";
import type { Channel } from "@/lib/types";
import { PlayerInfo } from "./PlayerInfo";

vi.mock("@/components/channels/SeriesDetailModal", () => ({
	SeriesDetailModal: (props: ComponentProps<typeof SeriesDetailModal>) => (
		<div role="dialog" aria-label={`Episodes of ${props.showTitle}`}>
			<p>
				Card {props.seriesChannelId}, playing {props.currentUrl}, details{" "}
				{props.prefetchedOmdbData?.imdbId}
			</p>
			{props.episodes.map((ep) => (
				<button key={ep.url} type="button" onClick={() => props.onPlay(ep, false)}>
					Play {ep.url}
				</button>
			))}
			<button type="button" onClick={props.onClose}>
				Close
			</button>
		</div>
	),
}));

vi.mock("@/components/channels/MovieInfoDrawer", () => ({
	MovieInfoDrawer: (props: ComponentProps<typeof MovieInfoDrawer>) => (
		<div role="dialog" aria-label={`About ${props.movie.name}`}>
			<p>
				Details {props.prefetchedOmdbData?.imdbId}
				{props.playing && ", playing"}
			</p>
			{[props.movie, otherSource, otherMovie].map((movie) => (
				<button key={movie.url} type="button" onClick={() => props.onPlay(movie, false)}>
					Play {movie.url}
				</button>
			))}
		</div>
	),
}));

vi.mock("@/components/channels/LiveInfoDrawer", () => ({
	LiveInfoDrawer: (props: ComponentProps<typeof LiveInfoDrawer>) => (
		<div role="dialog" aria-label={`Guide of ${props.channel.name}`}>
			<button type="button" onClick={props.onClose}>
				Close
			</button>
		</div>
	),
}));

const movie = makeMovie({ url: "http://a.example.test/m" });
/** The movie from another provider. */
const otherSource = { ...movie, url: "http://b.example.test/m" };
const otherMovie = makeMovie({ id: "mv2", url: "http://a.example.test/m2" });

const ep1 = makeEpisode(1, 1, "Pilot");
const ep2 = makeEpisode(1, 2, "Second");
/** The first episode again, from another provider. */
const ep1Copy = makeEpisode(1, 1, "Pilot", { id: "s1e1-b", url: "http://b.example.test/e1" });

/** The info of `channel`, with spies for what it calls. */
const renderInfo = (channel: Channel) => {
	const calls = { onClose: vi.fn(), onSwitchSource: vi.fn(), onPlay: vi.fn() };
	render(
		<PlayerInfo
			channel={channel}
			episodes={[ep1, ep1Copy, ep2]}
			seriesChannelId="show-card"
			prefetchedOmdbData={makeOmdb({ imdbId: "tt0111" })}
			{...calls}
		/>
	);
	return calls;
};

/** Clicks the drawer's play button for `url`. */
const play = (url: string) => fireEvent.click(screen.getByRole("button", { name: `Play ${url}` }));

describe("PlayerInfo", () => {
	it("shows the show's episodes for an episode, with its card and details", () => {
		renderInfo(ep1);
		expect(screen.getByRole("dialog", { name: "Episodes of Show" })).toHaveTextContent(
			`Card show-card, playing ${ep1.url}, details tt0111`
		);
	});

	it("plays another copy of the episode as another source of it", () => {
		const calls = renderInfo(ep1);
		play(ep1Copy.url);
		expect(calls.onClose).toHaveBeenCalledOnce();
		expect(calls.onSwitchSource).toHaveBeenCalledWith(ep1Copy.url);
		expect(calls.onPlay).not.toHaveBeenCalled();
	});

	it("plays another episode", () => {
		const calls = renderInfo(ep1);
		play(ep2.url);
		expect(calls.onClose).toHaveBeenCalledOnce();
		expect(calls.onPlay).toHaveBeenCalledWith(ep2);
		expect(calls.onSwitchSource).not.toHaveBeenCalled();
	});

	it("only closes for the episode and source that play", () => {
		const calls = renderInfo(ep1);
		play(ep1.url);
		expect(calls.onClose).toHaveBeenCalledOnce();
		expect(calls.onPlay).not.toHaveBeenCalled();
		expect(calls.onSwitchSource).not.toHaveBeenCalled();
	});

	it("shows a movie's details, and plays another source of it or another movie", () => {
		const calls = renderInfo(movie);
		expect(screen.getByRole("dialog", { name: "About Sintel" })).toHaveTextContent(
			"Details tt0111"
		);
		play(otherSource.url);
		expect(calls.onSwitchSource).toHaveBeenCalledWith(otherSource.url);
		play(otherMovie.url);
		expect(calls.onPlay).toHaveBeenCalledWith(otherMovie);
		play(movie.url);
		expect(calls.onClose).toHaveBeenCalledTimes(3);
		expect(calls.onSwitchSource).toHaveBeenCalledOnce();
		expect(calls.onPlay).toHaveBeenCalledOnce();
	});

	it("shows a live channel's guide", () => {
		const calls = renderInfo(makeChannel({ name: "News" }));
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(calls.onClose).toHaveBeenCalledOnce();
		expect(screen.getByRole("dialog", { name: "Guide of News" })).toBeTruthy();
	});

	it("shows nothing for a recording", () => {
		const { container } = render(
			<PlayerInfo
				channel={makeChannel({ contentType: "recording" })}
				episodes={[]}
				seriesChannelId=""
				onClose={vi.fn()}
				onSwitchSource={vi.fn()}
				onPlay={vi.fn()}
			/>
		);
		expect(container).toBeEmptyDOMElement();
	});
});
