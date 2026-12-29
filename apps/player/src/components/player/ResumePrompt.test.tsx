// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ResumePrompt } from "./ResumePrompt";

type Props = Parameters<typeof ResumePrompt>[0];

/** Renders the prompt with a half watched film unless the test says otherwise. */
const renderPrompt = (overrides: Partial<Props> = {}) => {
	const props: Props = {
		title: "The Lantern Keeper",
		position: 1800,
		duration: 3600,
		stoppedAt: Date.now() / 1000 - 7300,
		onResume: vi.fn(),
		onStartOver: vi.fn(),
		onCancel: vi.fn(),
		...overrides,
	};
	render(<ResumePrompt {...props} />);
	return props;
};

/** The filled part of the progress bar. */
const progressFill = () =>
	screen.getByText(/left$/).closest("div")!.querySelector<HTMLElement>("[style]")!;
const poster = () => screen.getByRole("dialog").querySelector("img");

describe("ResumePrompt", () => {
	it("names the dialog after the item and says when it was stopped", () => {
		renderPrompt();
		const dialog = screen.getByRole("dialog", { name: "The Lantern Keeper" });
		expect(dialog).toHaveTextContent("You stopped 2 h ago");
	});

	it("shows where the viewer stopped and how much is left", () => {
		renderPrompt({ position: 4000, duration: 7300 });
		expect(screen.getByText("1:06:40")).toBeInTheDocument();
		expect(screen.getByText("55:00 left")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Resume from 1:06:40" })).toBeInTheDocument();
		expect(progressFill().style.width).toBe(`${(4000 / 7300) * 100}%`);
	});

	it("leaves out the bar when the length is unknown", () => {
		renderPrompt({ position: 95, duration: 0 });
		expect(screen.getByRole("button", { name: "Resume from 1:35" })).toBeInTheDocument();
		expect(screen.queryByText(/left$/)).toBeNull();
	});

	it("fills the bar no further than the end when the saved spot is past the length", () => {
		renderPrompt({ position: 700, duration: 600 });
		expect(progressFill().style.width).toBe("100%");
		expect(screen.getByText("0:00 left")).toBeInTheDocument();
	});

	it("shows the poster, until it fails to load", () => {
		renderPrompt({ poster: "http://img.example.com/lantern.jpg" });
		expect(poster()).toHaveAttribute("src", "http://img.example.com/lantern.jpg");
		fireEvent.error(poster()!);
		expect(poster()).toBeNull();
	});

	it("has no picture without a poster", () => {
		renderPrompt();
		expect(poster()).toBeNull();
	});

	it("starts on Resume, so Enter goes on watching", () => {
		renderPrompt();
		expect(screen.getByRole("button", { name: /^Resume/ })).toHaveFocus();
	});

	it("resumes when the viewer picks resume", () => {
		const props = renderPrompt();
		fireEvent.click(screen.getByRole("button", { name: "Resume from 30:00" }));
		expect(props.onResume).toHaveBeenCalledTimes(1);
		expect(props.onStartOver).not.toHaveBeenCalled();
		expect(props.onCancel).not.toHaveBeenCalled();
	});

	it("starts over when the viewer picks the beginning", () => {
		const props = renderPrompt();
		fireEvent.click(screen.getByRole("button", { name: "Start over" }));
		expect(props.onStartOver).toHaveBeenCalledTimes(1);
		expect(props.onResume).not.toHaveBeenCalled();
		expect(props.onCancel).not.toHaveBeenCalled();
	});

	it("cancels on Escape", () => {
		const props = renderPrompt();
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		expect(props.onCancel).toHaveBeenCalledTimes(1);
		expect(props.onResume).not.toHaveBeenCalled();
	});

	it("cancels on a click outside the box but not on one inside it", () => {
		const props = renderPrompt();
		fireEvent.click(screen.getByRole("heading"));
		expect(props.onCancel).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("dialog").parentElement as HTMLElement);
		expect(props.onCancel).toHaveBeenCalledTimes(1);
	});
});
