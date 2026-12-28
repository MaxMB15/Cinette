// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { groupSortPicks } from "@/lib/group-sort";
import { readGroupSort } from "@/lib/player-prefs";
import { TvGroupSort } from "./TvGroupSort";

const setUp = () => {
	render(<TvGroupSort sorting={{ sort: "smallest", picks: groupSortPicks(true) }} />);
	const button = screen.getByRole("button", { name: "Sort groups: Smallest first" });
	expect(button).toHaveTextContent("Smallest first");
	fireEvent.click(button);
};

describe("TvGroupSort", () => {
	beforeEach(() => localStorage.clear());
	afterEach(cleanup);

	it("opens the ways to sort, on the one in use", () => {
		setUp();
		// The page behind it doesn't show through.
		expect(screen.getByRole("dialog", { name: "Sort groups" })).toHaveClass("bg-card");
		expect(screen.getByRole("listbox", { name: "Ways to sort" })).toBeInTheDocument();
		expect(screen.getAllByRole("option")).toHaveLength(4);
		expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Smallest first");
	});

	it("saves the way that's picked and closes", () => {
		setUp();
		fireEvent.click(screen.getByRole("option", { name: "A to Z" }));
		expect(readGroupSort()).toBe("name");
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("closes on Back without a change", () => {
		setUp();
		fireEvent.keyDown(screen.getByRole("option", { selected: true }), { key: "Escape" });
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(localStorage).toHaveLength(0);
	});
});
