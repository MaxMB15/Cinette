// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { groupSortPicks } from "@/lib/group-sort";
import { readGroupSort } from "@/lib/player-prefs";
import { GroupSortMenu } from "./GroupSortMenu";

const button = () => screen.getByRole("button", { name: "Sort groups: Z to A" });
const items = () => screen.getAllByRole("menuitemradio");

describe("GroupSortMenu", () => {
	beforeEach(() => localStorage.clear());
	afterEach(cleanup);

	it("says how the groups are sorted, and opens the ways there are", () => {
		render(<GroupSortMenu picks={groupSortPicks("name-reversed", true)} />);
		expect(button()).toHaveAttribute("title", "Sort groups: Z to A");
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		fireEvent.click(button());
		expect(items().map((item) => item.textContent)).toEqual([
			"SizeLargest first",
			"NameZ to A",
			"ProviderAs listed",
		]);
		expect(items().map((item) => item.getAttribute("aria-checked"))).toEqual([
			"false",
			"true",
			"false",
		]);
		const [size, name] = items().map((item) => item.querySelector("svg"));
		expect(size).toHaveClass("opacity-0");
		expect(size).not.toHaveClass("rotate-180");
		expect(name).toHaveClass("rotate-180");
		expect(name).not.toHaveClass("opacity-0");
	});

	it("saves the way that's picked and closes, and turns the current one around", () => {
		render(<GroupSortMenu picks={groupSortPicks("name-reversed", true)} />);
		fireEvent.click(button());
		fireEvent.click(screen.getByRole("menuitemradio", { name: /^Provider/ }));
		expect(readGroupSort()).toBe("provider");
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
		fireEvent.click(button());
		fireEvent.click(screen.getByRole("menuitemradio", { name: /^Name/ }));
		expect(readGroupSort()).toBe("name");
	});
});
