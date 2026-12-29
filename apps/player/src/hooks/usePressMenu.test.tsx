// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRESS_MS, usePressMenu } from "./usePressMenu";

const open = vi.fn();
const onClick = vi.fn();
const Card = ({ menu = true }: { menu?: boolean }) => (
	<button {...usePressMenu(menu ? open : undefined)} onClick={onClick}>
		Card
	</button>
);
const card = () => screen.getByRole("button");
const finger = { pointerType: "touch", isPrimary: true, clientX: 40, clientY: 60 };
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const at = (x: number, y: number) => ({ box: { left: x, right: x, top: y, bottom: y } });

describe("usePressMenu", () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => {
		cleanup();
		vi.useRealTimers();
		vi.clearAllMocks();
	});

	it("opens on a right click, in place of the browser's own menu", () => {
		render(<Card />);
		const click = createEvent.contextMenu(card(), { clientX: 3, clientY: 4 });
		fireEvent(card(), click);
		expect(open).toHaveBeenCalledExactlyOnceWith(at(3, 4));
		expect(click.defaultPrevented).toBe(true);
	});

	it("opens under a finger that's held still, whose press then isn't a click", () => {
		render(<Card />);
		fireEvent.pointerDown(card(), finger);
		wait(PRESS_MS - 1);
		fireEvent.pointerMove(card(), { ...finger, clientX: 48 });
		expect(open).not.toHaveBeenCalled();
		wait(1);
		expect(open).toHaveBeenCalledExactlyOnceWith(at(40, 60));
		fireEvent.pointerUp(card(), finger);
		fireEvent.click(card());
		expect(onClick).not.toHaveBeenCalled();
		wait(0);
		fireEvent.pointerDown(card(), finger);
		fireEvent.pointerUp(card(), finger);
		fireEvent.click(card());
		expect(onClick).toHaveBeenCalledOnce();
	});

	it("leaves a tap alone", () => {
		render(<Card />);
		fireEvent.pointerDown(card(), finger);
		wait(PRESS_MS - 1);
		fireEvent.pointerUp(card(), finger);
		fireEvent.click(card());
		wait(PRESS_MS);
		expect(open).not.toHaveBeenCalled();
		expect(onClick).toHaveBeenCalledOnce();
	});

	it("gives up when the finger moves, or the page takes it to scroll", () => {
		render(<Card />);
		for (const end of [
			() => fireEvent.pointerMove(card(), { ...finger, clientX: 46, clientY: 67 }),
			() => fireEvent.pointerCancel(card(), finger),
		]) {
			fireEvent.pointerDown(card(), finger);
			end();
			wait(PRESS_MS);
		}
		expect(open).not.toHaveBeenCalled();
	});

	it("only counts a first finger", () => {
		render(<Card />);
		fireEvent.pointerDown(card(), { ...finger, pointerType: "mouse" });
		wait(PRESS_MS);
		fireEvent.pointerDown(card(), { ...finger, isPrimary: false });
		wait(PRESS_MS);
		expect(open).not.toHaveBeenCalled();
	});

	it("opens once when the browser has its own event for it", () => {
		render(<Card />);
		fireEvent.pointerDown(card(), finger);
		fireEvent.contextMenu(card(), { clientX: 40, clientY: 60 });
		wait(PRESS_MS);
		expect(open).toHaveBeenCalledOnce();
	});

	it("goes back to the first press's place each time", () => {
		render(<Card />);
		fireEvent.pointerDown(card(), finger);
		wait(PRESS_MS - 10);
		fireEvent.pointerDown(card(), { ...finger, clientX: 90 });
		wait(20);
		expect(open).not.toHaveBeenCalled();
		wait(PRESS_MS);
		expect(open).toHaveBeenCalledExactlyOnceWith(at(90, 60));
	});

	it("does nothing after it's gone, or without a menu", () => {
		const { unmount } = render(<Card />);
		fireEvent.pointerDown(card(), finger);
		unmount();
		wait(PRESS_MS);
		render(<Card menu={false} />);
		const click = createEvent.contextMenu(card());
		fireEvent(card(), click);
		fireEvent.pointerDown(card(), finger);
		wait(PRESS_MS);
		expect(click.defaultPrevented).toBe(false);
		expect(open).not.toHaveBeenCalled();
	});
});
