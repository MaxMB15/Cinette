// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TvFavoriteButton } from "./TvFavoriteButton";

describe("TvFavoriteButton", () => {
	afterEach(cleanup);

	it("shows an empty heart to add with and a filled one to take out with", () => {
		const { rerender } = render(<TvFavoriteButton isFavorite={false} onToggle={() => {}} />);
		const heart = (name: string) => screen.getByRole("button", { name }).querySelector("svg");
		expect(heart("Add to favorites")).not.toHaveClass("fill-current");
		rerender(<TvFavoriteButton isFavorite onToggle={() => {}} />);
		expect(heart("Remove from favorites")).toHaveClass("fill-current");
	});

	it("keeps its heart whole beside a label that doesn't fit", () => {
		render(<TvFavoriteButton isFavorite onToggle={() => {}} className="w-full" />);
		expect(screen.getByRole("button")).toHaveClass("[&>svg]:shrink-0", "w-full");
	});

	it("reports a press", () => {
		const onToggle = vi.fn();
		render(<TvFavoriteButton isFavorite onToggle={onToggle} />);
		fireEvent.click(screen.getByRole("button"));
		expect(onToggle).toHaveBeenCalledTimes(1);
	});
});
