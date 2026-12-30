// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

/** The part of Cloudflare's D1 database this uses. */
interface Database {
	prepare: (sql: string) => {
		bind: (...values: (string | number)[]) => { run: () => Promise<unknown> };
	};
}

export interface Env {
	DB: Database;
	/** The apps to count, with commas between them. */
	APPS: string;
}

/** What an app sends the first time it's used on a day. */
interface Use {
	app: string;
	device: string;
	version: string;
	/** Whether it's the first time that week, that month and ever. */
	week: boolean;
	month: boolean;
	first: boolean;
	/** Whether it's the first time since 30 days after `first`. */
	stayed: boolean;
}

const DEVICE = /^[a-z][a-z-]{0,19}$/;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
/** Far more than any message needs. */
const MAX_LENGTH = 500;

const isUse = (value: unknown): value is Use => {
	const { app, device, version, week, month, first, stayed } = (value ?? {}) as Partial<Use>;
	return (
		typeof app === "string" &&
		typeof device === "string" &&
		DEVICE.test(device) &&
		typeof version === "string" &&
		VERSION.test(version) &&
		[week, month, first, stayed].every((flag) => typeof flag === "boolean")
	);
};

const parse = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

const ADD = `
	INSERT INTO uses (day, app, device, version, people, week, month, first, stayed)
	VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
	ON CONFLICT (day, app, device, version) DO UPDATE SET
		people = people + 1,
		week = week + excluded.week,
		month = month + excluded.month,
		first = first + excluded.first,
		stayed = stayed + excluded.stayed`;

const answer = (status: number) => new Response(null, { status });

/**
 * Adds one to the totals of the day. It reads nothing but the message: not the
 * IP address it came from, nor any header.
 */
export default {
	fetch: async (request: Request, env: Env): Promise<Response> => {
		if (request.method !== "POST" || new URL(request.url).pathname !== "/count") {
			return answer(404);
		}
		const text = await request.text();
		const use = text.length > MAX_LENGTH ? null : parse(text);
		if (!isUse(use) || !env.APPS.split(",").includes(use.app)) return answer(400);
		const day = new Date().toISOString().slice(0, 10);
		await env.DB.prepare(ADD)
			.bind(
				day,
				use.app,
				use.device,
				use.version,
				Number(use.week),
				Number(use.month),
				Number(use.first),
				Number(use.stayed)
			)
			.run();
		return answer(204);
	},
};
