// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";

const os = vi.hoisted(() => ({ platform: "tv" }));
vi.mock("@/lib/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/platform")>()),
	getPlatform: () => os.platform,
}));

import { TV_FLOATING_ATTRIBUTE } from "@/lib/tv-focus";
import {
	NEAR_STACK_ID,
	NOTICE_AWAY,
	NOTICE_ENTER_GUARD,
	NOTICE_FADE,
	NOTICE_LIFE,
	NOTICE_LIFE_AFTER_KEY,
	NOTICE_LIFE_NEAR,
	NoticePanel,
	TV_STACK_ID,
} from "./NoticePanel";

/** A page button, and a notice showing `message` while there is one. */
const Page = ({
	message,
	onDismiss = () => {},
	action = false,
	brief,
}: {
	message: string | null;
	onDismiss?: () => void;
	action?: boolean;
	brief?: boolean;
}) => (
	<>
		<button type="button">Page</button>
		{message && (
			<NoticePanel shown={message} onDismiss={onDismiss} action={action} brief={brief}>
				<span>{message}</span>
				{action && <button type="button">Continue</button>}
			</NoticePanel>
		)}
	</>
);

/** A page button, and a notice with only an X, as off a TV. */
const PageWithDismiss = ({ onDismiss }: { onDismiss: () => void }) => (
	<>
		<button type="button">Page</button>
		<NoticePanel shown="Added" onDismiss={onDismiss}>
			<span>Added</span>
			<button type="button">Dismiss</button>
		</NoticePanel>
	</>
);

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
/** Moves the focus, and lets React catch up before the clock moves on. */
const focus = (el: HTMLElement) => act(() => el.focus());
const page = () => screen.getByRole("button", { name: "Page" });
const notice = () => screen.getByRole("status");
const life = () => screen.getByTestId("notice-life");

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	vi.useRealTimers();
	os.platform = "tv";
	// Each test makes its own column.
	document.getElementById(TV_STACK_ID)?.remove();
	document.getElementById(NEAR_STACK_ID)?.remove();
});

describe.each(["tv", "macos"])("NoticePanel that's brief, on %s", (platform) => {
	it("goes by itself, button and all, and leaves the focus on the page", () => {
		os.platform = platform;
		const onDismiss = vi.fn();
		const props = { action: true, brief: true, onDismiss };
		const { rerender } = render(<Page message={null} {...props} />);
		page().focus();
		rerender(<Page message="Hidden" {...props} />);
		expect(page()).toHaveFocus();
		expect(notice()).not.toHaveAttribute("tabindex");
		advance(NOTICE_LIFE_NEAR + NOTICE_FADE - 1);
		expect(onDismiss).not.toHaveBeenCalled();
		advance(1);
		expect(onDismiss).toHaveBeenCalledOnce();
	});

	it("waits while the focus is on its button", () => {
		os.platform = platform;
		const onDismiss = vi.fn();
		render(<Page message="Hidden" action brief onDismiss={onDismiss} />);
		focus(screen.getByRole("button", { name: "Continue" }));
		advance(NOTICE_LIFE_NEAR * 3);
		expect(onDismiss).not.toHaveBeenCalled();
		focus(page());
		advance(NOTICE_LIFE_NEAR + NOTICE_FADE);
		expect(onDismiss).toHaveBeenCalledOnce();
	});
});

