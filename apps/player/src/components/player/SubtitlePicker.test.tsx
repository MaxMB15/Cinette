// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useRef, useState, type ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useSubtitleNudge } from "@/hooks/useSubtitleNudge";
import { DEFAULT_SUBTITLE_POSITION } from "@/lib/subtitle-position";
import { deferred } from "@/test/deferred";
import { installPointerEvent } from "@/test/pointer-event";
import type { SubtitleEntry, SubtitleSearchResult } from "@/lib/types";
import type { SubtitlePick } from "@/hooks/useSubtitleSearch";
import { SubtitlePicker } from "./SubtitlePicker";

/** A search that never answers, so the delay tests see only the loading list. */
const pendingSearch = () => new Promise<SubtitleSearchResult | null>(() => {});

const tauri = vi.hoisted(() => ({
	searchSubtitles:
		vi.fn<
			(
				imdbId: string,
				season?: number,
				episode?: number
			) => Promise<SubtitleSearchResult | null>
		>(),
	downloadSubtitle: vi.fn<(fileId: number) => Promise<string>>(),
	readSubtitleFile: vi.fn<(path: string) => Promise<string>>(),
	mpvSubAdd: vi.fn<(path: string, overlay: boolean, url: string) => Promise<void>>(),
	mpvSubRemove: vi.fn<(id: number, url?: string) => Promise<void>>(),
}));

vi.mock("@/lib/tauri", () => tauri);

tauri.searchSubtitles.mockImplementation(pendingSearch);

/** The stream the player plays. */
const STREAM = "http://example.test/sintel.mkv";

/**
 * Hands out picks the way the player does. A test sets `stream` to null for
 * a closed page, another item or an item the player is starting, and starts a
 * pick of its own with `startPick`. `keep` says whether the player keeps a
 * pick for its closed page, and records what it was asked to keep.
 */
const makePlayer = () => {
	const player = {
		picks: 0,
		stream: STREAM as string | null,
		keep: vi.fn<SubtitlePick["keep"]>(() => false),
		startPick: (): SubtitlePick => {
			const pick = ++player.picks;
			const latest = () => pick === player.picks;
			return { latest, stream: () => (latest() ? player.stream : null), keep: player.keep };
		},
	};
	return player;
};

// Holds the delay the way VideoPlayer does, so each change comes back as a prop.
const Harness = () => {
	const [delay, setDelay] = useState(0);
	return (
		<SubtitlePicker
			imdbId="tt0000001"
			onClose={() => {}}
			startPick={makePlayer().startPick}
			subtitleDelay={delay}
			onDelayChange={setDelay}
		/>
	);
};

/** A confirm, which opens outside the picker. */
const Confirm = () => {
	const ref = useRef<HTMLDivElement>(null);
	useFocusTrap(ref);
	return (
		<div ref={ref} role="dialog">
			<button>OK</button>
		</div>
	);
};

/** The picker with the player's subtitle nudge, which runs while the settings are open. */
const WithNudge = () => {
	const [delay, setDelay] = useState(0);
	const [editing, setEditing] = useState(false);
	const [position, setPosition] = useState(DEFAULT_SUBTITLE_POSITION);
	useSubtitleNudge(editing, setPosition);
	return (
		<>
			<SubtitlePicker
				imdbId="tt0000001"
				onClose={() => {}}
				startPick={makePlayer().startPick}
				subtitleDelay={delay}
				onDelayChange={setDelay}
				onSettingsModeChange={setEditing}
			/>
			<p data-testid="position">{`${position.x},${position.y}`}</p>
		</>
	);
};

const WithConfirm = ({ confirm }: { confirm: boolean }) => (
	<>
		<Harness />
		{confirm && <Confirm />}
	</>
);

const openSettings = () => {
	fireEvent.click(screen.getByRole("button", { name: "Subtitle settings" }));
};

