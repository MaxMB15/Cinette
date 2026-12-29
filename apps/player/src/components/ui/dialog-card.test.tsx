// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DialogButton, DialogCard } from "./dialog-card";

type Props = Partial<Parameters<typeof DialogCard>[0]>;

const show = (props: Props = {}, onKey = vi.fn()) => {
	const onClose = vi.fn();
	render(
		// The player handles its shortcuts on a parent element like this one.
		<div data-testid="player" onKeyDown={onKey}>
			<DialogCard
				title="Stop?"
				onClose={onClose}
				buttons={<DialogButton>Stop</DialogButton>}
				{...props}
			/>
		</div>
	);
	return { onClose, onKey, dialog: screen.getByRole("dialog", { name: "Stop?" }) };
};

describe("DialogCard", () => {
	it("renders into the page, not into what opened it", () => {
		const { dialog } = show();
		expect(screen.getByTestId("player")).not.toContainElement(dialog);
	});

	it("starts on its first button, or on the title when asked to", () => {
		show();
		expect(screen.getByRole("button", { name: "Stop" })).toHaveFocus();
	});

	it("can start on the title", () => {
		show({ focusTitle: true });
		expect(screen.getByRole("heading", { name: "Stop?" })).toHaveFocus();
	});

	it("shows only the parts it's given", () => {
		const { dialog } = show();
		expect(dialog.querySelectorAll("p")).toHaveLength(0);
		expect(dialog.querySelector(".tv\\:col-start-2")).toBeNull();
		expect(dialog.firstElementChild).not.toHaveClass("tv:grid");
		// Under it, only the buttons.
		expect(dialog.lastElementChild!.childElementCount).toBe(1);
	});

	it("puts what goes beside the title before the rest", () => {
		const { dialog } = show({
			top: <i>top</i>,
			icon: <i>icon</i>,
			text: "text",
			aside: <i>aside</i>,
			children: <i>rest</i>,
			note: "note",
		});
		expect(dialog.textContent).toBe("topiconStop?textasiderestnoteStop");
		expect(dialog.firstElementChild).toHaveClass("tv:grid");
	});

	it("passes keys on unless it's told to keep them", () => {
		const { onKey } = show();
		fireEvent.keyDown(screen.getByRole("button"), { key: " " });
		expect(onKey).toHaveBeenCalledTimes(1);
	});

	it("keeps its keys, but not Escape or Tab, which close it and move the focus", () => {
		const { onKey, onClose } = show({ keepKeys: true, children: <input aria-label="Name" /> });
		fireEvent.keyDown(screen.getByRole("button"), { key: " " });
		fireEvent.keyDown(screen.getByRole("textbox"), { key: "a" });
		expect(onKey).not.toHaveBeenCalled();
		fireEvent.keyDown(screen.getByRole("button"), { key: "Tab" });
		expect(onKey).toHaveBeenCalledTimes(1);
		fireEvent.keyDown(screen.getByRole("button"), { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(1);
	});
});

describe("DialogButton", () => {
	it("is plain unless it's the one to go on with or deletes something", () => {
		render(
			<>
				<DialogButton>Cancel</DialogButton>
				<DialogButton kind="main">Allow</DialogButton>
				<DialogButton kind="danger">Remove</DialogButton>
			</>
		);
		expect(screen.getByRole("button", { name: "Cancel" })).toHaveClass("bg-accent");
		expect(screen.getByRole("button", { name: "Allow" })).toHaveClass("bg-primary");
		expect(screen.getByRole("button", { name: "Remove" })).toHaveClass("text-red-300");
		expect(screen.getByRole("button", { name: "Allow" })).toHaveAttribute("type", "button");
	});
});
