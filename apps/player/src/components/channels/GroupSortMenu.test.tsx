// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { groupSortPicks } from "@/lib/group-sort";
import { readGroupSort } from "@/lib/player-prefs";
import { GroupSortMenu } from "./GroupSortMenu";

const button = () => screen.getByRole("button", { name: "Sort groups: A to Z" });

describe("GroupSortMenu", () => {
	beforeEach(() => localStorage.clear());
	afterEach(cleanup);

	it("says how the groups are sorted, and opens the ways there are", () => {
		render(<GroupSortMenu sorting={{ sort: "name", picks: groupSortPicks(false) }} />);
		expect(button()).toHaveAttribute("title", "Sort groups: A to Z");
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		fireEvent.click(button());
		const items = screen.getAllByRole("menuitemradio");
		expect(items.map((item) => item.textContent)).toEqual([
			"Largest first",
			"Smallest first",
			"A to Z",
			"Provider orderA to Z until the playlist refreshes",
		]);
		expect(items.map((item) => item.getAttribute("aria-checked"))).toEqual([
			"false",
			"false",
			"true",
			"false",
		]);
		expect(items[2].querySelector("svg")).not.toHaveClass("opacity-0");
		expect(items[0].querySelector("svg")).toHaveClass("opacity-0");
		expect(items.map((item) => item.querySelectorAll("span span").length)).toEqual([
			0, 0, 0, 1,
		]);
	});

	it("saves the way that's picked and closes", () => {
		render(<GroupSortMenu sorting={{ sort: "name", picks: groupSortPicks(true) }} />);
		fireEvent.click(button());
		fireEvent.click(screen.getByRole("menuitemradio", { name: "Provider order" }));
		expect(readGroupSort()).toBe("provider");
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});
});
