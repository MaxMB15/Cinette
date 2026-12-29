// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Eye, Heart } from "lucide-react";
import { TV_LIST_ATTRIBUTE } from "@/lib/tv-focus";
import { TvMenu, type TvMenuItem } from "./TvMenu";

const run = vi.fn();
const onClose = vi.fn();
const hide: TvMenuItem = { icon: Eye, label: "Hide", end: "41", run };
const like: TvMenuItem = { icon: Heart, filled: true, label: "Favorite", run };

const rect = (x: number, y: number, width: number, height: number) =>
	DOMRect.fromRect({ x, y, width, height });

/** A row in a list, which has the focus as the menu opens. */
const openOn = (props: Partial<Parameters<typeof TvMenu>[0]> = {}) => {
	const page = document.createElement("div");
	page.innerHTML = `<div ${TV_LIST_ATTRIBUTE}><button>Row</button></div>`;
	document.body.append(page);
	const [list, row] = [page.querySelector("div")!, page.querySelector("button")!];
	list.getBoundingClientRect = () => rect(80, 70, 260, 640);
	row.getBoundingClientRect = () => rect(80, 200, 260, 50);
	row.focus();
	render(<TvMenu label="US| News" sections={[[hide], [like]]} onClose={onClose} {...props} />);
	const dialog = screen.getByRole("dialog", { name: "US| News" });
	const [lit, card] = dialog.children as unknown as HTMLElement[];
	return { lit, card, row };
};

describe("TvMenu", () => {
	beforeEach(() => {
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
		expect(card.style.left).toBe("355px");
		expect(card.style.top).toBe("200px");
		expect(lit.style.cssText).toBe("left: 80px; top: 200px; width: 260px; height: 50px;");
	});

	it("can keep the whole list lit", () => {
		const { lit, card } = openOn({ litList: true });
		expect(card.style.top).toBe("200px");
		expect(lit.style.cssText).toBe("left: 80px; top: 70px; width: 260px; height: 640px;");
	});

	it("keeps the row lit when it's in no list", () => {
		const button = document.createElement("button");
		document.body.append(button);
		button.getBoundingClientRect = () => rect(10, 20, 30, 40);
		button.focus();
		render(<TvMenu label="It" sections={[[hide]]} litList onClose={onClose} />);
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
		expect([...card.children].map((el) => el.tagName)).toEqual([
			"BUTTON",
			"DIV",
			"BUTTON",
			"DIV",
			"P",
			"P",
		]);
		fireEvent.click(first);
		expect(run).toHaveBeenCalledOnce();
	});

	it("has no line under the last section with nothing below it", () => {
		const { card } = openOn({ sections: [[hide]] });
		expect([...card.children].map((el) => el.tagName)).toEqual(["BUTTON", "P"]);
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
});
