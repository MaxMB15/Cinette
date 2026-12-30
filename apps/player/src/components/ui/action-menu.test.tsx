// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Eye, Heart } from "lucide-react";
import { useSheetDrag } from "@/hooks/useSheetDrag";
import { TV_LIST_ATTRIBUTE } from "@/lib/tv-focus";
import { getPlatform } from "@/lib/platform";
import { ActionMenu, type ActionMenuItem } from "./action-menu";

vi.mock("@/hooks/useSheetDrag", async (importOriginal) => {
	const real = await importOriginal<typeof import("@/hooks/useSheetDrag")>();
	return { ...real, useSheetDrag: vi.fn(real.useSheetDrag) };
});
vi.mock("@/lib/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/platform")>()),
	getPlatform: vi.fn(),
}));

const run = vi.fn();
const onClose = vi.fn();
const hide: ActionMenuItem = { icon: Eye, label: "Hide", end: "41", run };
const like: ActionMenuItem = { icon: Heart, filled: true, label: "Favorite", run };

const rect = (x: number, y: number, width: number, height: number) =>
	DOMRect.fromRect({ x, y, width, height });

const place = (card: HTMLElement) =>
	["--left", "--top"].map((name) => card.style.getPropertyValue(name));

/** A row in a list, which has the focus as the menu opens. */
const openOn = (props: Partial<Parameters<typeof ActionMenu>[0]> = {}) => {
	const page = document.createElement("div");
	page.innerHTML = `<div ${TV_LIST_ATTRIBUTE}><button>Row</button></div>`;
	document.body.append(page);
	const [list, row] = [page.querySelector("div")!, page.querySelector("button")!];
	list.getBoundingClientRect = () => rect(80, 70, 260, 640);
	row.getBoundingClientRect = () => rect(80, 200, 260, 50);
	row.focus();
	render(
		<ActionMenu label="US| News" sections={[[hide], [like]]} onClose={onClose} {...props} />
	);
	const dialog = screen.getByRole("dialog", { name: "US| News" });
	const card = dialog.lastElementChild as HTMLElement;
	const lit = dialog.firstElementChild as HTMLElement;
	return { lit, card, row, dialog };
};

/** What's in the card, after its title. */
const tags = (card: HTMLElement) => [...card.children].map((el) => el.tagName);

