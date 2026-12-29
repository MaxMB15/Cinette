// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { DialogButton, DialogCard, DIALOG_MUTED } from "@/components/ui/dialog-card";
import {
	chooseTrack,
	downloadTrackName,
	readDownloadLanguage,
	suggestedTrack,
} from "@/lib/download-audio";
import { getDownloadAudio } from "@/lib/tauri";
import type { AudioChoice, DownloadTrack } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface DownloadRequest {
	/** The stream to check: the movie's, or the first episode's. */
	url: string;
	/** Its audio tracks, when the player knows them already. */
	tracks?: readonly DownloadTrack[];
	/** More than one episode, which all get the same audio. */
	many?: boolean;
	/** Adds the download, with the audio to keep, or null to leave it to ffmpeg. */
	start: (audio: AudioChoice | null) => Promise<unknown>;
}

export type StartDownload = (request: DownloadRequest) => Promise<unknown>;

/** Without a provider, as in most tests, a download starts without a question. */
const StartDownloadContext = createContext<StartDownload>((request) => request.start(null));

/**
 * Starts a download. It checks which audio the stream has first, and asks
 * which to keep when there's more than one. Resolves once the download is
 * added, or the user backed out.
 */
export const useStartDownload = (): StartDownload => useContext(StartDownloadContext);

interface Question {
	request: DownloadRequest;
	tracks: readonly DownloadTrack[];
	/** Goes on with a track, or backs out. */
	answer: (track: number | null) => void;
}

export const StartDownloadProvider = ({ children }: { children: ReactNode }) => {
	const [question, setQuestion] = useState<Question | null>(null);
	/** Lets go of the last question, answered or not. */
	const backOut = useRef<() => void>(() => {});

	const startDownload = useCallback<StartDownload>(
		async (request) => {
			const ask = () =>
				// Stryker disable next-line ArrowFunction: undefined counts as no answer just as null does.
				getDownloadAudio(request.url).catch(() => null);
			const tracks = request.tracks ?? (await ask());
			if (!tracks) {
				// The download checks again when its turn comes, for the language
				// the user chose before.
				const language = readDownloadLanguage();
				return request.start(language ? { language, track: 0, of: 0 } : null);
			}
			if (tracks.length === 0) return request.start(null);
			if (tracks.length === 1) return request.start(chooseTrack(tracks, 0));
			const track = await new Promise<number | null>((resolve) => {
				// A question still open is for a download the user went past.
				backOut.current();
				backOut.current = () => resolve(null);
				const answer = (picked: number | null) => {
					setQuestion(null);
					resolve(picked);
				};
				setQuestion({ request, tracks, answer });
			});
			return track === null ? undefined : request.start(chooseTrack(tracks, track));
		},
		// Stryker disable next-line ArrayDeclaration: it uses only a ref and a state setter, so it's the same function with any deps.
		[]
	);

	return (
		<StartDownloadContext.Provider value={startDownload}>
			{children}
			{question && <AudioDialog key={question.request.url} {...question} />}
		</StartDownloadContext.Provider>
	);
};

const AudioDialog = ({ request, tracks, answer }: Question) => {
	const [picked, setPicked] = useState(() => suggestedTrack(tracks, readDownloadLanguage()));
	return (
		<DialogCard
			keepKeys
			onClose={() => answer(null)}
			title="Which audio?"
			text={
				request.many
					? "Every episode gets this language. One that doesn't have it keeps its main audio, and says so."
					: "A download keeps one, since each adds to its size."
			}
			buttons={
				<>
					<DialogButton onClick={() => answer(null)}>Cancel</DialogButton>
					<DialogButton kind="main" onClick={() => answer(picked)}>
						Download
					</DialogButton>
				</>
			}
		>
			<div role="radiogroup" aria-label="Audio tracks" className="flex flex-col gap-1.5">
				{tracks.map((track, i) => (
					<label
						key={i}
						className={cn(
							"flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 text-sm font-medium",
							"has-focus-visible:ring-2 has-focus-visible:ring-ring",
							i === picked ? "border-primary bg-primary/10" : "border-border"
						)}
					>
						<input
							type="radio"
							name="download-audio"
							checked={i === picked}
							onChange={() => setPicked(i)}
							className="h-4 w-4 shrink-0 scheme-dark accent-primary focus-visible:outline-hidden"
						/>
						<span className="flex-1">{downloadTrackName(track, i)}</span>
						<span className={cn("truncate text-xs font-normal", DIALOG_MUTED)}>
							{(track.language && track.title) || track.codec.toUpperCase()}
						</span>
					</label>
				))}
			</div>
		</DialogCard>
	);
};
