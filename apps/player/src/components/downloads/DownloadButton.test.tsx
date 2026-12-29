// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { DownloadButton } from "./DownloadButton";
import { LibraryProvider } from "@/hooks/useLibrary";
import { remoteSource } from "@/lib/library";

const renderComplete = (onRemove: () => Promise<unknown> | undefined, removeSummary?: string) =>
	render(
		<DownloadButton
			state="complete"
			onStart={vi.fn()}
			onStop={vi.fn()}
			onRemove={onRemove}
			removeSummary={removeSummary}
		/>
	);

const confirmRemove = () => {
	fireEvent.click(screen.getByRole("button", { name: "Downloaded" }));
	fireEvent.click(screen.getByRole("button", { name: "Remove" }));
};

describe("DownloadButton", () => {
	afterEach(cleanup);

	it("isn't there for another device's library", () => {
		const button = (
			<DownloadButton
				state="complete"
				onStart={vi.fn()}
				onStop={vi.fn()}
				onRemove={vi.fn()}
			/>
		);
		const { rerender } = render(button);
		expect(screen.getByRole("button", { name: "Downloaded" })).toBeInTheDocument();
		rerender(<LibraryProvider value={{ source: remoteSource(2) }}>{button}</LibraryProvider>);
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("shows its state in words, or what it's for, only when asked", () => {
		const props = {
			state: "idle",
			onStart: vi.fn(),
			onStop: vi.fn(),
			onRemove: vi.fn(),
		} as const;
		const { rerender } = render(<DownloadButton {...props} />);
		const button = () => screen.getByRole("button");
		expect(button()).toHaveTextContent(/^$/);
		expect(button().querySelector("span")).toBeNull();
		rerender(<DownloadButton {...props} showLabel />);
		expect(button()).toHaveTextContent(/^Download$/);
		rerender(<DownloadButton {...props} showLabel="Season 2" />);
		expect(button()).toHaveTextContent(/^Season 2$/);
		expect(button()).toHaveAccessibleName("Download Season 2");
	});

	it("is busy until the download is added, and starts it once", async () => {
		let added = () => {};
		const onStart = vi.fn(() => new Promise<void>((resolve) => (added = resolve)));
		render(
			<DownloadButton state="idle" onStart={onStart} onStop={vi.fn()} onRemove={vi.fn()} />
		);
		const button = screen.getByRole("button");
		const idle = button.getAttribute("aria-label");
		fireEvent.click(button);
		expect(button).toHaveAttribute("aria-label", "Starting");
		fireEvent.click(button);
		expect(onStart).toHaveBeenCalledOnce();
		expect(screen.queryByRole("dialog")).toBeNull();

		await act(async () => added());
		expect(button).toHaveAttribute("aria-label", idle);
	});

	it("can start again after a download that couldn't be added", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const onStart = vi.fn(() => Promise.reject("no such channel"));
		render(
			<DownloadButton state="failed" onStart={onStart} onStop={vi.fn()} onRemove={vi.fn()} />
		);
		for (const times of [1, 2]) {
			fireEvent.click(screen.getByRole("button"));
			await act(async () => {});
			expect(onStart).toHaveBeenCalledTimes(times);
		}
		expect(logged).toHaveBeenCalledWith("[Downloads] couldn't start:", "no such channel");
		logged.mockRestore();
	});

	describe("after a failed download with a reason", () => {
		const open = () => {
			const onStart = vi.fn();
			const onRemove = vi.fn(() => Promise.resolve());
			render(
				<DownloadButton
					state="failed"
					error={"The provider refused the stream.\n403 Forbidden"}
					onStart={onStart}
					onStop={vi.fn()}
					onRemove={onRemove}
				/>
			);
			fireEvent.click(screen.getByRole("button"));
			const dialog = screen.getByRole("dialog", { name: "Download failed" });
			expect(dialog).toHaveTextContent("The provider refused the stream.");
			expect(dialog).not.toHaveTextContent("403 Forbidden");
			expect(onStart).not.toHaveBeenCalled();
			return { onStart, onRemove };
		};
		const press = (name: string) => {
			fireEvent.click(screen.getByRole("button", { name }));
			expect(screen.queryByRole("dialog")).toBeNull();
		};

		it("tries again", () => {
			const { onStart, onRemove } = open();
			// Red is for deleting.
			expect(screen.getByRole("button", { name: "Try again" })).not.toHaveClass(
				"text-red-300"
			);
			press("Try again");
			expect(onStart).toHaveBeenCalledOnce();
			expect(onRemove).not.toHaveBeenCalled();
		});

		it("removes it", () => {
			const { onStart, onRemove } = open();
			press("Remove it from Downloads");
			expect(onRemove).toHaveBeenCalledOnce();
			expect(onStart).not.toHaveBeenCalled();
		});

		it("only closes", () => {
			const { onStart, onRemove } = open();
			press("Close");
			expect(onStart).not.toHaveBeenCalled();
			expect(onRemove).not.toHaveBeenCalled();
		});
	});

	it("starts again after a download that was stopped, whatever its record says", () => {
		const onStart = vi.fn();
		render(
			<DownloadButton
				state="idle"
				error="The disk is full."
				onStart={onStart}
				onStop={vi.fn()}
				onRemove={vi.fn()}
			/>
		);
		fireEvent.click(screen.getByRole("button"));
		expect(onStart).toHaveBeenCalledOnce();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("pulses only while it's busy", async () => {
		let added = () => {};
		const button = (state: "idle" | "downloading") => (
			<DownloadButton
				state={state}
				onStart={() => new Promise<void>((resolve) => (added = resolve))}
				onStop={vi.fn()}
				onRemove={vi.fn()}
			/>
		);
		const { container, rerender } = render(button("idle"));
		const icon = () => container.querySelector("svg");
		expect(icon()).not.toHaveClass("animate-pulse");
		fireEvent.click(screen.getByRole("button"));
		expect(icon()).toHaveClass("animate-pulse", "text-muted-foreground");
		await act(async () => added());
		expect(icon()).not.toHaveClass("animate-pulse");
		rerender(button("downloading"));
		expect(icon()).toHaveClass("animate-pulse");
	});

	it("keeps the download when the user cancels, or there's nothing to remove", () => {
		const onRemove = vi.fn(() => undefined);
		renderComplete(onRemove);
		fireEvent.click(screen.getByRole("button", { name: "Downloaded" }));
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(onRemove).not.toHaveBeenCalled();

		confirmRemove();
		expect(onRemove).toHaveBeenCalledOnce();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("removes once the user confirms", async () => {
		const onRemove = vi.fn(() => Promise.resolve());
		renderComplete(onRemove);
		fireEvent.click(screen.getByRole("button", { name: "Downloaded" }));
		expect(onRemove).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole("button", { name: "Remove" }));
		await act(async () => {});
		expect(onRemove).toHaveBeenCalledOnce();
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("says why a download couldn't be removed", async () => {
		renderComplete(() => Promise.reject("Could not delete /a.mkv: denied"));
		confirmRemove();

		const dialog = await screen.findByRole("dialog", { name: "Couldn't remove the download" });
		expect(dialog.textContent).toContain("Could not delete /a.mkv: denied");
		expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "OK" }));
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("lists what a batch couldn't remove", async () => {
		renderComplete(
			() => Promise.reject("Deleted 1 of 2.\nCould not delete /b.mkv: denied"),
			"2 episodes"
		);
		confirmRemove();

		const dialog = await screen.findByRole("dialog", {
			name: "Couldn't remove every download",
		});
		expect(dialog.textContent).toContain("Deleted 1 of 2.");
		expect(dialog.textContent).toContain("Could not delete /b.mkv: denied");

		// Clicking the backdrop around a notice closes it.
		fireEvent.click(dialog.parentElement!);
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});

describe("DownloadButton for a changing item", () => {
	afterEach(cleanup);

	/** The player's button, which stays mounted as one episode follows another. */
	const PlayerButton = (props: {
		itemId: string;
		state: "downloading" | "complete" | "idle";
		onStop?: () => void;
		onRemove?: () => Promise<unknown>;
	}) => (
		<DownloadButton
			itemId={props.itemId}
			state={props.state}
			onStart={vi.fn()}
			onStop={props.onStop ?? vi.fn()}
			onRemove={props.onRemove ?? (() => Promise.resolve())}
		/>
	);

	it("closes a confirm left open for the last item", () => {
		const onStop = vi.fn();
		const { rerender } = render(
			<PlayerButton itemId="e1" state="downloading" onStop={onStop} />
		);
		fireEvent.click(screen.getByRole("button", { name: "Downloading" }));
		expect(screen.getByRole("dialog", { name: "Stop download?" })).toBeInTheDocument();

		rerender(<PlayerButton itemId="e2" state="downloading" onStop={onStop} />);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(onStop).not.toHaveBeenCalled();
	});

	it("keeps a confirm open while the item stays the same", () => {
		const { rerender } = render(<PlayerButton itemId="e1" state="downloading" />);
		fireEvent.click(screen.getByRole("button", { name: "Downloading" }));
		rerender(<PlayerButton itemId="e1" state="downloading" />);
		expect(screen.getByRole("dialog", { name: "Stop download?" })).toBeInTheDocument();
	});

	it("lets go of focus when the item changes while the button has it", () => {
		const { rerender } = render(<PlayerButton itemId="e1" state="idle" />);
		screen.getByRole("button", { name: "Download" }).focus();

		rerender(<PlayerButton itemId="e2" state="idle" />);
		expect(screen.getByRole("button", { name: "Download" })).not.toHaveFocus();
		expect(document.body).toHaveFocus();
	});

	it("lets go of focus when the item changes with a confirm open", () => {
		const { rerender } = render(<PlayerButton itemId="e1" state="downloading" />);
		const button = screen.getByRole("button", { name: "Downloading" });
		button.focus();
		fireEvent.click(button);
		expect(button).not.toHaveFocus();

		rerender(<PlayerButton itemId="e2" state="idle" />);
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByRole("button", { name: "Download" })).not.toHaveFocus();
		expect(document.body).toHaveFocus();
	});

	it("keeps focus while the item stays the same", () => {
		const { rerender } = render(<PlayerButton itemId="e1" state="idle" />);
		const button = screen.getByRole("button", { name: "Download" });
		button.focus();
		rerender(<PlayerButton itemId="e1" state="downloading" />);
		expect(button).toHaveFocus();
	});

	it("keeps a failed removal on screen after the next item starts", async () => {
		const { rerender } = render(
			<PlayerButton
				itemId="e1"
				state="complete"
				onRemove={() => Promise.reject("Could not delete /a.mkv: denied")}
			/>
		);
		screen.getByRole("button", { name: "Downloaded" }).focus();
		confirmRemove();
		await screen.findByRole("dialog", { name: "Couldn't remove the download" });

		rerender(<PlayerButton itemId="e2" state="idle" />);
		const dialog = screen.getByRole("dialog", { name: "Couldn't remove the download" });
		expect(dialog.textContent).toContain("Could not delete /a.mkv: denied");

		fireEvent.click(within(dialog).getByRole("button", { name: "OK" }));
		expect(screen.queryByRole("dialog")).toBeNull();
		expect(screen.getByRole("button", { name: "Download" })).not.toHaveFocus();
		expect(document.body).toHaveFocus();
	});

	it("hands focus back after a failed removal while the item stays the same", async () => {
		render(
			<PlayerButton
				itemId="e1"
				state="complete"
				onRemove={() => Promise.reject("Could not delete /a.mkv: denied")}
			/>
		);
		const button = screen.getByRole("button", { name: "Downloaded" });
		button.focus();
		confirmRemove();
		const dialog = await screen.findByRole("dialog", { name: "Couldn't remove the download" });

		fireEvent.click(within(dialog).getByRole("button", { name: "OK" }));
		expect(button).toHaveFocus();
	});

	it("still says a removal failed after the next item starts", async () => {
		let fail: (reason: string) => void = () => {};
		const onRemove = () =>
			new Promise((_resolve, reject) => {
				fail = reject;
			});
		const { rerender } = render(
			<PlayerButton itemId="e1" state="complete" onRemove={onRemove} />
		);
		confirmRemove();
		rerender(<PlayerButton itemId="e2" state="idle" onRemove={onRemove} />);

		await act(async () => fail("Could not delete /a.mkv: denied"));
		const dialog = screen.getByRole("dialog", { name: "Couldn't remove the download" });
		expect(dialog.textContent).toContain("Could not delete /a.mkv: denied");
	});
});
