// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

// Prints the counter's totals as tables, one for each query in stats.sql.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const TITLES = [
	"People a day, over the last 30 days",
	"People a week, from Monday",
	"People a month",
	"Devices and versions, over the last 30 days",
];

// wrangler shows no results for a file, only for a command, and would take
// one that starts with a comment for an option.
const sql = readFileSync(new URL("stats.sql", import.meta.url), "utf8")
	.replace(/^--.*$/gm, "")
	.trim();
const reply = execFileSync(
	"pnpm",
	["dlx", "wrangler@4", "d1", "execute", "app-counter", "--remote", "--json", "--command", sql],
	{ cwd: import.meta.dirname, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }
);
const tables = JSON.parse(reply.slice(reply.indexOf("[")));
tables.forEach(({ results }, i) => {
	console.log(`\n${TITLES[i]}`);
	if (results.length > 0) console.table(results);
	else console.log("Nothing yet.");
});
