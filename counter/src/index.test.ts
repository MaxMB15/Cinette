// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

const USE = {
	app: "cinette",
	device: "mac",
	version: "1.0.0",
	week: true,
	month: false,
	first: false,
	stayed: false,
};

/** The real SQL on a real SQLite, which is what D1 runs. */
let db: DatabaseSync;
let env: Env;
const rows = () => db.prepare("SELECT * FROM uses ORDER BY day, device, version").all();

const send = (body: unknown, path = "/count", method = "POST") =>
	worker.fetch(
		new Request(`https://counter.test${path}`, {
			method,
			body: method === "GET" ? null : typeof body === "string" ? body : JSON.stringify(body),
		}),
		env
	);

describe("the counter", () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: new Date("2027-01-04T23:59:00Z") });
		db = new DatabaseSync(":memory:");
		db.exec(read("schema.sql"));
		env = {
			APPS: "cinette,other",
			DB: {
				prepare: (sql) => ({
					bind: (...values) => ({ run: async () => db.prepare(sql).run(...values) }),
				}),
			},
		};
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("adds each message to the day's totals", async () => {
		expect((await send(USE)).status).toBe(204);
		await send({ ...USE, month: true, first: true });
		await send({ ...USE, week: false, stayed: true });
		expect(rows()).toEqual([
			{
				day: "2027-01-04",
				app: "cinette",
				device: "mac",
				version: "1.0.0",
				people: 3,
				week: 2,
				month: 1,
				first: 1,
				stayed: 1,
			},
		]);
	});

	it("keeps days, apps, devices and versions apart", async () => {
		await send(USE);
		await send({ ...USE, app: "other" });
		await send({ ...USE, device: "fire-tv" });
		await send({ ...USE, version: "1.0.1" });
		vi.setSystemTime(new Date("2027-01-05T00:00:00Z"));
		await send(USE);
		expect(rows().map((row) => row.people)).toEqual([1, 1, 1, 1, 1]);
	});

	it("reads nothing but the message", async () => {
		const request = new Request("https://counter.test/count", {
			method: "POST",
			body: JSON.stringify(USE),
		});
		const looked: PropertyKey[] = [];
		const watched = new Proxy(request, {
			get: (target, key) => {
				looked.push(key);
				const value: unknown = Reflect.get(target, key, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		expect((await worker.fetch(watched, env)).status).toBe(204);
		expect(new Set(looked)).toEqual(new Set(["method", "url", "text"]));
	});

	it.each([
		["another app", { ...USE, app: "someone-elses" }],
		["no app", { ...USE, app: undefined }],
		["a device with a name", { ...USE, device: "Sam's Mac" }],
		["a long device", { ...USE, device: "a".repeat(21) }],
		["no device", { ...USE, device: 1 }],
		["a version that isn't one", { ...USE, version: "1.0.0-sam" }],
		["no version", { ...USE, version: null }],
		["a flag that isn't one", { ...USE, week: 5 }],
		["a missing flag", { ...USE, stayed: undefined }],
		["nothing", null],
		["something else", "hello"],
		["a long message", { ...USE, more: "x".repeat(500) }],
	])("turns away %s", async (_, body) => {
		expect((await send(body)).status).toBe(400);
		expect(rows()).toEqual([]);
	});

	it("only takes a message to /count", async () => {
		expect((await send(USE, "/")).status).toBe(404);
		expect((await send(USE, "/count", "GET")).status).toBe(404);
		expect((await send(USE, "/count", "PUT")).status).toBe(404);
		expect(rows()).toEqual([]);
	});

	it("keeps no logs, which could hold an IP address", () => {
		expect(read("wrangler.toml")).toMatch(/^\[observability\]\nenabled = false$/m);
	});

	it("sums up days, weeks and months", async () => {
		await send({ ...USE, month: true, first: true });
		await send({ ...USE, month: true });
		vi.setSystemTime(new Date("2027-01-05T12:00:00Z"));
		await send({ ...USE, week: false, stayed: true });
		const [days, weeks, months, devices] = read("stats.sql")
			.replaceAll("'now'", "'2027-01-05'")
			.split(/;\s*/)
			.filter(Boolean)
			.map((sql) => db.prepare(sql).all());
		expect(days).toEqual([
			{ app: "cinette", day: "2027-01-05", people: 1, new: 0 },
			{ app: "cinette", day: "2027-01-04", people: 2, new: 1 },
		]);
		expect(weeks).toEqual([{ app: "cinette", week: "2027-W01", people: 2, new: 1 }]);
		expect(months).toEqual([
			{ app: "cinette", month: "2027-01", people: 2, new: 1, stayed: 1 },
		]);
		expect(devices).toEqual([
			{ app: "cinette", device: "mac", version: "1.0.0", days_used: 3 },
		]);
	});
});
