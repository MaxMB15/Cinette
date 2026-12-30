// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { pipGetState, type PipState } from "@/lib/tauri";
import { useTauriEvent } from "@/hooks/useRemoteTarget";

/** Sent when picture in picture starts or ends. `show` is set when the viewer
 *  came back to the app with it, rather than closing it. */
interface PipChange {
	active: boolean;
	show: boolean;
}

const PIP_EVENT = "mpv://pip";

/** Whether the device has picture in picture, and whether the video is in it. */
export const usePip = (): PipState => {
	const [state, setState] = useState<PipState>({ available: false, active: false });
	/** What's read below may be from before a change. */
	const changed = useRef(false);
	useTauriEvent<PipChange>(PIP_EVENT, ({ active }) => {
		changed.current = true;
		setState({ available: true, active });
	});
	useEffect(
		() => {
			pipGetState()
				.then((read) => {
					if (!changed.current) setState(read);
				})
				.catch(() => {});
		},
		// Stryker disable next-line ArrayDeclaration: any list that never changes runs the effect once, as this one does.
		[]
	);
	return state;
};

/**
 * Opens the player when the viewer comes back from picture in picture. Lives
 * at the top of the app, since any page can be open meanwhile.
 */
export const useReturnFromPip = () => {
	const navigate = useNavigate();
	const { pathname } = useLocation();
	useTauriEvent<PipChange>(PIP_EVENT, ({ show }) => {
		if (show && pathname !== "/player") navigate("/player");
	});
};