describe("SubtitlePicker delay buttons", () => {
	installPointerEvent();

	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		cleanup();
		vi.useRealTimers();
	});

	it("keeps stepping while the button is held", () => {
		render(<Harness />);
		openSettings();
		const plus = screen.getByRole("button", { name: "Increase subtitle delay" });

		fireEvent.pointerDown(plus);
		expect(screen.getByText("+0.1s")).toBeInTheDocument();

		act(() => {
			vi.advanceTimersByTime(400);
		});
		expect(screen.getByText("+0.3s")).toBeInTheDocument();

		fireEvent.pointerUp(plus);
		act(() => {
			vi.advanceTimersByTime(1000);
		});
		expect(screen.getByText("+0.3s")).toBeInTheDocument();
	});

	it("steps backwards while minus is held", () => {
		render(<Harness />);
		openSettings();
		const minus = screen.getByRole("button", { name: "Decrease subtitle delay" });

		fireEvent.pointerDown(minus);
		act(() => {
			vi.advanceTimersByTime(200);
		});
		fireEvent.pointerLeave(minus);
		expect(screen.getByText("-0.2s")).toBeInTheDocument();
	});

	it("steps once for a keyboard click", () => {
		render(<Harness />);
		openSettings();
		const plus = screen.getByRole("button", { name: "Increase subtitle delay" });

		// Enter and Space fire a click with no press count and no mousedown.
		fireEvent.click(plus, { detail: 0 });
		expect(screen.getByText("+0.1s")).toBeInTheDocument();

		// A mouse press before it doesn't change that.
		fireEvent.pointerDown(plus);
		fireEvent.pointerUp(plus);
		fireEvent.click(plus, { detail: 1 });
		fireEvent.click(plus, { detail: 0 });
		expect(screen.getByText("+0.3s")).toBeInTheDocument();
	});

	it("does not step twice for a click", () => {
		render(<Harness />);
		openSettings();
		const minus = screen.getByRole("button", { name: "Decrease subtitle delay" });

		fireEvent.pointerDown(minus);
		fireEvent.pointerUp(minus);
		fireEvent.click(minus, { detail: 1 });
		expect(screen.getByText("-0.1s")).toBeInTheDocument();
	});

	it("ignores a right click", () => {
		render(<Harness />);
		openSettings();
		const plus = screen.getByRole("button", { name: "Increase subtitle delay" });

		fireEvent.pointerDown(plus, { button: 2 });
		act(() => {
			vi.advanceTimersByTime(1000);
		});
		expect(screen.getByText("0.0s")).toBeInTheDocument();
	});

	it("keeps one hold running when a second press arrives without a release", () => {
		render(<Harness />);
		openSettings();
		const plus = screen.getByRole("button", { name: "Increase subtitle delay" });

		fireEvent.pointerDown(plus);
		fireEvent.pointerDown(plus);
		expect(screen.getByText("+0.2s")).toBeInTheDocument();

		fireEvent.pointerUp(plus);
		act(() => {
			vi.advanceTimersByTime(1000);
		});
		expect(screen.getByText("+0.2s")).toBeInTheDocument();
	});

	it("stops the hold when the window loses focus", () => {
		render(<Harness />);
		openSettings();
		const plus = screen.getByRole("button", { name: "Increase subtitle delay" });

		fireEvent.pointerDown(plus);
		fireEvent.blur(window);
		act(() => {
			vi.advanceTimersByTime(1000);
		});
		expect(screen.getByText("+0.1s")).toBeInTheDocument();
	});

	it("steps once for a tap, when the finger lifts", () => {
		render(<Harness />);
		openSettings();
		const minus = screen.getByRole("button", { name: "Decrease subtitle delay" });

		fireEvent.pointerDown(minus, { pointerType: "touch" });
		expect(screen.getByText("0.0s")).toBeInTheDocument();
		fireEvent.pointerUp(minus, { pointerType: "touch" });
		fireEvent.click(minus, { detail: 1 });
		expect(screen.getByText("-0.1s")).toBeInTheDocument();
	});

	it("keeps stepping while a finger holds the button", () => {
		render(<Harness />);
		openSettings();
		const plus = screen.getByRole("button", { name: "Increase subtitle delay" });

		fireEvent.pointerDown(plus, { pointerType: "touch" });
		act(() => {
			vi.advanceTimersByTime(400);
		});
		expect(screen.getByText("+0.2s")).toBeInTheDocument();

		// The click after a hold doesn't add a step.
		fireEvent.pointerUp(plus, { pointerType: "touch" });
		fireEvent.click(plus, { detail: 1 });
		expect(screen.getByText("+0.2s")).toBeInTheDocument();
	});

	it("stops the hold on a release anywhere in the window", () => {
		render(<Harness />);
		openSettings();
		const plus = screen.getByRole("button", { name: "Increase subtitle delay" });

		fireEvent.pointerDown(plus);
		fireEvent.pointerUp(window);
		act(() => {
			vi.advanceTimersByTime(1000);
		});
		expect(screen.getByText("+0.1s")).toBeInTheDocument();
	});

	it("doesn't step when the browser takes the touch over to scroll", () => {
		render(<Harness />);
		openSettings();
		const plus = screen.getByRole("button", { name: "Increase subtitle delay" });

		fireEvent.pointerDown(plus, { pointerType: "touch" });
		fireEvent.pointerCancel(window);
		act(() => {
			vi.advanceTimersByTime(1000);
		});
		expect(screen.getByText("0.0s")).toBeInTheDocument();
	});

	it("stops listening for the end of a hold once it closes", () => {
		const added = vi.spyOn(window, "addEventListener");
		const removed = vi.spyOn(window, "removeEventListener");
		const { unmount } = render(<Harness />);
		const listener = added.mock.calls.find(([type]) => type === "pointerup")?.[1];
		expect(listener).toBeTypeOf("function");
		unmount();
		for (const type of ["pointerup", "pointercancel", "blur"]) {
			expect(removed).toHaveBeenCalledWith(type, listener);
		}
		added.mockRestore();
		removed.mockRestore();
	});
});

describe("SubtitlePicker button names", () => {
	afterEach(() => {
		cleanup();
	});

	it("names the icon and symbol buttons", () => {
		render(<Harness />);
		expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
		openSettings();
		for (const name of [
			"Smaller subtitles",
			"Larger subtitles",
			"Decrease subtitle delay",
			"Increase subtitle delay",
		]) {
			expect(screen.getByRole("button", { name })).toBeInTheDocument();
		}
	});
});

const english: SubtitleEntry = {
	fileId: 11,
	languageCode: "en",
	format: "srt",
	releaseName: "Sintel.2010.720p",
};
const unnamed: SubtitleEntry = { fileId: 12, languageCode: "en", format: "vtt" };
const dutch: SubtitleEntry = {
	fileId: 21,
	languageCode: "nl",
	format: "srt",
	releaseName: "Sintel.NL",
};
const found: SubtitleSearchResult = { entries: [english, unnamed, dutch], languages: ["en", "nl"] };

const SRT =
	"1\n00:00:01,000 --> 00:00:02,500\nHello there\n\n2\n00:00:03,000 --> 00:00:04,000\nGoodbye\n";