describe("NoticePanel on a TV, without a button", () => {
	it("leaves the focus on the page and isn't a tab stop", () => {
		const { rerender } = render(<Page message={null} />);
		page().focus();
		rerender(<Page message="Added" />);
		expect(page()).toHaveFocus();
		expect(notice()).not.toHaveAttribute("tabindex");
	});

	it("stays 30 s, then fades and goes", () => {
		const onDismiss = vi.fn();
		render(<Page message="Added" onDismiss={onDismiss} />);
		advance(NOTICE_LIFE - 1);
		expect(notice()).not.toHaveClass("opacity-0");
		advance(1);
		expect(notice()).toHaveClass("opacity-0");
		advance(NOTICE_FADE - 1);
		expect(onDismiss).not.toHaveBeenCalled();
		advance(1);
		expect(onDismiss).toHaveBeenCalledOnce();
	});

	it("draws its time left as a line that runs down", () => {
		render(<Page message="Added" />);
		expect(life().style.getPropertyValue("--life")).toBe("1");
		expect(life().style.animationDuration).toBe(`${NOTICE_LIFE}ms`);
		expect(life()).toHaveAttribute("aria-hidden", "true");
	});

	it("stays 5 s after the next key press, with the line starting over from there", () => {
		const onDismiss = vi.fn();
		render(<Page message="Added" onDismiss={onDismiss} />);
		const before = life();
		advance(10_000);
		fireEvent.keyDown(document.body, { key: "ArrowDown" });
		// A new line, so its animation starts over.
		expect(life()).not.toBe(before);
		expect(Number(life().style.getPropertyValue("--life"))).toBeCloseTo(
			NOTICE_LIFE_AFTER_KEY / NOTICE_LIFE
		);
		expect(life().style.animationDuration).toBe(`${NOTICE_LIFE_AFTER_KEY}ms`);
		advance(NOTICE_LIFE_AFTER_KEY - 1);
		expect(notice()).not.toHaveClass("opacity-0");
		advance(1);
		expect(notice()).toHaveClass("opacity-0");
		advance(NOTICE_FADE);
		expect(onDismiss).toHaveBeenCalledOnce();
	});

	it("keeps less than 5 s when that's all it had left", () => {
		render(<Page message="Added" />);
		advance(NOTICE_LIFE - 3_000);
		fireEvent.keyDown(document.body, { key: "ArrowDown" });
		expect(life().style.animationDuration).toBe("3000ms");
		advance(2_999);
		expect(notice()).not.toHaveClass("opacity-0");
		advance(1);
		expect(notice()).toHaveClass("opacity-0");
	});

	it("counts only the first key press", () => {
		render(<Page message="Added" />);
		advance(10_000);
		fireEvent.keyDown(document.body, { key: "ArrowDown" });
		const after = life();
		advance(3_000);
		fireEvent.keyDown(document.body, { key: "ArrowDown" });
		// The line runs on, rather than starting over.
		expect(life()).toBe(after);
		advance(NOTICE_LIFE_AFTER_KEY - 3_000);
		expect(notice()).toHaveClass("opacity-0");
	});

	it("counts a key press that the page stopped on its way", () => {
		render(<Page message="Added" />);
		const stopper = document.createElement("button");
		stopper.addEventListener("keydown", (e) => e.stopPropagation());
		document.body.append(stopper);
		fireEvent.keyDown(stopper, { key: "ArrowDown" });
		expect(life().style.animationDuration).toBe(`${NOTICE_LIFE_AFTER_KEY}ms`);
		stopper.remove();
	});

	it("starts over for something new, key press and all", () => {
		const onDismiss = vi.fn();
		const { rerender } = render(<Page message="One" onDismiss={onDismiss} />);
		advance(10_000);
		fireEvent.keyDown(document.body, { key: "ArrowDown" });
		advance(4_000);
		const cut = life();
		rerender(<Page message="Two" onDismiss={onDismiss} />);
		expect(life()).not.toBe(cut);
		expect(life().style.animationDuration).toBe(`${NOTICE_LIFE}ms`);
		advance(NOTICE_LIFE - 1);
		expect(notice()).not.toHaveClass("opacity-0");
		const full = life();
		fireEvent.keyDown(document.body, { key: "ArrowDown" });
		expect(life()).not.toBe(full);
		expect(life().style.animationDuration).toBe("1ms");
		advance(1 + NOTICE_FADE);
		expect(onDismiss).toHaveBeenCalledOnce();
	});

	it("stops listening for keys once it's gone", () => {
		const spy = vi.spyOn(window, "removeEventListener");
		render(<Page message="Added" />).unmount();
		expect(spy).toHaveBeenCalledWith("keydown", expect.any(Function), { capture: true });
		spy.mockRestore();
	});

	it("shows its icon beside it, and no X", () => {
		render(<Page message="Added" />);
		expect(notice().querySelector("svg")).toHaveAttribute("aria-hidden", "true");
		expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
	});
});