describe("ActionMenu", () => {
	beforeEach(() => {
		vi.mocked(getPlatform).mockReturnValue("tv");
		document.documentElement.style.fontSize = "20px";
		vi.stubGlobal("innerWidth", 1280);
		vi.stubGlobal("innerHeight", 720);
	});
	afterEach(() => {
		cleanup();
		document.body.replaceChildren();
		document.documentElement.style.fontSize = "";
		vi.unstubAllGlobals();
		vi.clearAllMocks();
	});

	it("opens beside the row that had the focus, which stays lit", () => {
		const { lit, card } = openOn();
		expect(place(card)).toEqual(["350px", "200px"]);
		expect(lit.style.cssText).toBe("left: 80px; top: 200px; width: 260px; height: 50px;");
	});

	it("can keep the whole list lit", () => {
		const { lit, card } = openOn({ litList: true });
		expect(place(card)).toEqual(["350px", "200px"]);
		expect(lit.style.cssText).toBe("left: 80px; top: 70px; width: 260px; height: 640px;");
	});

	it("keeps the row lit when it's in no list", () => {
		const button = document.createElement("button");
		document.body.append(button);
		button.getBoundingClientRect = () => rect(10, 20, 30, 40);
		button.focus();
		render(<ActionMenu label="It" sections={[[hide]]} litList onClose={onClose} />);
		const lit = screen.getByRole("dialog").firstElementChild as HTMLElement;
		expect(lit.style.top).toBe("20px");
	});

	it("lists what there is to do, with a line between the sections", () => {
		const { card } = openOn({ children: <p>Below</p> });
		const [first, second] = screen.getAllByRole("button", { name: /^(Hide|Favorite)/ });
		expect(first).toHaveTextContent("Hide41");
		expect(first).toHaveFocus();
		expect(second).toHaveTextContent(/^Favorite$/);
		expect(second.querySelectorAll("span")).toHaveLength(1);
		expect(first.querySelector("svg")).not.toHaveClass("fill-current");
		expect(second.querySelector("svg")).toHaveClass("fill-current");
		expect(tags(card)).toEqual(["DIV", "BUTTON", "DIV", "BUTTON", "DIV", "P", "P"]);
		fireEvent.click(first);
		expect(run).toHaveBeenCalledOnce();
	});

	it("has no line under the last section with nothing below it", () => {
		const { card } = openOn({ sections: [[hide]] });
		expect(tags(card)).toEqual(["DIV", "BUTTON", "P"]);
	});

	it("has no line over what's below when there's nothing else", () => {
		const { card } = openOn({ sections: [], children: <p>Below</p> });
		expect(tags(card)).toEqual(["DIV", "P", "P"]);
	});

	it("says how it goes", () => {
		openOn({ status: "One moment" });
		expect(screen.getByRole("status")).toHaveTextContent("One moment");
		cleanup();
		openOn();
		expect(screen.getByRole("status")).toBeEmptyDOMElement();
	});

	it("closes on Back", () => {
		openOn();
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		expect(onClose).toHaveBeenCalledOnce();
	});

	it("leaves the arrows to a TV's remote", () => {
		openOn();
		const [first] = screen.getAllByRole("button", { name: /^Hide/ });
		expect(fireEvent.keyDown(first, { key: "ArrowDown" })).toBe(true);
		expect(first).toHaveFocus();
	});

	describe("on a computer or a phone", () => {
		beforeEach(() => vi.mocked(getPlatform).mockReturnValue("macos"));

		it("opens where it's told, and dims nothing itself", () => {
			const box = { left: 400, right: 400, top: 90, bottom: 90 };
			const { card, dialog } = openOn({ at: { box } });
			expect(place(card)).toEqual(["410px", "90px"]);
			expect(dialog.children).toHaveLength(1);
			cleanup();
			expect(place(openOn({ at: { box, under: true } }).card)).toEqual(["400px", "100px"]);
		});

		it("follows what it's told", () => {
			const at = (left: number) => ({ box: { left, right: left, top: 90, bottom: 90 } });
			const menu = (left: number) => (
				<ActionMenu label="It" sections={[[hide]]} at={at(left)} onClose={onClose} />
			);
			const { rerender } = render(menu(400));
			rerender(menu(500));
			const card = screen.getByRole("dialog").lastElementChild as HTMLElement;
			expect(place(card)).toEqual(["510px", "90px"]);
		});

		it("says what it's about, and more when there is more", () => {
			openOn({ detail: "41 channels" });
			expect(screen.getByText("US| News").nextElementSibling).toHaveTextContent(
				"41 channels"
			);
			cleanup();
			openOn();
			expect(screen.getByText("US| News").nextElementSibling).toBeNull();
		});

		it("moves over all of its buttons with the arrows, and around at the ends", () => {
			openOn({ children: <button>Sort</button> });
			const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
			expect(press("ArrowDown")).toBe(false);
			expect(screen.getByRole("button", { name: "Favorite" })).toHaveFocus();
			press("ArrowDown");
			expect(screen.getByRole("button", { name: "Sort" })).toHaveFocus();
			press("ArrowDown");
			expect(screen.getByRole("button", { name: /^Hide/ })).toHaveFocus();
			expect(press("a")).toBe(true);
			expect(screen.getByRole("button", { name: /^Hide/ })).toHaveFocus();
		});

		it("can be dragged away only as a phone's sheet", () => {
			openOn();
			expect(vi.mocked(useSheetDrag).mock.lastCall?.[0]).toMatchObject({ enabled: false });
			cleanup();
			vi.stubGlobal("innerWidth", 640);
			openOn();
			expect(vi.mocked(useSheetDrag).mock.lastCall?.[0]).toMatchObject({ enabled: false });
			cleanup();
			vi.stubGlobal("innerWidth", 639);
			openOn();
			expect(vi.mocked(useSheetDrag).mock.lastCall?.[0]).toEqual({ enabled: true, onClose });
			cleanup();
			vi.mocked(getPlatform).mockReturnValue("tv");
			openOn();
			expect(vi.mocked(useSheetDrag).mock.lastCall?.[0]).toMatchObject({ enabled: false });
		});
	});
});