const CUES = [
	{ start: 1, end: 2.5, text: "Hello there" },
	{ start: 3, end: 4, text: "Goodbye" },
];

type PickerProps = ComponentProps<typeof SubtitlePicker>;

const renderPicker = (props: Partial<PickerProps> = {}) => {
	const player = makePlayer();
	const all: PickerProps = {
		imdbId: "tt1727587",
		onClose: vi.fn(),
		onSubtitleSelected: vi.fn(),
		startPick: player.startPick,
		...props,
	};
	return { ...render(<SubtitlePicker {...all} />), ...all, player };
};

/** The list button for a subtitle, found by the name it shows. */
const entryButton = (name: string) => screen.getByText(name).closest("button") as HTMLButtonElement;

const hasCheck = (el: Element) => el.querySelector(".lucide-check") !== null;

describe("SubtitlePicker search and selection", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		tauri.searchSubtitles.mockResolvedValue(found);
		tauri.downloadSubtitle.mockImplementation(async (id) => `/subs/${id}.srt`);
		tauri.readSubtitleFile.mockResolvedValue(SRT);
		tauri.mpvSubAdd.mockResolvedValue();
		tauri.mpvSubRemove.mockResolvedValue();
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
		tauri.searchSubtitles.mockImplementation(pendingSearch);
	});

	it("searches for the episode's subtitles and lists them by language", async () => {
		renderPicker({ season: 1, episode: 2 });
		expect(screen.getByText("Searching…")).toBeInTheDocument();
		expect(screen.queryByText("No subtitles found")).toBeNull();
		expect(tauri.searchSubtitles).toHaveBeenCalledExactlyOnceWith("tt1727587", 1, 2);

		expect(await screen.findByText("en (2)")).toBeInTheDocument();
		expect(screen.getByText("nl (1)")).toBeInTheDocument();
		expect(screen.queryByText("Searching…")).toBeNull();
		expect(screen.queryByText("No subtitles found")).toBeNull();
		// The video has no tracks of its own here.
		expect(screen.queryByText("In the video")).toBeNull();
		expect(entryButton("Sintel.2010.720p")).toHaveTextContent(".srt");
		// A subtitle without a release name goes by its file id.
		expect(entryButton("Subtitle 12")).toHaveTextContent(".vtt");
		expect(entryButton("Sintel.NL")).toBeInTheDocument();
		expect(hasCheck(entryButton("None"))).toBe(true);
	});

	it("says nothing was found when the search comes back empty", async () => {
		tauri.searchSubtitles.mockResolvedValue({ entries: [], languages: [] });
		renderPicker();
		expect(await screen.findByText("No subtitles found")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /None/ })).toBeNull();
	});

	it("says nothing was found when the search has no answer", async () => {
		tauri.searchSubtitles.mockResolvedValue(null);
		renderPicker();
		expect(await screen.findByText("No subtitles found")).toBeInTheDocument();
	});

	it("shows why the search failed", async () => {
		tauri.searchSubtitles.mockRejectedValue("OpenSubtitles quota reached");
		renderPicker();
		expect(await screen.findByText("OpenSubtitles quota reached")).toBeInTheDocument();
		expect(screen.queryByText("Searching…")).toBeNull();
	});

	it("loads a picked subtitle into the player and hands its cues to the caller", async () => {
		const { onSubtitleSelected, onClose } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Subtitle 12"));
		await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
		expect(tauri.downloadSubtitle).toHaveBeenCalledExactlyOnceWith(12);
		expect(tauri.readSubtitleFile).toHaveBeenCalledExactlyOnceWith("/subs/12.srt");
		// The overlay draws the subtitles, so mpv doesn't. The new track takes
		// the place of the old one once the file is read, so the old one stays
		// until then.
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith("/subs/12.srt", true, STREAM);
		expect(tauri.readSubtitleFile.mock.invocationCallOrder[0]).toBeLessThan(
			tauri.mpvSubAdd.mock.invocationCallOrder[0]
		);
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
		// Second in its language, which the player uses to pick one for the next episode.
		expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(12, CUES, unnamed, 1);
	});

	it("lets the player draw a subtitle the overlay can't read", async () => {
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: Sintel\n");
		const { onSubtitleSelected } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.NL"));
		await waitFor(() =>
			expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(21, [], dutch, 0)
		);
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith("/subs/21.srt", false, STREAM);
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
	});

	it("lets the player draw a subtitle file that isn't UTF-8", async () => {
		tauri.readSubtitleFile.mockRejectedValue(new Error("stream did not contain valid UTF-8"));
		const { onSubtitleSelected, onClose } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.NL"));
		await waitFor(() =>
			expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(21, [], dutch, 0)
		);
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith("/subs/21.srt", false, STREAM);
		expect(onClose).toHaveBeenCalledOnce();
		expect(screen.queryByText("Failed to load subtitle. Try another.")).not.toBeInTheDocument();
	});

	it("asks for another subtitle when neither it nor the player can read the file", async () => {
		const failure = new Error("Can not open external file");
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: Sintel\n");
		tauri.mpvSubAdd.mockRejectedValue(failure);
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const { onSubtitleSelected, onClose } = renderPicker();
			await screen.findByText("en (2)");

			fireEvent.click(entryButton("Sintel.NL"));
			expect(
				await screen.findByText("Failed to load subtitle. Try another.")
			).toBeInTheDocument();
			expect(consoleError).toHaveBeenCalledWith(
				"[SubtitlePicker] subtitle load error:",
				failure
			);
			expect(onSubtitleSelected).not.toHaveBeenCalled();
			expect(onClose).not.toHaveBeenCalled();
		} finally {
			consoleError.mockRestore();
		}
	});

	it("shows subtitles it can read even when the player can't add them", async () => {
		let added!: Promise<void>;
		tauri.mpvSubAdd.mockImplementation(() => {
			added = Promise.reject(new Error("no mpv instance"));
			vi.spyOn(added, "catch");
			return added;
		});
		const { onSubtitleSelected } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.NL"));
		await waitFor(() =>
			expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(21, CUES, dutch, 0)
		);
		expect(screen.queryByText("Failed to load subtitle. Try another.")).not.toBeInTheDocument();
		// The failed add is handled, so it isn't left as an unhandled rejection.
		expect(added.catch).toHaveBeenCalledOnce();
	});

	it("shows a spinner on the subtitle loading and holds the others until it's done", async () => {
		let finish!: (path: string) => void;
		tauri.downloadSubtitle.mockReturnValue(
			new Promise((resolve) => {
				finish = resolve;
			})
		);
		const { onSubtitleSelected } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.2010.720p"));
		await act(async () => {});
		expect(entryButton("Sintel.2010.720p").querySelector(".animate-spin")).not.toBeNull();
		expect(entryButton("Sintel.NL")).toBeDisabled();
		fireEvent.click(entryButton("Sintel.NL"));
		expect(tauri.downloadSubtitle).toHaveBeenCalledTimes(1);

		await act(async () => finish("/subs/11.srt"));
		expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(11, CUES, english, 0);
		expect(entryButton("Sintel.NL")).toBeEnabled();
	});

	it("drops a subtitle that finishes loading after the player moves on", async () => {
		let finish!: (path: string) => void;
		tauri.downloadSubtitle.mockReturnValue(
			new Promise((resolve) => {
				finish = resolve;
			})
		);
		const { onSubtitleSelected, onClose, player } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.2010.720p"));
		await act(async () => {});
		player.stream = null;
		await act(async () => finish("/subs/11.srt"));
		expect(entryButton("Sintel.NL")).toBeEnabled();
		// The track mpv has now belongs to the item the player moved on to.
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
		expect(tauri.mpvSubAdd).not.toHaveBeenCalled();
		expect(onSubtitleSelected).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
	});

	it("asks for the subtitle again when it finishes while the item starts", async () => {
		const download = deferred<string>();
		tauri.downloadSubtitle.mockReturnValue(download.promise);
		const { onSubtitleSelected, onClose, player } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.2010.720p"));
		await act(async () => {});
		player.stream = null;
		await act(async () => download.resolve("/subs/11.srt"));
		expect(
			screen.getByText("The video was still starting. Pick the subtitle again.")
		).toBeInTheDocument();
		expect(entryButton("Sintel.NL")).toBeEnabled();
		expect(tauri.mpvSubAdd).not.toHaveBeenCalled();
		expect(onSubtitleSelected).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
	});

	it("takes the message about an earlier pick away once None is picked", async () => {
		const download = deferred<string>();
		tauri.downloadSubtitle.mockReturnValue(download.promise);
		const { player } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.2010.720p"));
		await act(async () => {});
		player.stream = null;
		await act(async () => download.resolve("/subs/11.srt"));
		expect(screen.getByText(/still starting/)).toBeInTheDocument();

		fireEvent.click(entryButton("None"));
		expect(screen.queryByText(/still starting/)).toBeNull();
	});

	it("drops a subtitle that mpv adds after the player moves on", async () => {
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: Sintel\n");
		let added!: () => void;
		tauri.mpvSubAdd.mockReturnValue(
			new Promise((resolve) => {
				added = resolve;
			})
		);
		const { onSubtitleSelected, onClose, player } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.NL"));
		await waitFor(() =>
			expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith("/subs/21.srt", false, STREAM)
		);
		player.stream = null;
		await act(async () => added());
		expect(entryButton("Sintel.NL")).toBeEnabled();
		expect(hasCheck(entryButton("Sintel.NL"))).toBe(false);
		expect(player.keep).toHaveBeenCalledExactlyOnceWith(STREAM, dutch, 0);
		// mpv would draw the track over the subtitles the player keeps.
		expect(tauri.mpvSubRemove).toHaveBeenCalledExactlyOnceWith(-1, STREAM);
		expect(onSubtitleSelected).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
	});

	it("leaves a track mpv adds after the page closed to the player that keeps it", async () => {
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: Sintel\n");
		const add = deferred();
		tauri.mpvSubAdd.mockReturnValue(add.promise);
		const { onSubtitleSelected, player } = renderPicker();
		player.keep.mockReturnValue(true);
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Subtitle 12"));
		await waitFor(() => expect(tauri.mpvSubAdd).toHaveBeenCalledOnce());
		player.stream = null;
		await act(async () => add.resolve());
		// Second in its language, which the player uses for the next episode.
		expect(player.keep).toHaveBeenCalledExactlyOnceWith(STREAM, unnamed, 1);
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
		expect(onSubtitleSelected).not.toHaveBeenCalled();
	});

	it("leaves the track in use when mpv can't add a file after the player moves on", async () => {
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: Sintel\n");
		let fail!: (e: Error) => void;
		tauri.mpvSubAdd.mockReturnValue(
			new Promise((_, reject) => {
				fail = reject;
			})
		);
		const { onSubtitleSelected, player } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.NL"));
		await waitFor(() => expect(tauri.mpvSubAdd).toHaveBeenCalledOnce());
		player.stream = null;
		await act(async () => fail(new Error("unsupported")));
		expect(entryButton("Sintel.NL")).toBeEnabled();
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
		expect(onSubtitleSelected).not.toHaveBeenCalled();
	});

	it("drops a subtitle still downloading when None is picked", async () => {
		const download = deferred<string>();
		tauri.downloadSubtitle.mockReturnValue(download.promise);
		const { onSubtitleSelected, onClose } = renderPicker({
			currentSelectedId: 12,
			currentSelectedEntry: unnamed,
		});
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.2010.720p"));
		await act(async () => {});
		fireEvent.click(entryButton("None"));
		await waitFor(() =>
			expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(null, [], null, undefined)
		);
		expect(tauri.mpvSubRemove).toHaveBeenCalledExactlyOnceWith(-1);
		expect(entryButton("Sintel.NL")).toBeEnabled();
		expect(entryButton("Sintel.2010.720p").querySelector(".animate-spin")).toBeNull();

		await act(async () => download.resolve("/subs/11.srt"));
		expect(tauri.mpvSubAdd).not.toHaveBeenCalled();
		expect(onSubtitleSelected).toHaveBeenCalledOnce();
		expect(onClose).not.toHaveBeenCalled();
		expect(hasCheck(entryButton("None"))).toBe(true);
	});

	it("leaves a track mpv adds after None to None", async () => {
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: Sintel\n");
		const added = deferred();
		tauri.mpvSubAdd.mockReturnValue(added.promise);
		const { onSubtitleSelected, onClose } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.NL"));
		await waitFor(() => expect(tauri.mpvSubAdd).toHaveBeenCalledOnce());
		fireEvent.click(entryButton("None"));
		await waitFor(() => expect(onSubtitleSelected).toHaveBeenCalledOnce());
		await act(async () => added.resolve());
		// None's own remove comes after the add, so the add needs none of its own.
		expect(tauri.mpvSubRemove).toHaveBeenCalledExactlyOnceWith(-1);
		expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(null, [], null, undefined);
		expect(onClose).not.toHaveBeenCalled();
		expect(hasCheck(entryButton("Sintel.NL"))).toBe(false);
	});

	it("shows no error for a download that fails after None", async () => {
		const download = deferred<string>();
		tauri.downloadSubtitle.mockReturnValue(download.promise);
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			renderPicker();
			await screen.findByText("en (2)");

			fireEvent.click(entryButton("Sintel.2010.720p"));
			await act(async () => {});
			fireEvent.click(entryButton("None"));
			await act(async () => download.reject(new Error("download failed")));
			expect(screen.queryByText("Failed to load subtitle. Try another.")).toBeNull();
		} finally {
			consoleError.mockRestore();
		}
	});

	it("keeps the spinner of a newer subtitle when an older download ends", async () => {
		const first = deferred<string>();
		const second = deferred<string>();
		tauri.downloadSubtitle
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise);
		const { onSubtitleSelected } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.2010.720p"));
		await act(async () => {});
		fireEvent.click(entryButton("None"));
		await act(async () => {});
		fireEvent.click(entryButton("Sintel.NL"));
		await act(async () => first.resolve("/subs/11.srt"));
		expect(entryButton("Sintel.NL").querySelector(".animate-spin")).not.toBeNull();
		expect(entryButton("Sintel.2010.720p")).toBeDisabled();

		await act(async () => second.resolve("/subs/21.srt"));
		expect(tauri.mpvSubAdd).toHaveBeenCalledExactlyOnceWith("/subs/21.srt", true, STREAM);
		expect(onSubtitleSelected).toHaveBeenLastCalledWith(21, CUES, dutch, 0);
	});

	it("drops a subtitle that finishes loading after another pick", async () => {
		const download = deferred<string>();
		tauri.downloadSubtitle.mockReturnValue(download.promise);
		const { onSubtitleSelected, player } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.2010.720p"));
		await act(async () => {});
		player.startPick();
		await act(async () => download.resolve("/subs/11.srt"));
		expect(tauri.mpvSubAdd).not.toHaveBeenCalled();
		expect(onSubtitleSelected).not.toHaveBeenCalled();
		expect(screen.queryByText(/still starting/)).toBeNull();
	});

	it("turns subtitles off in mpv while no stream plays for the page", async () => {
		const { onSubtitleSelected, player } = renderPicker({
			currentSelectedId: 12,
			currentSelectedEntry: unnamed,
		});
		await screen.findByText("en (2)");
		// The player is starting the item again, so the page has no stream.
		player.stream = null;

		fireEvent.click(entryButton("None"));
		expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(null, [], null, undefined);
		expect(tauri.mpvSubRemove).toHaveBeenCalledExactlyOnceWith(-1);
	});

	it("shows None before mpv has removed the track", async () => {
		const removed = deferred();
		tauri.mpvSubRemove.mockReturnValue(removed.promise);
		tauri.downloadSubtitle.mockRejectedValue(new Error("download failed"));
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const { onSubtitleSelected } = renderPicker({
				currentSelectedId: 12,
				currentSelectedEntry: unnamed,
			});
			await screen.findByText("en (2)");

			fireEvent.click(entryButton("None"));
			expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(null, [], null, undefined);
			expect(hasCheck(entryButton("None"))).toBe(true);

			// A pick that fails while the remove runs leaves None in place.
			fireEvent.click(entryButton("Sintel.NL"));
			expect(
				await screen.findByText("Failed to load subtitle. Try another.")
			).toBeInTheDocument();
			await act(async () => removed.resolve());
			expect(onSubtitleSelected).toHaveBeenCalledOnce();
			expect(hasCheck(entryButton("None"))).toBe(true);
			expect(screen.queryByText("Active")).toBeNull();
		} finally {
			consoleError.mockRestore();
		}
	});

	it("asks for another subtitle when one can't be loaded", async () => {
		const failure = new Error("download failed");
		tauri.downloadSubtitle.mockRejectedValue(failure);
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const { onSubtitleSelected, onClose } = renderPicker();
			await screen.findByText("en (2)");

			fireEvent.click(entryButton("Sintel.2010.720p"));
			expect(
				await screen.findByText("Failed to load subtitle. Try another.")
			).toBeInTheDocument();
			expect(consoleError).toHaveBeenCalledWith(
				"[SubtitlePicker] subtitle load error:",
				failure
			);
			expect(onSubtitleSelected).not.toHaveBeenCalled();
			expect(onClose).not.toHaveBeenCalled();
			// The subtitle in use stays.
			expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
			expect(entryButton("Sintel.NL")).toBeEnabled();
			expect(hasCheck(entryButton("Sintel.2010.720p"))).toBe(false);
		} finally {
			consoleError.mockRestore();
		}
	});

	it("pins the subtitle in use at the top and turns subtitles off with None", async () => {
		const { onSubtitleSelected, onClose } = renderPicker({
			currentSelectedId: 12,
			currentSelectedEntry: unnamed,
		});
		await screen.findByText("en (2)");
		expect(screen.getByText("Active")).toBeInTheDocument();
		expect(screen.getAllByText("Subtitle 12")).toHaveLength(2);
		expect(hasCheck(entryButton("None"))).toBe(false);
		expect(hasCheck(screen.getAllByText("Subtitle 12")[1].closest("button")!)).toBe(true);

		fireEvent.click(entryButton("None"));
		await waitFor(() =>
			expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(null, [], null, undefined)
		);
		expect(tauri.mpvSubRemove).toHaveBeenCalledExactlyOnceWith(-1);
		expect(screen.queryByText("Active")).toBeNull();
		expect(hasCheck(entryButton("None"))).toBe(true);
		expect(onClose).not.toHaveBeenCalled();
	});

	it("closes on a click outside it but not on one inside it", async () => {
		const { onClose } = renderPicker();
		await screen.findByText("en (2)");

		fireEvent.mouseDown(screen.getByText("Subtitles"));
		expect(onClose).not.toHaveBeenCalled();

		fireEvent.mouseDown(document.body);
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("closes from its close button", async () => {
		const { onClose } = renderPicker();
		await screen.findByText("en (2)");
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(onClose).toHaveBeenCalledTimes(1);
	});
});

