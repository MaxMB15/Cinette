// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { formatHHMM } from "@/lib/epg-window";
import type { RemoteSession } from "@/lib/tauri";
import { TvSessionsContext } from "./tv-nav";
import { TvControlledLine, TvCorner } from "./TvCorner";

const NOW = 1_800_000_000;

vi.mock("@/hooks/useNow", () => ({ useNow: () => NOW }));
vi.mock("@/lib/tauri", () => ({ remoteDisconnect: vi.fn() }));

import { remoteDisconnect } from "@/lib/tauri";

const session = (over: Partial<RemoteSession> = {}): RemoteSession => ({
	sessionId: "s1",
	deviceId: "d1",
	name: "Max's iPhone",
	deviceType: "phone",
	connected: true,
	...over,
});

const PHONE = session();
const TABLET = session({ sessionId: "s2", deviceId: "d2", name: "Den iPad" });

const withSessions = (sessions: RemoteSession[], ui: ReactNode) => (
	<TvSessionsContext.Provider value={sessions}>{ui}</TvSessionsContext.Provider>
);

beforeEach(() => {
	vi.mocked(remoteDisconnect)
		.mockReset()
		.mockResolvedValue(undefined as never);
});

describe("TvCorner", () => {
	it("shows only the time while nothing controls the TV", () => {
		render(<TvCorner />);
		expect(screen.getByText(formatHHMM(NOW))).toBeInTheDocument();
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("shows a pill for each device before the time", () => {
		render(withSessions([PHONE, TABLET], <TvCorner />));
		const pills = screen.getAllByRole("button");
		expect(pills.map((p) => p.getAttribute("aria-label"))).toEqual([
			"Disconnect Max's iPhone",
			"Disconnect Den iPad",
		]);
		const time = screen.getByText(formatHHMM(NOW));
		expect(pills[1].compareDocumentPosition(time)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
	});

	it.each([true, false])("draws each device as what it is (focusable: %s)", (focusable) => {
		const mac = session({ sessionId: "s2", name: "Max's Mac", deviceType: "mac" });
		render(withSessions([PHONE, mac], <TvCorner focusable={focusable} />));
		const pill = (name: string) => screen.getByText(name).closest(".rounded-full")!;
		expect(pill("Max's iPhone").querySelector(".lucide-smartphone")).toBeInTheDocument();
		expect(pill("Max's Mac").querySelector(".lucide-laptop")).toBeInTheDocument();
		expect(pill("Max's Mac").querySelector(".lucide-smartphone")).toBeNull();
	});

	it("draws a pill as the D-pad cursor's target, saying Disconnect only while focused", () => {
		render(withSessions([PHONE], <TvCorner />));
		const pill = screen.getByRole("button", { name: "Disconnect Max's iPhone" });
		expect(pill).toHaveClass("tv-cursor", "group/pill", "rounded-full", "h-[2.125rem]");
		expect(screen.getByText("Disconnect")).toHaveClass("hidden", "group-focus/pill:inline");
		expect(pill).toHaveTextContent("Max's iPhone");
		act(() => pill.focus());
		expect(pill).toHaveFocus();
	});

	it("shows a blue dot while the device is there", () => {
		render(withSessions([PHONE], <TvCorner />));
		const dot = screen.getByRole("button").firstElementChild!;
		expect(dot).toHaveClass("bg-primary");
		expect(dot).not.toHaveClass("bg-muted-foreground");
		expect(screen.queryByText("Reconnecting…")).toBeNull();
	});

	it("says Reconnecting, with a muted dot, while the device is away", () => {
		render(withSessions([session({ connected: false })], <TvCorner />));
		const pill = screen.getByRole("button", { name: "Disconnect Max's iPhone" });
		expect(pill.firstElementChild).toHaveClass("bg-muted-foreground");
		expect(pill.firstElementChild).not.toHaveClass("bg-primary");
		expect(screen.getByText("Reconnecting…")).toBeInTheDocument();
	});

	it("asks before it disconnects a device, and disconnects it on Disconnect", () => {
		render(withSessions([PHONE, TABLET], <TvCorner />));
		fireEvent.click(screen.getByRole("button", { name: "Disconnect Den iPad" }));
		expect(screen.getByRole("dialog", { name: "Disconnect Den iPad?" })).toBeInTheDocument();
		expect(screen.getByText(/it has to ask again/)).toBeInTheDocument();
		expect(remoteDisconnect).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
		expect(remoteDisconnect).toHaveBeenCalledExactlyOnceWith("s2");
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("keeps quiet when the device is already gone", async () => {
		vi.mocked(remoteDisconnect).mockRejectedValueOnce("gone");
		render(withSessions([PHONE], <TvCorner />));
		fireEvent.click(screen.getByRole("button", { name: "Disconnect Max's iPhone" }));
		fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
		await act(async () => {});
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("leaves the device connected on Cancel or Back", () => {
		render(withSessions([PHONE], <TvCorner />));
		const pill = screen.getByRole("button", { name: "Disconnect Max's iPhone" });
		fireEvent.click(pill);
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		fireEvent.click(pill);
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(remoteDisconnect).not.toHaveBeenCalled();
	});

	it("only names the devices in the player, where nothing takes the focus", () => {
		render(
			withSessions(
				[PHONE, session({ sessionId: "s2", connected: false })],
				<TvCorner focusable={false} />
			)
		);
		expect(screen.queryByRole("button")).toBeNull();
		expect(screen.getAllByText("Max's iPhone")).toHaveLength(2);
		expect(screen.queryByText("Disconnect")).toBeNull();
		expect(screen.getByText("Reconnecting…")).toBeInTheDocument();
		expect(screen.getAllByText("Max's iPhone")[0].closest(".rounded-full")).not.toHaveClass(
			"tv-cursor"
		);
	});

	it("leaves the time out when asked", () => {
		render(withSessions([PHONE], <TvCorner focusable={false} clock={false} />));
		expect(screen.queryByText(formatHHMM(NOW))).toBeNull();
		expect(screen.getByText("Max's iPhone")).toBeInTheDocument();
	});
});

describe("TvControlledLine", () => {
	it("draws nothing while nothing controls the TV", () => {
		render(<TvControlledLine />);
		expect(screen.queryByTestId("tv-controlled-line")).toBeNull();
	});

	it("draws a thin line over the top edge that takes no clicks while a device controls it", () => {
		render(withSessions([PHONE], <TvControlledLine />));
		const line = screen.getByTestId("tv-controlled-line");
		expect(line).toHaveAttribute("aria-hidden", "true");
		expect(line).toHaveClass(
			"pointer-events-none",
			"fixed",
			"top-0",
			"inset-x-0",
			"h-[0.1875rem]"
		);
	});
});
