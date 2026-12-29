// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Category } from "@/lib/types";
import { CategoryFilter } from "./CategoryFilter";

const categories: Category[] = [
	{ id: "News", name: "News", channelCount: 12 },
	{ id: "Sports", name: "Sports", channelCount: 4 },
];

const chip = (name: RegExp) => screen.getByRole("button", { name });

describe("CategoryFilter", () => {
	afterEach(cleanup);

	it("shows an All chip and one chip per category with its channel count", () => {
		render(<CategoryFilter categories={categories} selected={null} onSelect={vi.fn()} />);
		const names = screen.getAllByRole("button").map((b) => b.textContent);
		expect(names).toEqual(["All", "News12", "Sports4"]);
	});

	it("highlights All when no category is chosen", () => {
		render(<CategoryFilter categories={categories} selected={null} onSelect={vi.fn()} />);
		expect(chip(/^All$/)).toHaveClass("bg-primary");
		expect(chip(/^News/)).not.toHaveClass("bg-primary");
	});

	it("highlights the chosen category instead of All", () => {
		render(<CategoryFilter categories={categories} selected="Sports" onSelect={vi.fn()} />);
		expect(chip(/^Sports/)).toHaveClass("bg-primary");
		expect(chip(/^All$/)).not.toHaveClass("bg-primary");
	});

	it("chooses a category when its chip is clicked", () => {
		const onSelect = vi.fn();
		render(<CategoryFilter categories={categories} selected={null} onSelect={onSelect} />);
		fireEvent.click(chip(/^News/));
		expect(onSelect).toHaveBeenCalledWith("News");
	});

	it("opens a group's menu from the chosen chip, and any chip's on a right click", () => {
		const onMenu = vi.fn();
		const props = { categories, selected: "News", onSelect: vi.fn() };
		render(<CategoryFilter {...props} onMenu={onMenu} />);
		const news = chip(/^News/);
		news.getBoundingClientRect = () => DOMRect.fromRect({ x: 5, y: 6, width: 7, height: 8 });
		expect(news).toHaveAttribute("aria-haspopup", "dialog");
		expect(news.querySelector("svg")).not.toBeNull();
		fireEvent.click(news);
		expect(onMenu).toHaveBeenCalledExactlyOnceWith(categories[0], {
			box: expect.objectContaining({ left: 5, bottom: 14 }),
			under: true,
		});
		expect(props.onSelect).not.toHaveBeenCalled();

		const sports = chip(/^Sports/);
		expect(sports).not.toHaveAttribute("aria-haspopup");
		expect(sports.querySelector("svg")).toBeNull();
		fireEvent.contextMenu(sports, { clientX: 1, clientY: 2 });
		expect(onMenu).toHaveBeenLastCalledWith(categories[1], {
			box: { left: 1, right: 1, top: 2, bottom: 2 },
		});
		fireEvent.click(sports);
		expect(props.onSelect).toHaveBeenCalledExactlyOnceWith("Sports");
	});

	describe("with what was just hidden", () => {
		const undo = vi.fn();
		const names = () => screen.getAllByRole("button").map((b) => b.textContent);
		const show = (at: number, last: { undo?: () => void } = { undo }) =>
			render(
				<CategoryFilter
					categories={categories}
					selected="News"
					onSelect={vi.fn()}
					hidden={{ text: "2 US groups", at, ...last }}
				/>
			);

		it("shows it in its place, with a way back", () => {
			show(1);
			expect(names()).toEqual(["All", "News12", "2 US groupsUndo", "Sports4"]);
			expect(chip(/Undo$/)).not.toHaveClass("bg-primary");
			fireEvent.click(chip(/Undo$/));
			expect(undo).toHaveBeenCalledOnce();
		});

		it("shows it at either end", () => {
			show(0);
			expect(names()[1]).toBe("2 US groupsUndo");
			cleanup();
			show(2);
			expect(names()).toEqual(["All", "News12", "Sports4", "2 US groupsUndo"]);
		});

		it("shows nothing when hiding failed", () => {
			show(1, {});
			expect(names()).toHaveLength(3);
		});
	});

	describe("the open group's place in the row", () => {
		const layout = (row: number, chips: Record<string, [left: number, width: number]>) => {
			const of = (el: HTMLElement) =>
				Object.entries(chips).find(([name]) => el.textContent.startsWith(name))?.[1];
			vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(row);
			vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (
				this: HTMLElement
			) {
				return of(this)?.[0] ?? 0;
			});
			vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
				this: HTMLElement
			) {
				return of(this)?.[1] ?? 0;
			});
		};
		const row = () => chip(/^All$/).parentElement!.parentElement!;
		afterEach(() => vi.restoreAllMocks());

		it("comes into view with a little beside it", () => {
			layout(300, { Sports: [500, 80] });
			const props = { categories, onSelect: vi.fn() };
			const { rerender } = render(<CategoryFilter {...props} selected={null} />);
			expect(row().scrollLeft).toBe(0);
			rerender(<CategoryFilter {...props} selected="Sports" />);
			expect(row().scrollLeft).toBe(312);
			// It stays where it is while the chip shows.
			row().scrollLeft = 400;
			rerender(<CategoryFilter {...props} categories={[...categories]} selected="Sports" />);
			expect(row().scrollLeft).toBe(400);
			row().scrollLeft = 900;
			rerender(<CategoryFilter {...props} categories={[...categories]} selected="Sports" />);
			expect(row().scrollLeft).toBe(468);
		});

		it("makes room for the way back first", () => {
			layout(300, { "1 US": [400, 150], Sports: [560, 200] });
			render(
				<CategoryFilter
					categories={categories}
					selected="Sports"
					onSelect={vi.fn()}
					hidden={{ text: "1 US group", at: 1, undo: vi.fn() }}
				/>
			);
			expect(row().scrollLeft).toBe(368);
		});
	});

	it("clears the choice when the chosen chip or All is clicked", () => {
		const onSelect = vi.fn();
		render(<CategoryFilter categories={categories} selected="News" onSelect={onSelect} />);
		fireEvent.click(chip(/^News/));
		fireEvent.click(chip(/^All$/));
		expect(onSelect.mock.calls).toEqual([[null], [null]]);
	});
});
