// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { RemoteSession } from "@/lib/tauri";
import { TvSessionsContext } from "./tv-nav";
import { TvPanel } from "./TvPanel";

const PHONE: RemoteSession = {
	sessionId: "s1",
	deviceId: "d1",
	name: "Max's iPhone",
	deviceType: "phone",
	connected: true,
};

const renderPanel = (
	props: Partial<Parameters<typeof TvPanel>[0]> = {},
	sessions: RemoteSession[] = []
) => {
	const onClose = vi.fn();
	render(
		<TvSessionsContext.Provider value={sessions}>
			<TvPanel title="Source" onClose={onClose} {...props}>
				<button type="button">Pick</button>
			</TvPanel>
		</TvSessionsContext.Provider>
	);
	return { onClose };
};

describe("TvPanel", () => {
	it("names the dialog and heads it with the title", () => {
		renderPanel();
		expect(screen.getByRole("dialog", { name: "Source" })).toBeInTheDocument();
		expect(screen.getByRole("heading", { name: "Source" })).toBeInTheDocument();
	});

	it("takes the focus onto what's inside it", () => {
		renderPanel();
		expect(screen.getByRole("button", { name: "Pick" })).toHaveFocus();
	});

	it("sits on the right unless it's told otherwise, without a dimmed backdrop", () => {
		renderPanel();
		const overlay = screen.getByRole("dialog").parentElement;
		expect(overlay).toHaveClass("justify-end", "bg-transparent");
		expect(overlay).not.toHaveClass("justify-start");
	});

	it("sits on the left when asked", () => {
		renderPanel({ side: "left" });
		expect(screen.getByRole("dialog").parentElement).toHaveClass("justify-start");
	});

	it("starts its title near the top", () => {
		renderPanel();
		expect(screen.getByRole("dialog")).toHaveClass("pt-[1.25rem]");
	});

	it("moves its title below the corner while another device controls the TV", () => {
		renderPanel({}, [PHONE]);
		expect(screen.getByRole("dialog")).toHaveClass("pt-[3.25rem]");
		expect(screen.getByRole("dialog")).not.toHaveClass("pt-[1.25rem]");
	});

	it("leaves the title near the top on the left, away from the corner", () => {
		renderPanel({ side: "left" }, [PHONE]);
		expect(screen.getByRole("dialog")).toHaveClass("pt-[1.25rem]");
	});

	it("closes on Back", () => {
		const { onClose } = renderPanel();
		fireEvent.keyDown(screen.getByRole("button", { name: "Pick" }), { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(1);
	});
});
