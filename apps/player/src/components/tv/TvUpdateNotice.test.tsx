// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
	NOTICE_AWAY,
	NOTICE_ENTER_GUARD,
	NOTICE_FADE,
	TV_STACK_ID,
} from "@/components/remote/NoticePanel";
import type { UpdateState } from "@/hooks/useUpdateChecker";
import { fakeUpdate, makeUpdateState } from "@/test/app-fixtures";
import { TvUpdateNotice } from "./TvUpdateNotice";

vi.mock("@/lib/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/platform")>()),
	getPlatform: () => "tv",
}));

const FAILED = "Update failed: No network";

const found = (overrides: Partial<UpdateState> = {}) =>
	makeUpdateState({ update: fakeUpdate(), ...overrides });

/** The page behind, and the notice for `state`. */
const Page = ({ state, hidden = false }: { state: UpdateState; hidden?: boolean }) => (
	<>
		<button type="button">Page</button>
		<TvUpdateNotice state={state} hidden={hidden} />
	</>
);

/** Shows the page with the focus on it, then the notice. */
const show = (state: UpdateState) => {
	const view = render(<Page state={makeUpdateState()} />);
	act(() => page().focus());
	view.rerender(<Page state={state} />);
	return view;
};

const page = () => screen.getByRole("button", { name: "Page" });
const notice = () => screen.queryByRole("status");
const button = (name: string) => screen.getByRole("button", { name });
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	document.getElementById(TV_STACK_ID)?.remove();
});

describe("TvUpdateNotice", () => {
	it("shows nothing without an update, or while it's hidden", () => {
		const { rerender } = show(makeUpdateState());
		expect(notice()).toBeNull();

		rerender(<Page state={found()} hidden />);
		expect(notice()).toBeNull();
		expect(page()).toHaveFocus();
	});

	it("names the version in the TV's column of notices, and says what Install does", () => {
		show(found());

		expect(document.getElementById(TV_STACK_ID)).toContainElement(notice());
		expect(notice()).toHaveTextContent("Update available — v2.0.0");
		expect(notice()).toHaveTextContent("Android asks before it installs.");
	});

	it("takes the focus for the remote, and ignores an OK meant for the page", () => {
		show(found());

		expect(notice()).toHaveFocus();
		expect(fireEvent.keyDown(button("Install"), { key: "Enter" })).toBe(false);
		advance(NOTICE_ENTER_GUARD);
		expect(fireEvent.keyDown(button("Install"), { key: "Enter" })).toBe(true);
	});

	it("installs", () => {
		const state = found();
		show(state);

		fireEvent.click(button("Install"));

		expect(state.install).toHaveBeenCalledOnce();
	});

	it("shows how far the download is on the same button, which keeps the focus and does nothing", () => {
		const { rerender } = show(found());
		act(() => button("Install").focus());
		const state = found({ installing: true, progress: 42 });
		rerender(<Page state={state} />);

		expect(button("Downloading… 42%")).toHaveFocus();
		expect(button("Downloading… 42%")).toHaveAttribute("aria-disabled", "true");
		fireEvent.click(button("Downloading… 42%"));
		expect(state.install).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: "Later" })).toBeNull();

		rerender(<Page state={found()} />);
		expect(button("Install")).toHaveFocus();
		expect(button("Install")).toHaveAttribute("aria-disabled", "false");
	});

	it("goes with Later, gives the focus back, and leaves the update for Settings", () => {
		const state = found();
		show(state);
		act(() => button("Later").focus());

		fireEvent.click(button("Later"));

		expect(notice()).toBeNull();
		expect(page()).toHaveFocus();
		expect(state.dismiss).not.toHaveBeenCalled();
	});

	it("goes with Back", () => {
		show(found());

		fireEvent.keyDown(notice()!, { key: "Escape" });

		expect(notice()).toBeNull();
	});

	it("goes by itself once the focus has left it", () => {
		show(found());

		act(() => page().focus());
		advance(NOTICE_AWAY);
		advance(NOTICE_FADE);

		expect(notice()).toBeNull();
	});

	it("stays away when the next check finds the same version, and shows a newer one", () => {
		const { rerender } = show(found());
		fireEvent.click(button("Later"));

		rerender(<Page state={found()} />);
		expect(notice()).toBeNull();

		rerender(<Page state={found({ update: fakeUpdate({ version: "2.1.0" }) })} />);
		expect(notice()).toHaveTextContent("Update available — v2.1.0");
	});

	it("comes back with the reason when a download it was put off during fails", () => {
		const { rerender } = show(found({ installing: true, progress: 10 }));
		fireEvent.keyDown(notice()!, { key: "Escape" });
		expect(notice()).toBeNull();

		const failed = found({ error: FAILED });
		rerender(<Page state={failed} />);

		expect(notice()).toHaveTextContent(FAILED);
		expect(notice()).not.toHaveTextContent("Android asks");
		expect(notice()).toHaveFocus();
		fireEvent.click(button("Install"));
		expect(failed.install).toHaveBeenCalledOnce();

		fireEvent.click(button("Later"));
		expect(notice()).toBeNull();
	});
});
