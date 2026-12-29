// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Heart } from "lucide-react";
import { TvRoundButton } from "./TvRoundButton";

afterEach(cleanup);

describe("TvRoundButton", () => {
	it("is a small button that says what it does under it", () => {
		const onClick = vi.fn();
		render(<TvRoundButton icon={Heart} label="Favorite" onClick={onClick} />);
		const button = screen.getByRole("button", { name: "Favorite" });
		expect(button).toHaveClass("size-[2.8rem]");
		expect(button).toHaveTextContent("Favorite");
		expect(button.querySelector("svg")).not.toHaveClass("fill-current");
		fireEvent.click(button);
		expect(onClick).toHaveBeenCalledOnce();
	});

	it("can be the main one, and filled in", () => {
		render(<TvRoundButton icon={Heart} label="Favorite" main filled />);
		const button = screen.getByRole("button");
		expect(button).toHaveClass("size-[3.6rem]");
		expect(button.querySelector("svg")).toHaveClass("fill-current");
	});
});