describe("SubtitlePicker for another device", () => {
	const tracks = {
		tracks: [
			{ id: "s1", label: "English", language: "eng" },
			{ id: "s2", label: "Commentary" },
		],
		selected: null,
		onSelect: vi.fn(),
	};

	beforeEach(() => {
		vi.clearAllMocks();
		tauri.searchSubtitles.mockResolvedValue(found);
		tauri.downloadSubtitle.mockImplementation(async (id) => `/subs/${id}.srt`);
		tauri.readSubtitleFile.mockResolvedValue(SRT);
		tauri.mpvSubAdd.mockResolvedValue();
		tauri.mpvSubRemove.mockResolvedValue();
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
		tauri.searchSubtitles.mockImplementation(pendingSearch);
	});

	it("hands a picked subtitle's cues on without adding it to mpv", async () => {
		const { onSubtitleSelected, onClose, player } = renderPicker({ elsewhere: true });
		await screen.findByText("en (2)");
		// Nothing plays here.
		player.stream = null;

		fireEvent.click(entryButton("Subtitle 12"));
		await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
		expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(12, CUES, unnamed, 1);
		expect(tauri.mpvSubAdd).not.toHaveBeenCalled();
		expect(screen.queryByText(/still starting/)).toBeNull();
	});

	it("asks for another subtitle when it can't read the cues to hand on", async () => {
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: Sintel\n");
		const { onSubtitleSelected, onClose } = renderPicker({ elsewhere: true });
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.NL"));
		expect(
			await screen.findByText("Failed to load subtitle. Try another.")
		).toBeInTheDocument();
		expect(onSubtitleSelected).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
		expect(tauri.mpvSubAdd).not.toHaveBeenCalled();
		// The list is free for another pick.
		expect(entryButton("Sintel.2010.720p")).toBeEnabled();
	});

	it("drops a subtitle that finishes loading after another pick", async () => {
		const download = deferred<string>();
		tauri.downloadSubtitle.mockReturnValue(download.promise);
		tauri.readSubtitleFile.mockResolvedValue("[Script Info]\nTitle: Sintel\n");
		const { onSubtitleSelected, onClose, player } = renderPicker({ elsewhere: true });
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.2010.720p"));
		await act(async () => {});
		player.startPick();
		await act(async () => download.resolve("/subs/11.srt"));
		expect(onSubtitleSelected).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
		expect(screen.queryByText("Failed to load subtitle. Try another.")).toBeNull();
	});

	it("turns subtitles off without asking mpv", async () => {
		const { onSubtitleSelected } = renderPicker({
			elsewhere: true,
			currentSelectedId: 12,
			currentSelectedEntry: unnamed,
		});
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("None"));
		expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(null, [], null, undefined);
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
	});

	it("has only the delay in its settings", () => {
		renderPicker({ elsewhere: true });
		openSettings();
		expect(screen.getByRole("button", { name: "Increase subtitle delay" })).toBeInTheDocument();
		expect(screen.queryByText("Font")).toBeNull();
		expect(screen.queryByRole("button", { name: "Larger subtitles" })).toBeNull();
		expect(screen.queryByText("Position")).toBeNull();
	});

	it("lists the video's own tracks above the downloaded ones, and picks one there", async () => {
		const onSelect = vi.fn();
		const { onSubtitleSelected, onClose } = renderPicker({
			elsewhere: true,
			embedded: { ...tracks, selected: "s2", onSelect },
		});
		await screen.findByText("en (2)");
		const english = entryButton("English");
		expect(within(english).getByText("eng")).toBeInTheDocument();
		// No empty place for the language of a track that names none.
		expect(entryButton("Commentary").querySelectorAll("span:empty")).toHaveLength(0);
		expect(
			english.compareDocumentPosition(entryButton("Sintel.2010.720p")) &
				Node.DOCUMENT_POSITION_FOLLOWING
		).toBeTruthy();
		expect(hasCheck(entryButton("Commentary"))).toBe(true);
		expect(hasCheck(english)).toBe(false);
		expect(hasCheck(entryButton("None"))).toBe(false);

		fireEvent.click(english);
		expect(onSelect).toHaveBeenCalledExactlyOnceWith("s1");
		// The file picked before goes.
		expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(null, [], null, undefined);
		expect(tauri.mpvSubRemove).not.toHaveBeenCalled();
		expect(onClose).toHaveBeenCalledOnce();
	});

	it("drops a subtitle still downloading when a track is picked", async () => {
		const download = deferred<string>();
		tauri.downloadSubtitle.mockReturnValue(download.promise);
		const onSelect = vi.fn();
		const { onSubtitleSelected } = renderPicker({
			elsewhere: true,
			embedded: { ...tracks, onSelect },
		});
		await screen.findByText("en (2)");

		fireEvent.click(entryButton("Sintel.2010.720p"));
		fireEvent.click(entryButton("Commentary"));
		await act(async () => download.resolve("/subs/11.srt"));
		expect(onSelect).toHaveBeenCalledExactlyOnceWith("s2");
		expect(onSubtitleSelected).toHaveBeenCalledExactlyOnceWith(null, [], null, undefined);
	});

	it("turns the video's track off with None, and leaves it alone when none shows", async () => {
		const onSelect = vi.fn();
		const { onClose } = renderPicker({
			elsewhere: true,
			embedded: { ...tracks, selected: "s1", onSelect },
		});
		await screen.findByText("en (2)");
		fireEvent.click(entryButton("None"));
		expect(onSelect).toHaveBeenCalledExactlyOnceWith(null);
		expect(onClose).not.toHaveBeenCalled();
		cleanup();

		renderPicker({ elsewhere: true, embedded: { ...tracks, onSelect } });
		await screen.findByText("en (2)");
		expect(hasCheck(entryButton("None"))).toBe(true);
		fireEvent.click(entryButton("None"));
		expect(onSelect).toHaveBeenCalledOnce();
	});

	it("shows the tracks while the search runs", () => {
		tauri.searchSubtitles.mockImplementation(pendingSearch);
		renderPicker({ elsewhere: true, embedded: tracks });
		expect(screen.getByText("Searching…")).toBeInTheDocument();
		expect(entryButton("English")).toBeInTheDocument();
		expect(screen.queryByText("No subtitles found")).toBeNull();
	});

	it("lists only the tracks with nothing to search for", () => {
		renderPicker({ imdbId: null, elsewhere: true, embedded: tracks });
		expect(screen.getByText("In the video")).toBeInTheDocument();
		expect(hasCheck(entryButton("None"))).toBe(true);
		expect(screen.queryByText("Searching…")).toBeNull();
		expect(screen.queryByText("No subtitles found")).toBeNull();
		expect(tauri.searchSubtitles).not.toHaveBeenCalled();
		// The settings are for a downloaded file.
		expect(screen.queryByRole("button", { name: "Subtitle settings" })).toBeNull();
	});

	it("says nothing was found with no tracks and nothing to search for", () => {
		renderPicker({ imdbId: null, elsewhere: true, embedded: { ...tracks, tracks: [] } });
		expect(screen.getByText("No subtitles found")).toBeInTheDocument();
		expect(screen.queryByText("In the video")).toBeNull();
		expect(screen.queryByRole("button", { name: /None/ })).toBeNull();
	});
});

