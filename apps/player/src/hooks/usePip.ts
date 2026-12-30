// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { listen } from "@tauri-apps/api/event";
import { pipGetState, type PipState } from "@/lib/tauri";
import { useLatestRef } from "@/hooks/useLatestRef";

/** Sent when picture in picture starts or ends. `show` is set when the viewer
 *  came back to the app with it, rather than closing it. */
interface PipChange {
	active: boolean;
	show: boolean;
}

const onPipChange = (changed: (change: PipChange) => void) => {
	const unlisten = listen<PipChange>("mpv://pip", (event) => changed(event.payload));
	return () => {
		unlisten.then((stop) => stop());
	};
};

/** Whether the device has picture in picture, and whether the video is in it. */
export const usePip = (): PipState => {
	const [state, setState] = useState<PipState>({ available: false, active: false });
	useEffect(() => {
		let current = true;
		const stop = onPipChange(({ active }) => {
			// What's read below may be from before this.
			current = false;
			setState({ available: true, active });
		});
		pipGetState()
			.then((read) => {
				if (current) setState(read);
			})
			.catch(() => {});
		return () => {
			current = false;
			stop();
		};
	}, []);
	return state;
};

/**
 * Opens the player when the viewer comes back from picture in picture. Lives
 * at the top of the app, since any page can be open meanwhile.
 */
export const useReturnFromPip = () => {
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const showPlayer = useLatestRef(() => {
		if (pathname !== "/player") navigate("/player");
	});
	useEffect(
		() =>
			onPipChange(({ show }) => {
				if (show) showPlayer.current();
			}),
		[showPlayer]
	);
};
