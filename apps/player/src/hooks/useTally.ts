// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { tallyQuery } from "@/lib/queries";
import { countToday, setTallyAllowed } from "@/lib/tauri";

const HOUR = 60 * 60 * 1000;

// It only sends something once a day after a yes, and tries again later when
// it can't, so a failure isn't worth telling anyone.
const count = () => void countToday().catch(() => {});

/** Counts the days Cinette is used, while its page is on the screen. */
export const useCountDays = () => {
	useEffect(
		() => {
			const countIfSeen = () => {
				if (!document.hidden) count();
			};
			countIfSeen();
			// For an app that stays open past midnight.
			const timer = setInterval(countIfSeen, HOUR);
			document.addEventListener("visibilitychange", countIfSeen);
			return () => {
				clearInterval(timer);
				document.removeEventListener("visibilitychange", countIfSeen);
			};
		},
		// Stryker disable next-line ArrayDeclaration: any constant list runs the effect once, as an empty one does.
		[]
	);
};

/** Whether this device may be counted, and the answer to that. */
export const useTally = () => {
	const queryClient = useQueryClient();
	const { data } = useQuery(tallyQuery());
	const [answeredNow, setAnsweredNow] = useState(false);
	return {
		/** `null` until the question is answered, and undefined until it loads. */
		allowed: data?.allowed,
		/** Whether the answer came just now, and not in an earlier session. */
		answeredNow,
		answer: async (allowed: boolean) => {
			setAnsweredNow(true);
			queryClient.setQueryData(tallyQuery().queryKey, await setTallyAllowed(allowed));
			if (allowed) count();
		},
	};
};
