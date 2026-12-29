// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { WatchMark } from "@/lib/watched";
import { PosterMark, WatchBar, WatchedButton } from "./watch-mark";

afterEach(cleanup);

const started: WatchMark = { done: false, at: 0, share: 0.25, left: 2520 };
const fill = (container: HTMLElement) => container.querySelector<HTMLElement>("[style]");

describe("WatchBar", () => {
	it("fills as far as it's watched", () => {
		const { container } = render(<WatchBar share={0.4} className="mine" />);
		expect(fill(container)?.style.width).toBe("40%");
		expect(container.firstElementChild).toHaveClass("mine");
	});
});

describe("PosterMark", () => {
	it("says what's left of a started one, over a bar", () => {
		const { container } = render(<PosterMark mark={started} />);
		expect(container).toHaveTextContent("42 min left");
		expect(fill(container)?.style.width).toBe("25%");
		expect(screen.queryByLabelText("Watched")).toBeNull();
	});

	it("has no bar for a show whose episodes aren't known", () => {
		const show = { watched: 3, total: null, next: null };
		const { container } = render(<PosterMark mark={{ ...started, share: null, show }} />);
		expect(container).toHaveTextContent("3 watched");
		expect(fill(container)).toBeNull();
	});

	it("checks a watched one, unless a button does that", () => {
		const done = { ...started, done: true };
		const { container, rerender } = render(<PosterMark mark={done} />);
		expect(screen.getByLabelText("Watched")).toBeInTheDocument();
		expect(container).toHaveTextContent("");
		rerender(<PosterMark mark={done} badge={false} />);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("WatchedButton", () => {
	it("says what a press does", () => {
		const onToggle = vi.fn();
		const { rerender } = render(<WatchedButton watched={false} onToggle={onToggle} />);
		const button = screen.getByRole("button", { name: "Mark as watched" });
		expect(button).toHaveClass("opacity-0", "pointer-coarse:pointer-events-none");
		expect(button.firstElementChild).toHaveClass("bg-black/35");
		expect(button.querySelector("svg")).toHaveClass("opacity-0");
		fireEvent.click(button);
		expect(onToggle).toHaveBeenCalledOnce();

		rerender(<WatchedButton watched onToggle={onToggle} className="mine" />);
		const marked = screen.getByRole("button", { name: "Mark as not watched" });
		expect(marked).not.toHaveClass("opacity-0");
		expect(marked).toHaveClass("mine");
		expect(marked.querySelector("svg")).not.toHaveClass("opacity-0");
		expect(marked.firstElementChild).toHaveClass("bg-black/60");
		rerender(<WatchedButton plain watched onToggle={onToggle} />);
		expect(marked.firstElementChild).toHaveClass("bg-transparent");
	});
});
