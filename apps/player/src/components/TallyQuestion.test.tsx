// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TALLY_NEVER, TALLY_PROMISE, TALLY_SENDS } from "@/lib/tally-text";
import { TallyQuestion } from "./TallyQuestion";

const tv = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/lib/platform")>()),
	controlsOthers: () => !tv.on,
}));

const ask = () => {
	const onAnswer = vi.fn();
	render(<TallyQuestion onAnswer={onAnswer} />);
	return onAnswer;
};
const button = (name: string) => screen.getByRole("button", { name });

describe.each([
	["a computer or a phone", false],
	["a TV", true],
])("TallyQuestion on %s", (_, on) => {
	afterEach(cleanup);

	it("says all that a yes sends", () => {
		tv.on = on;
		ask();
		const dialog = screen.getByRole("dialog", { name: "Can we count you?" });
		for (const text of [TALLY_PROMISE, ...TALLY_SENDS, TALLY_NEVER]) {
			expect(dialog).toHaveTextContent(text);
		}
		expect(screen.getAllByRole("listitem")).toHaveLength(TALLY_SENDS.length);
		// The TV's own card has no line under it.
		expect(!!screen.queryByText("You can change this in Settings.")).toBe(!on);
	});

	it("starts on the no, with the yes in blue", () => {
		tv.on = on;
		ask();
		expect(button("No, not now")).toHaveFocus();
		expect(button("No, not now")).not.toHaveClass("bg-primary");
		expect(button("Yes, that's fine")).toHaveClass("bg-primary", "text-background");
	});

	it("takes the answer, and closing it for a no", () => {
		tv.on = on;
		const onAnswer = ask();
		fireEvent.click(button("Yes, that's fine"));
		expect(onAnswer).toHaveBeenLastCalledWith(true);
		fireEvent.click(button("No, not now"));
		expect(onAnswer).toHaveBeenLastCalledWith(false);
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		expect(onAnswer).toHaveBeenCalledTimes(3);
		expect(onAnswer).toHaveBeenLastCalledWith(false);
	});
});
