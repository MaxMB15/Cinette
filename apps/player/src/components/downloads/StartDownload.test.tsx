// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDownloadLanguage } from "@/lib/download-audio";
import { getDownloadAudio } from "@/lib/tauri";
import type { DownloadTrack } from "@/lib/types";
import { StartDownloadProvider, useStartDownload, type DownloadRequest } from "./StartDownload";

vi.mock("@/lib/tauri", () => ({ getDownloadAudio: vi.fn() }));

const track = (language: string | null, extra: Partial<DownloadTrack> = {}): DownloadTrack => ({
	language,
	title: null,
	codec: "ac3",
	layout: "stereo",
	default: false,
	...extra,
});
const ENGLISH = track("eng", { default: true });
const COMMENTARY = track("eng", { title: "Commentary" });
const DUTCH = track("dut");

/** Told which request ended, whether its download was added or not. */
const settled = vi.fn<(label: string) => void>();

const Starter = ({ request, label = "Go" }: { request: DownloadRequest; label?: string }) => {
	const startDownload = useStartDownload();
	return (
		<button onClick={() => void startDownload(request).then(() => settled(label))}>
			{label}
		</button>
	);
};

const setUp = (extra: Partial<DownloadRequest> = {}) => {
	const start = vi.fn<DownloadRequest["start"]>(async () => "id");
	const request = { url: "http://vod.example.test/1.mkv", start, ...extra };
	render(
		<StartDownloadProvider>
			<Starter request={request} />
			<Starter request={{ ...request, url: "http://vod.example.test/2.mkv" }} label="Other" />
		</StartDownloadProvider>
	);
	return start;
};
const press = async (name: string) => {
	fireEvent.click(screen.getByRole("button", { name }));
	await act(async () => {});
};
const answers = (tracks: DownloadTrack[]) => vi.mocked(getDownloadAudio).mockResolvedValue(tracks);

beforeEach(() => {
	localStorage.clear();
	vi.resetAllMocks();
});
afterEach(cleanup);

describe("useStartDownload", () => {
	it("asks which audio to keep, and remembers the language", async () => {
		answers([ENGLISH, COMMENTARY, DUTCH]);
		const start = setUp();
		await press("Go");
		expect(getDownloadAudio).toHaveBeenCalledWith("http://vod.example.test/1.mkv");
		expect(screen.getByRole("dialog", { name: "Which audio?" })).toBeInTheDocument();
		expect(screen.getAllByRole("radio")).toHaveLength(3);
		expect(screen.getByRole("radio", { name: /English Stereo\s*AC3/ })).toBeChecked();
		expect(
			screen.getByRole("radio", { name: /English Stereo\s*Commentary/ })
		).not.toBeChecked();
		expect(start).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole("radio", { name: /Dutch/ }));
		await press("Download");
		expect(start).toHaveBeenCalledExactlyOnceWith({ language: "dut", track: 2, of: 3 });
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(readDownloadLanguage()).toBe("dut");

		await press("Go");
		expect(screen.getByRole("radio", { name: /Dutch/ })).toBeChecked();
	});

	it("downloads nothing when the user backs out", async () => {
		answers([ENGLISH, DUTCH]);
		const start = setUp();
		await press("Go");
		expect(screen.getByText(/^A download keeps one/)).toBeInTheDocument();
		await press("Cancel");
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

		await press("Go");
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		await act(async () => {});
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		expect(settled).toHaveBeenCalledTimes(2);
		expect(start).not.toHaveBeenCalled();
	});

	it("doesn't ask with one track, or when ffmpeg picks", async () => {
		answers([DUTCH]);
		const start = setUp();
		await press("Go");
		expect(start).toHaveBeenLastCalledWith({ language: "dut", track: 0, of: 1 });
		answers([]);
		await press("Go");
		expect(start).toHaveBeenLastCalledWith(null);
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("goes on with the last language when the provider can't be asked", async () => {
		vi.mocked(getDownloadAudio).mockRejectedValue("refused");
		const start = setUp();
		await press("Go");
		expect(start).toHaveBeenLastCalledWith(null);
		localStorage.setItem("mvp_download_language", "dut");
		await press("Go");
		expect(start).toHaveBeenLastCalledWith({ language: "dut", track: 0, of: 0 });
	});

	it("doesn't ask the provider about tracks the player knows", async () => {
		setUp({ tracks: [ENGLISH, DUTCH] });
		await press("Go");
		expect(getDownloadAudio).not.toHaveBeenCalled();
		expect(screen.getAllByRole("radio")).toHaveLength(2);
	});

	it("says that a season follows the choice", async () => {
		answers([ENGLISH, DUTCH]);
		setUp({ many: true });
		await press("Go");
		expect(screen.getByText(/^Every episode gets this language/)).toBeInTheDocument();
	});

	it("lets go of a question the user went past", async () => {
		answers([ENGLISH, DUTCH]);
		const start = setUp();
		await press("Go");
		fireEvent.click(screen.getByRole("radio", { name: /Dutch/ }));
		fireEvent.click(screen.getByText("Other"));
		await waitFor(() => expect(screen.getByRole("radio", { name: /English/ })).toBeChecked());
		expect(settled).toHaveBeenCalledExactlyOnceWith("Go");
		await press("Download");
		expect(start).toHaveBeenCalledExactlyOnceWith({ language: "eng", track: 0, of: 2 });
	});
});