describe("NoticePanel on a TV, with a button", () => {
	it("takes the focus itself and gives it back to the page when it goes", () => {
		const { rerender } = render(<Page message={null} action />);
		page().focus();
		rerender(<Page message="Added" action />);
		expect(notice()).toHaveFocus();
		// A place the D-pad moves from, into its buttons.
		expect(notice()).toHaveAttribute("tabindex", "0");
		rerender(<Page message={null} action />);
		expect(page()).toHaveFocus();
	});

	it("takes the focus again for something new", () => {
		const { rerender } = render(<Page message="One" action />);
		page().focus();
		rerender(<Page message="Two" action />);
		expect(notice()).toHaveFocus();
	});

	it("ignores OK for half a second after it takes the focus", () => {
		render(<Page message="Added" action />);
		// The D-pad moves on into it at once.
		expect(fireEvent.keyDown(notice(), { key: "ArrowDown" })).toBe(true);
		advance(NOTICE_ENTER_GUARD - 1);
		// fireEvent returns false when the press was cancelled.
		expect(fireEvent.keyDown(notice(), { key: "Enter" })).toBe(false);
		advance(1);
		expect(fireEvent.keyDown(notice(), { key: "Enter" })).toBe(true);
	});

	it("stays while it has the focus, with no line", () => {
		const onDismiss = vi.fn();
		render(<Page message="Added" onDismiss={onDismiss} action />);
		screen.getByRole("button", { name: "Continue" }).focus();
		advance(NOTICE_LIFE * 2);
		expect(onDismiss).not.toHaveBeenCalled();
		expect(screen.queryByTestId("notice-life")).toBeNull();
	});

	it("fades 4 s after the focus leaves it, then goes", () => {
		const onDismiss = vi.fn();
		render(<Page message="Added" onDismiss={onDismiss} action />);
		focus(page());
		advance(NOTICE_AWAY - 1);
		expect(notice()).not.toHaveClass("opacity-0");
		advance(1);
		expect(notice()).toHaveClass("opacity-0");
		advance(NOTICE_FADE);
		expect(onDismiss).toHaveBeenCalledOnce();
		// No line for this one either.
		expect(screen.queryByTestId("notice-life")).toBeNull();
	});

	it("stays when the focus comes back before it goes", () => {
		const onDismiss = vi.fn();
		render(<Page message="Added" onDismiss={onDismiss} action />);
		focus(page());
		advance(NOTICE_AWAY);
		expect(notice()).toHaveClass("opacity-0");
		focus(screen.getByRole("button", { name: "Continue" }));
		expect(notice()).not.toHaveClass("opacity-0");
		advance(NOTICE_LIFE);
		expect(onDismiss).not.toHaveBeenCalled();
	});

	it("leaves the focus where it went when it goes", () => {
		const { rerender } = render(<Page message={null} action />);
		page().focus();
		rerender(<Page message="Added" action />);
		const other = document.createElement("button");
		document.body.append(other);
		focus(other);
		rerender(<Page message={null} action />);
		expect(other).toHaveFocus();
		other.remove();
	});

	it("brings the focus back to an SVG control too", () => {
		const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute("tabindex", "0");
		document.body.append(svg);
		svg.focus();
		expect(document.activeElement).toBe(svg);
		const { rerender } = render(<Page message="Added" action />);
		expect(notice()).toHaveFocus();
		rerender(<Page message={null} action />);
		expect(document.activeElement).toBe(svg);
		svg.remove();
	});

	it("doesn't send the focus to something that left the page", () => {
		const outside = document.createElement("button");
		document.body.append(outside);
		outside.focus();
		const { rerender } = render(<Page message="Added" action />);
		outside.remove();
		rerender(<Page message={null} action />);
		expect(document.activeElement).not.toBe(outside);
	});
});

