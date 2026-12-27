// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { Play } from "lucide-react";
import {
	CodeTiles,
	DeviceIcon,
	DeviceLink,
	PickRow,
	Points,
	Stats,
	TimeLeft,
} from "./device-parts";

const iconOf = (node: Element) =>
	[...node.querySelector("svg")!.classList].find((name) => name.startsWith("lucide-"));

describe("DeviceIcon", () => {
	it.each([
		["mac", "lucide-laptop"],
		["linux-pc", "lucide-monitor"],
		["windows-pc", "lucide-monitor"],
		["iphone", "lucide-smartphone"],
		["ipad", "lucide-tablet"],
		["android-phone", "lucide-smartphone"],
		["android-tablet", "lucide-tablet"],
		["android-tv", "lucide-tv"],
		["fire-tv", "lucide-tv"],
		["toaster", "lucide-smartphone"],
		[undefined, "lucide-smartphone"],
	])("draws %s as %s", (type, icon) => {
		const { container } = render(<DeviceIcon type={type} />);
		expect(iconOf(container)).toBe(icon);
	});

	it("takes a class, and stays quiet beside the device's name", () => {
		const { container } = render(<DeviceIcon type="mac" className="size-4" />);
		const icon = container.querySelector("svg");
		expect(icon).toHaveClass("size-4");
		expect(icon).toHaveAttribute("stroke-width", "1.8");
		expect(icon).toHaveAttribute("aria-hidden", "true");
	});
});

describe("DeviceLink", () => {
	it("draws the device that asks first, in blue", () => {
		const { container } = render(<DeviceLink from="mac" to="fire-tv" />);
		const [from, dots, to] = [...container.firstElementChild!.children];
		expect([iconOf(from), iconOf(to)]).toEqual(["lucide-laptop", "lucide-tv"]);
		expect(from).toHaveClass("text-primary");
		expect(to).not.toHaveClass("text-primary");
		expect([...dots.children].map((dot) => (dot as HTMLElement).style.opacity)).toEqual([
			"1",
			"0.75",
			"0.55",
			"0.35",
			"0.2",
		]);
	});
});

describe("CodeTiles", () => {
	const tiles = (code: string) => {
		const { container } = render(<CodeTiles code={code} />);
		return [...container.querySelectorAll("[aria-hidden]")];
	};

	it("splits a code of six in two groups and reads it out digit by digit", () => {
		const shown = tiles("145482");
		expect(shown.map((tile) => tile.textContent).join("")).toBe("145482");
		expect(shown.map((tile) => tile.classList.contains("mr-1.5"))).toEqual([
			false,
			false,
			true,
			false,
			false,
			false,
		]);
		expect(screen.getByText("Code 1 4 5 4 8 2")).toHaveClass("sr-only");
	});

	it("leaves a code of another length in one group", () => {
		expect(tiles("1454").some((tile) => tile.classList.contains("mr-1.5"))).toBe(false);
	});
});

describe("TimeLeft", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("counts down from what was left when it showed, and stops at nothing", () => {
		vi.advanceTimersByTime(10_000);
		const { container, unmount } = render(<TimeLeft expiresAt={performance.now() + 4_000} />);
		const width = () => container.querySelector<HTMLElement>("[style]")!.style.width;
		expect(width()).toBe("100%");
		expect(container).toHaveTextContent("4 seconds left to answer");
		act(() => vi.advanceTimersByTime(3_000));
		expect(width()).toBe("25%");
		expect(container).toHaveTextContent("1 second left to answer");
		act(() => vi.advanceTimersByTime(2_000));
		expect(width()).toBe("0%");
		expect(container).toHaveTextContent("Expired");
		unmount();
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("Points", () => {
	it("draws what doesn't happen in gray", () => {
		render(
			<Points
				points={[
					{ icon: Play, text: "Plays" },
					{ icon: Play, text: "Stays", quiet: true },
				]}
			/>
		);
		const [plays, stays] = screen.getAllByRole("listitem");
		expect(plays.querySelector("svg")).toHaveClass("text-primary");
		expect(stays.querySelector("svg")).not.toHaveClass("text-primary");
	});
});

describe("PickRow", () => {
	it("ticks by its label and greys out when it can't be picked", () => {
		const onChange = vi.fn();
		const row = (disabled: boolean) => (
			<PickRow
				icon={Play}
				label="Home"
				value="Xtream"
				checked={false}
				disabled={disabled}
				onChange={onChange}
			/>
		);
		const { rerender } = render(row(false));
		const box = screen.getByRole("checkbox", { name: "Home Xtream" });
		box.click();
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(box.closest("label")).not.toHaveClass("opacity-50");
		rerender(row(true));
		expect(box).toBeDisabled();
		expect(box.closest("label")).toHaveClass("opacity-50");
	});
});

describe("Stats", () => {
	it("reads each number with what it counts", () => {
		render(<Stats label="Copied" stats={[{ count: 12, what: "titles copied" }]} />);
		expect(screen.getByRole("list", { name: "Copied" })).toHaveTextContent("12 titles copied");
	});
});
