// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { PlaybackStatus } from "@/lib/destination";
import type { Link } from "@/lib/remote-control";
import { fakeDestination, playbackState } from "@/test/destination-fixtures";

const control = vi.hoisted(() => ({
	link: null as Link | null,
	leave: vi.fn<() => Promise<void>>(),
}));
vi.mock("@/hooks/useRemoteControl", () => ({ useRemoteControl: () => control }));
vi.mock("@/components/channels/ChannelList", () => ({
	ChannelList: () => <p>This device's channels</p>,
}));
vi.mock("@/components/tv/TvBrowse", () => ({ TvBrowse: () => <p>The TV's screens</p> }));
const platform = vi.hoisted(() => ({ controller: true }));
vi.mock("@/lib/platform", () => ({
	controlsOthers: () => platform.controller,
	getPlatform: () => "macos",
}));
vi.mock("@/components/remote/RemoteLibrary", () => ({
	RemoteLibrary: ({ link, onLeave }: { link: Link; onLeave: () => void }) => (
		<button type="button" onClick={onLeave}>
			{link.name}'s library
		</button>
	),
}));
vi.mock("@/components/remote/RemoteAway", async (importOriginal) => ({
	...(await importOriginal<typeof import("./RemoteAway")>()),
	RemoteAway: ({ link, onLeave }: { link: Link; onLeave: () => void }) => (
		<button type="button" onClick={onLeave}>
			{link.name} without Cinette
		</button>
	),
}));

import { ChannelsPage } from "./ChannelsPage";
import { LEAVE_FAILED } from "./RemoteControls";

/** The note for a device too old to send its library, which names it in its own element. */
const UPDATE = /to control it from here/;

const link = (phase: Link["phase"], features: string[] = []) =>
	({ id: 3, deviceId: "tv1", name: "Living Room", phase, features }) as unknown as Link;

describe("ChannelsPage", () => {
	it("shows this device's channels without a link", () => {
		control.link = null;
		render(<ChannelsPage />);
		expect(screen.getByText("This device's channels")).toBeInTheDocument();
	});

	it("asks for an update to a device too old to send its library, while it's connected or reconnecting", () => {
		for (const phase of [
			{ phase: "connected" },
			{ phase: "reconnecting", attempt: 1 },
		] as Link["phase"][]) {
			control.link = link(phase);
			const { unmount } = render(<ChannelsPage />);
			expect(screen.getByText(UPDATE)).toHaveTextContent(
				"Update Cinette on Living Room to control it from here."
			);
			expect(screen.queryByText("This device's channels")).not.toBeInTheDocument();
			unmount();
		}
	});

	it("disconnects from a device too old to send its library", () => {
		control.leave.mockResolvedValueOnce();
		control.link = link({ phase: "connected" });
		render(<ChannelsPage />);
		fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
		expect(control.leave).toHaveBeenCalledOnce();
	});

	it("shows the other device's library in the channel screens when it sends one", () => {
		control.link = link({ phase: "connected" }, ["library"]);
		render(<ChannelsPage />);
		expect(screen.getByText("Living Room's library")).toBeInTheDocument();
		expect(screen.queryByText(UPDATE)).not.toBeInTheDocument();
	});

	/** A link to a device Cinette isn't open on, with its player at `status`. */
	const awayLink = (status: PlaybackStatus, features: string[]) => ({
		...link({ phase: "connected" }, features),
		away: true,
		destination: fakeDestination(
			"cinette",
			"Living Room",
			playbackState({ status })
		) as unknown as Link["destination"],
	});

	it("says when Cinette isn't open there in place of its library, while nothing plays", () => {
		// An older device that doesn't send its library too.
		for (const features of [["library"], []]) {
			control.link = awayLink("paused", features);
			const { unmount } = render(<ChannelsPage />);
			expect(screen.getByText("Living Room without Cinette")).toBeInTheDocument();
			expect(screen.queryByText("Living Room's library")).toBeNull();
			expect(screen.queryByText(UPDATE)).toBeNull();
			unmount();
		}
		control.link = awayLink("playing", ["library"]);
		render(<ChannelsPage />);
		expect(screen.getByText("Living Room's library")).toBeInTheDocument();
	});

	it("disconnects from a device Cinette isn't open on", () => {
		control.leave.mockReset().mockResolvedValueOnce();
		control.link = awayLink("paused", ["library"]);
		render(<ChannelsPage />);
		fireEvent.click(screen.getByText("Living Room without Cinette"));
		expect(control.leave).toHaveBeenCalledOnce();
	});

	it("shows a TV's own screens, since a TV can't control others", () => {
		platform.controller = false;
		control.link = link({ phase: "connected" });
		render(<ChannelsPage />);
		expect(screen.getByText("The TV's screens")).toBeInTheDocument();
		platform.controller = true;
	});

	it("says when disconnecting from the library didn't work, after the library is gone", async () => {
		control.link = link({ phase: "connected" }, ["library"]);
		// The store lets the link go before the backend answers.
		control.leave.mockImplementationOnce(() => {
			control.link = null;
			return Promise.reject(new Error("gone"));
		});
		const { rerender } = render(<ChannelsPage />);
		fireEvent.click(screen.getByText("Living Room's library"));
		rerender(<ChannelsPage />);
		expect(await screen.findByRole("status")).toHaveTextContent(LEAVE_FAILED);
		expect(screen.getByText("This device's channels")).toBeInTheDocument();
		expect(control.leave).toHaveBeenCalledOnce();
	});

	it("keeps this device's channels while still asking", () => {
		control.link = link({ phase: "pending", expiresInMs: 1 });
		render(<ChannelsPage />);
		expect(screen.getByText("This device's channels")).toBeInTheDocument();
	});
});
