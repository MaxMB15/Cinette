-- SPDX-License-Identifier: GPL-3.0-only
-- Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

-- Everything the counter keeps: totals, with no row for a person or a message.
CREATE TABLE IF NOT EXISTS uses (
	day TEXT NOT NULL,
	app TEXT NOT NULL,
	device TEXT NOT NULL,
	version TEXT NOT NULL,
	-- How many used the app that day.
	people INTEGER NOT NULL,
	-- How many of them for the first time that week, that month and ever.
	week INTEGER NOT NULL,
	month INTEGER NOT NULL,
	first INTEGER NOT NULL,
	-- How many for the first time since 30 days after their first time.
	stayed INTEGER NOT NULL,
	PRIMARY KEY (day, app, device, version)
) WITHOUT ROWID;
