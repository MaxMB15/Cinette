-- SPDX-License-Identifier: GPL-3.0-only
-- Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

SELECT app, day, sum(people) AS people, sum(first) AS new
FROM uses WHERE day >= date('now', '-30 days') GROUP BY app, day ORDER BY app, day DESC;

SELECT app, strftime('%G-W%V', day) AS week, sum(week) AS people, sum(first) AS new
FROM uses WHERE day >= date('now', '-90 days') GROUP BY app, 2 ORDER BY app, 2 DESC;

SELECT app, substr(day, 1, 7) AS month, sum(month) AS people, sum(first) AS new,
	sum(stayed) AS stayed
FROM uses GROUP BY app, 2 ORDER BY app, 2 DESC;

SELECT app, device, version, sum(people) AS days_used
FROM uses WHERE day >= date('now', '-30 days') GROUP BY app, device, version ORDER BY app, 4 DESC;