describe("NoticePanel", () => {
	it("dismisses with Escape, the TV's Back, and stops it there", () => {
		const onDismiss = vi.fn();
		render(<Page message="Added" onDismiss={onDismiss} action />);
		advance(NOTICE_ENTER_GUARD);
		fireEvent.keyDown(notice(), { key: "Enter" });
		expect(onDismiss).not.toHaveBeenCalled();
		const escape = new KeyboardEvent("keydown", {
			key: "Escape",
			bubbles: true,
			cancelable: true,
		});
		const reachedTop = vi.fn();
		document.addEventListener("keydown", reachedTop);
		notice().dispatchEvent(escape);
		document.removeEventListener("keydown", reachedTop);
		expect(onDismiss).toHaveBeenCalledOnce();
		// So the TV's Back stops here rather than going home.
		expect(escape.defaultPrevented).toBe(true);
		expect(reachedTop).not.toHaveBeenCalled();
	});

	it("stacks on a TV in one column at the top right, the newest on top", () => {
		render(
			<>
				<NoticePanel shown="One" onDismiss={() => {}}>
					One
				</NoticePanel>
				<NoticePanel shown="Two" onDismiss={() => {}}>
					Two
				</NoticePanel>
			</>
		);
		const [one, two] = screen.getAllByRole("status");
		const stack = document.getElementById(TV_STACK_ID)!;
		expect(one.parentElement).toBe(stack);
		expect(two.parentElement).toBe(stack);
		// The column runs upward, so the one that joined last shows on top.
		expect(one.nextElementSibling).toBe(two);
		expect(stack).toHaveClass("fixed", "top-[3.5rem]", "right-[2rem]", "flex-col-reverse");
		expect(stack.parentElement).toBe(document.body);
		// So the D-pad goes from it to the lists under it.
		expect(stack).toHaveAttribute(TV_FLOATING_ATTRIBUTE);
		expect(one).toHaveClass("rounded-[0.875rem]", "bg-card");
	});

	it("keeps one column for every notice that comes later", () => {
		const { unmount } = render(<Page message="One" />);
		const stack = document.getElementById(TV_STACK_ID);
		unmount();
		render(<Page message="Two" />);
		expect(notice().parentElement).toBe(stack);
		expect(document.querySelectorAll(`#${TV_STACK_ID}`)).toHaveLength(1);
	});

	describe("off a TV", () => {
		beforeEach(() => {
			os.platform = "android";
		});

		it("shows at the top, clear of a sheet's buttons, and leaves the focus alone", () => {
			const { rerender } = render(<Page message={null} action />);
			page().focus();
			rerender(<Page message="Added" action />);
			expect(page()).toHaveFocus();
			expect(notice()).not.toHaveAttribute("tabindex");
			expect(notice().querySelector("svg")).toBeNull();
			const stack = document.getElementById(NEAR_STACK_ID)!;
			expect(notice().parentElement).toBe(stack);
			expect(stack.parentElement).toBe(document.body);
			expect(stack).toHaveClass("fixed", "top-[calc(0.5rem+env(safe-area-inset-top))]");
			expect(stack).not.toHaveAttribute(TV_FLOATING_ATTRIBUTE);
			// Beside the notice, clicks go to the page.
			expect(stack).toHaveClass("pointer-events-none");
			expect(notice()).toHaveClass("pointer-events-auto");
		});

		it("puts a second notice under the first, without moving it", () => {
			render(
				<>
					<NoticePanel shown="One" onDismiss={() => {}}>
						One
					</NoticePanel>
					<NoticePanel shown="Two" onDismiss={() => {}}>
						Two
					</NoticePanel>
				</>
			);
			const [one, two] = screen.getAllByRole("status");
			expect(one.nextElementSibling).toBe(two);
			expect(one.parentElement).toHaveClass("flex-col");
		});

		it("lets OK through at once", () => {
			render(<Page message="Added" action />);
			const play = screen.getByRole("button", { name: "Continue" });
			expect(fireEvent.keyDown(play, { key: "Enter" })).toBe(true);
		});

		it("stays with a button, whatever else is done", () => {
			const onDismiss = vi.fn();
			render(<Page message="Added" onDismiss={onDismiss} action />);
			focus(screen.getByRole("button", { name: "Continue" }));
			focus(page());
			fireEvent.keyDown(document.body, { key: "ArrowDown" });
			advance(NOTICE_LIFE * 2);
			expect(onDismiss).not.toHaveBeenCalled();
			expect(notice()).not.toHaveClass("opacity-0");
			expect(screen.queryByTestId("notice-life")).toBeNull();
		});

		it("fades and goes after 8 s without a button", () => {
			const onDismiss = vi.fn();
			render(<Page message="Added" onDismiss={onDismiss} />);
			// Only a TV's keys cut it short.
			fireEvent.keyDown(document.body, { key: "ArrowDown" });
			advance(NOTICE_LIFE_NEAR - 1);
			expect(notice()).not.toHaveClass("opacity-0");
			advance(1);
			expect(notice()).toHaveClass("opacity-0");
			expect(onDismiss).not.toHaveBeenCalled();
			advance(NOTICE_FADE);
			expect(onDismiss).toHaveBeenCalledOnce();
		});

		it("waits while a pointer is on it, then starts over", () => {
			const onDismiss = vi.fn();
			render(<Page message="Added" onDismiss={onDismiss} />);
			advance(NOTICE_LIFE_NEAR);
			expect(notice()).toHaveClass("opacity-0");
			fireEvent.pointerEnter(notice());
			expect(notice()).not.toHaveClass("opacity-0");
			advance(NOTICE_LIFE_NEAR * 3);
			expect(notice()).not.toHaveClass("opacity-0");

			fireEvent.pointerLeave(notice());
			advance(NOTICE_LIFE_NEAR - 1);
			expect(notice()).not.toHaveClass("opacity-0");
			advance(1 + NOTICE_FADE);
			expect(onDismiss).toHaveBeenCalledOnce();
		});

		it("waits while the focus is in it, also once the pointer leaves", () => {
			const onDismiss = vi.fn();
			render(<PageWithDismiss onDismiss={onDismiss} />);
			fireEvent.pointerEnter(notice());
			focus(screen.getByRole("button", { name: "Dismiss" }));
			fireEvent.pointerLeave(notice());
			advance(NOTICE_LIFE_NEAR * 3);
			expect(notice()).not.toHaveClass("opacity-0");

			focus(page());
			advance(NOTICE_LIFE_NEAR + NOTICE_FADE);
			expect(onDismiss).toHaveBeenCalledOnce();
		});

		it("waits for the pointer when it shows something new under it", () => {
			const onDismiss = vi.fn();
			const { rerender } = render(<Page message="One" onDismiss={onDismiss} />);
			fireEvent.pointerEnter(notice());
			rerender(<Page message="Two" onDismiss={onDismiss} />);
			advance(NOTICE_LIFE_NEAR * 3);
			expect(onDismiss).not.toHaveBeenCalled();
		});
	});
});
