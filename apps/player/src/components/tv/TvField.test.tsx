// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { TV_LIST_ATTRIBUTE } from "@/lib/tv-focus";
import { TvField, openSystemKeyboard, typeAtCaret, type TvFieldProps } from "./TvField";

const Field = ({ value: initial = "", ...props }: Partial<TvFieldProps>) => {
	const [value, setValue] = useState(initial);
	return (
		<TvField
			aria-label="Name"
			value={value}
			onChange={(e) => setValue(e.target.value)}
			{...props}
		/>
	);
};

const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Name" });
const caret = () => document.querySelector<HTMLElement>(".tv-caret")!;
/** The text drawn before the caret, which puts it in its place. */
const beforeCaret = () => caret().previousElementSibling!.textContent;
const moveTo = (at: number) =>
	act(() => {
		field().focus();
		field().setSelectionRange(at, at);
		fireEvent.select(field());
	});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("TvField", () => {
	it("keeps the system's keyboard closed when the D-pad reaches it", () => {
		render(<Field />);
		act(() => field().focus());
		expect(field()).toHaveFocus();
		expect(field().inputMode).toBe("none");
	});

	it("takes the focus again with OK, so the WebView opens the keyboard", () => {
		render(<Field />);
		act(() => field().focus());
		const blur = vi.spyOn(field(), "blur");
		const focus = vi.spyOn(field(), "focus");
		fireEvent.keyDown(field(), { key: "Enter" });
		expect(blur.mock.invocationCallOrder[0]).toBeLessThan(focus.mock.invocationCallOrder[0]);
		expect(field()).toHaveFocus();
		expect(field().inputMode).toBe("text");
	});

	it("says it's done with the keyboard's Done key, and not with OK", () => {
		const onDone = vi.fn();
		render(<Field onDone={onDone} />);
		act(() => field().focus());
		expect(field()).toHaveAttribute("enterkeyhint", "done");
		fireEvent.keyDown(field(), { key: "Enter" });
		expect(onDone).not.toHaveBeenCalled();
		fireEvent.keyDown(field(), { key: "Enter" });
		expect(onDone).toHaveBeenCalledOnce();
		expect(field().inputMode).toBe("none");
		expect(field()).toHaveFocus();
	});

	it("keeps the rest of the press from what takes the focus", () => {
		render(<Field />);
		act(() => field().focus());
		expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(false);
		expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(false);
		expect(fireEvent.keyDown(field(), { key: "a" })).toBe(true);
	});

	it("asks the Android app for the keyboard, once the field has the focus", () => {
		const show = vi.fn(() => expect(field()).toHaveFocus());
		window.__cinetteKeyboard = { show };
		render(<Field />);
		act(() => field().focus());
		expect(show).not.toHaveBeenCalled();
		fireEvent.keyDown(field(), { key: "Enter" });
		expect(show).toHaveBeenCalledOnce();
		delete window.__cinetteKeyboard;
	});

	it("needs nothing to be done with", () => {
		render(<Field />);
		act(() => openSystemKeyboard(field()));
		fireEvent.keyDown(field(), { key: "Enter" });
		expect(field().inputMode).toBe("none");
	});

	it("closes the keyboard again once the D-pad leaves", () => {
		render(<Field />);
		act(() => openSystemKeyboard(field()));
		act(() => field().blur());
		expect(field().inputMode).toBe("none");
	});

	it("opens the keyboard with the next OK once Back closed it and an arrow came through", () => {
		render(<Field value="ab" />);
		act(() => openSystemKeyboard(field()));
		fireEvent.keyDown(field(), { key: "a" });
		expect(field().inputMode).toBe("text");
		fireEvent.keyDown(field(), { key: "ArrowLeft" });
		expect(field().inputMode).toBe("none");
		fireEvent.keyDown(field(), { key: "Enter" });
		expect(field().inputMode).toBe("text");
	});

	it("opens the keyboard with the next OK once the app says Back closed it", () => {
		const onDone = vi.fn();
		const { unmount } = render(<Field onDone={onDone} />);
		act(() => openSystemKeyboard(field()));
		window.dispatchEvent(new Event("cinette-keyboard-closed"));
		expect(field().inputMode).toBe("none");
		fireEvent.keyDown(field(), { key: "Enter" });
		expect(field().inputMode).toBe("text");
		expect(onDone).not.toHaveBeenCalled();

		const removed = vi.spyOn(window, "removeEventListener");
		unmount();
		expect(removed).toHaveBeenCalledWith("cinette-keyboard-closed", expect.any(Function));
	});

	it("starts with the caret at the end of the text", () => {
		const select = vi.spyOn(HTMLInputElement.prototype, "setSelectionRange");
		render(<Field value="harbor" />);
		expect(select).toHaveBeenCalledExactlyOnceWith(6, 6);
		expect(field().selectionStart).toBe(6);
		expect(beforeCaret()).toBe("harbor");
	});

	it("draws the caret where the field's own is", () => {
		render(<Field value="harbor" />);
		moveTo(2);
		expect(beforeCaret()).toBe("ha");
	});

	it("stops a held arrow at either end, and lets a new press leave", () => {
		render(<Field value="ab" />);
		const taken = (key: string, repeat: boolean) =>
			!fireEvent.keyDown(field(), { key, repeat });
		moveTo(0);
		expect(taken("ArrowLeft", true)).toBe(true);
		expect(taken("ArrowLeft", false)).toBe(false);
		expect(taken("ArrowRight", true)).toBe(false);
		moveTo(2);
		expect(taken("ArrowRight", true)).toBe(true);
		expect(taken("ArrowLeft", true)).toBe(false);
		expect(taken("ArrowDown", true)).toBe(false);
		expect(taken("ArrowUp", true)).toBe(false);
	});

	it("scrolls a long text to keep the caret in view, both ways", () => {
		const offset = vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockReturnValue(500);
		vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(2);
		vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(300);
		render(<Field value="a long address" />);
		expect(field().scrollLeft).toBe(202);
		expect(caret().parentElement!.style.transform).toBe("translateX(-202px)");

		offset.mockReturnValue(300);
		moveTo(9);
		expect(field().scrollLeft).toBe(202);

		offset.mockReturnValue(50);
		moveTo(2);
		expect(field().scrollLeft).toBe(50);
		expect(caret().parentElement!.style.transform).toBe("translateX(-50px)");
	});

	it("moves the caret along as the field scrolls by itself", () => {
		render(<Field value="a long address" />);
		field().scrollLeft = 40;
		fireEvent.scroll(field());
		expect(caret().parentElement!.style.transform).toBe("translateX(-40px)");
	});

	it("is one box for the D-pad with what's before the text", () => {
		render(<Field lead={<i>icon</i>} className="h-4" />);
		const box = field().closest(`[${TV_LIST_ATTRIBUTE}]`)!;
		expect(box).toHaveAttribute(TV_LIST_ATTRIBUTE, "");
		expect(box).toHaveTextContent("icon");
		expect(box).toHaveClass("tv-field", "h-4");
	});

	it("gives its field to whoever asks", () => {
		let found: HTMLInputElement | null = null;
		const Owner = () => {
			const ref = useRef<HTMLInputElement>(null);
			return (
				<>
					<Field ref={ref} />
					<button onClick={() => (found = ref.current)}>Find</button>
				</>
			);
		};
		render(<Owner />);
		fireEvent.click(screen.getByText("Find"));
		expect(found).toBe(field());
	});
});

describe("typeAtCaret", () => {
	const type = (text: string | null) => act(() => typeAtCaret(field(), text));

	it("puts text in at the caret and moves past it", () => {
		render(<Field value="harbr" />);
		moveTo(4);
		type("o");
		expect(field()).toHaveValue("harbor");
		expect(field().selectionStart).toBe(5);
		expect(beforeCaret()).toBe("harbo");
		type("ur");
		expect(field()).toHaveValue("harbourr");
	});

	it("deletes the character before the caret, and nothing at the start", () => {
		render(<Field value="harrbor" />);
		moveTo(4);
		type(null);
		expect(field()).toHaveValue("harbor");
		expect(beforeCaret()).toBe("har");
		moveTo(0);
		type(null);
		expect(field()).toHaveValue("harbor");
	});

	it("replaces what's selected", () => {
		render(<Field value="harbor" />);
		act(() => field().setSelectionRange(1, 5));
		type(null);
		expect(field()).toHaveValue("hr");
		act(() => field().select());
		type("news");
		expect(field()).toHaveValue("news");
	});
});