describe("SubtitlePicker settings", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("tells the player when the settings open and close", () => {
		const onSettingsModeChange = vi.fn();
		renderPicker({ onSettingsModeChange });
		expect(onSettingsModeChange).toHaveBeenLastCalledWith(false);
		expect(screen.queryByText("Subtitle Settings")).toBeNull();

		openSettings();
		expect(screen.getByText("Subtitle Settings")).toBeInTheDocument();
		expect(onSettingsModeChange).toHaveBeenLastCalledWith(true);
		// The subtitles show here, so the settings say how to move them.
		expect(screen.getByText("Position")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
		expect(screen.queryByText("Subtitle Settings")).toBeNull();
		expect(onSettingsModeChange).toHaveBeenLastCalledWith(false);

		openSettings();
		openSettings();
		expect(screen.queryByText("Subtitle Settings")).toBeNull();
	});

	it("offers four fonts and passes the one picked", () => {
		const onFontFamilyChange = vi.fn();
		renderPicker({ subtitleFontFamily: "Arial, Helvetica, sans-serif", onFontFamilyChange });
		openSettings();
		const select = screen.getByRole("combobox") as HTMLSelectElement;
		expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
			"Default",
			"Sans-serif",
			"Serif",
			"Monospace",
		]);
		expect(select.selectedOptions[0].textContent).toBe("Sans-serif");

		fireEvent.change(select, { target: { value: "'Courier New', Courier, monospace" } });
		expect(onFontFamilyChange).toHaveBeenCalledExactlyOnceWith(
			"'Courier New', Courier, monospace"
		);
	});

	it("changes the size two pixels at a time between 12 and 40", () => {
		const onFontSizeChange = vi.fn();
		const { rerender, imdbId, onClose, startPick } = renderPicker({
			subtitleFontSize: 18,
			onFontSizeChange,
		});
		openSettings();
		expect(screen.getByText("18px")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Smaller subtitles" }));
		expect(onFontSizeChange).toHaveBeenLastCalledWith(16);
		fireEvent.click(screen.getByRole("button", { name: "Larger subtitles" }));
		expect(onFontSizeChange).toHaveBeenLastCalledWith(20);

		const at = (size: number) =>
			rerender(
				<SubtitlePicker
					imdbId={imdbId}
					onClose={onClose}
					startPick={startPick}
					subtitleFontSize={size}
					onFontSizeChange={onFontSizeChange}
				/>
			);
		at(13);
		fireEvent.click(screen.getByRole("button", { name: "Smaller subtitles" }));
		expect(onFontSizeChange).toHaveBeenLastCalledWith(12);
		at(39);
		fireEvent.click(screen.getByRole("button", { name: "Larger subtitles" }));
		expect(onFontSizeChange).toHaveBeenLastCalledWith(40);
	});

	it("takes presses without an error when nothing listens for the size or the delay", () => {
		const errors = vi.fn((e: ErrorEvent) => e.preventDefault());
		window.addEventListener("error", errors);
		renderPicker();
		openSettings();

		fireEvent.click(screen.getByRole("button", { name: "Smaller subtitles" }));
		fireEvent.click(screen.getByRole("button", { name: "Larger subtitles" }));
		fireEvent.mouseEnter(screen.getByText("Delay").parentElement as HTMLElement);
		fireEvent.keyDown(document.body, { key: "ArrowRight" });

		window.removeEventListener("error", errors);
		expect(errors).not.toHaveBeenCalled();
	});

	it("keeps working without font handlers", () => {
		const errors = vi.fn();
		window.addEventListener("error", errors);
		try {
			renderPicker();
			openSettings();
			fireEvent.change(screen.getByRole("combobox"), {
				target: { value: "'Courier New', Courier, monospace" },
			});
			fireEvent.click(screen.getByRole("button", { name: "Smaller subtitles" }));
			fireEvent.click(screen.getByRole("button", { name: "Larger subtitles" }));
			expect(errors).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener("error", errors);
		}
	});

	it("nudges the delay with the arrow keys only while the pointer is over it", () => {
		render(<Harness />);
		openSettings();
		const delaySection = screen.getByText("Delay").parentElement as HTMLElement;

		fireEvent.keyDown(document.body, { key: "ArrowRight" });
		expect(screen.getByText("0.0s")).toBeInTheDocument();

		fireEvent.mouseEnter(delaySection);
		// The key is used up here, so the player doesn't seek or move the subtitle as well.
		expect(fireEvent.keyDown(document.body, { key: "ArrowRight" })).toBe(false);
		expect(screen.getByText("+0.1s")).toBeInTheDocument();
		fireEvent.keyDown(document.body, { key: "ArrowLeft" });
		fireEvent.keyDown(document.body, { key: "ArrowLeft" });
		expect(screen.getByText("-0.1s")).toBeInTheDocument();
		expect(fireEvent.keyDown(document.body, { key: "ArrowUp" })).toBe(true);
		expect(screen.getByText("-0.1s")).toBeInTheDocument();

		fireEvent.mouseLeave(delaySection);
		fireEvent.keyDown(document.body, { key: "ArrowRight" });
		expect(screen.getByText("-0.1s")).toBeInTheDocument();
	});

	it("keeps the arrows from moving the subtitles too while the pointer is over the delay", () => {
		render(<WithNudge />);
		openSettings();
		const delaySection = screen.getByText("Delay").parentElement as HTMLElement;

		fireEvent.keyDown(document.body, { key: "ArrowRight" });
		expect(screen.getByTestId("position")).toHaveTextContent("52,88");
		expect(screen.getByText("0.0s")).toBeInTheDocument();

		fireEvent.mouseEnter(delaySection);
		fireEvent.keyDown(document.body, { key: "ArrowRight" });
		expect(screen.getByText("+0.1s")).toBeInTheDocument();
		expect(screen.getByTestId("position")).toHaveTextContent("52,88");
	});

	it("leaves the arrow keys to a confirm open over it", () => {
		const { rerender } = render(<WithConfirm confirm={false} />);
		openSettings();
		fireEvent.mouseEnter(screen.getByText("Delay").parentElement as HTMLElement);
		rerender(<WithConfirm confirm />);

		const ok = screen.getByRole("button", { name: "OK" });
		expect(fireEvent.keyDown(ok, { key: "ArrowRight" })).toBe(true);
		expect(screen.getByText("0.0s")).toBeInTheDocument();
	});
});
