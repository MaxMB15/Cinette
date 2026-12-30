// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Counts how many people use an app each day, without knowing who.
//!
//! The app keeps a [`Tally`] on the device: whether the person allowed it, and
//! the last day it was counted. The first time it's used on a day it sends one
//! [`Use`] to the counter in this repo's `counter/`, which adds one to that
//! day's totals. A message has no id, so two of them can't be told to come
//! from the same device. Nothing is due until the person has said yes.
//!
//! Nothing here is about one app, and it neither sends nor saves anything by
//! itself. See `counter/README.md` for how another app uses it.

use chrono::{Datelike, Days, NaiveDate};
use serde::{Deserialize, Serialize};

/// How long after its first message an app counts as kept.
const STAYED_AFTER: Days = Days::new(30);

/// What an app keeps on the device.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Tally {
    /// What the person answered, or `None` until they're asked.
    pub allowed: Option<bool>,
    /// The first and the last day it was counted, in UTC, as the counter's
    /// days are. They stay on the device.
    pub first_day: Option<NaiveDate>,
    pub last_day: Option<NaiveDate>,
}

/// The whole message.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Use<'a> {
    pub app: &'a str,
    /// A kind of device, such as `mac` or `fire-tv`.
    pub device: &'a str,
    pub version: &'a str,
    /// Whether it's the first time this week, which starts on Monday.
    pub week: bool,
    /// Whether it's the first time this month.
    pub month: bool,
    /// Whether it's the first time ever.
    pub first: bool,
    /// Whether it's the first time since 30 days have passed after that. Next
    /// to `first`, it tells how many people keep the app.
    pub stayed: bool,
}

impl Tally {
    /// The message to send when the app is used on `today`, or `None` when
    /// it isn't allowed or was sent already. Once it has arrived, the app
    /// calls [`sent`](Tally::sent).
    pub fn due<'a>(
        &self,
        today: NaiveDate,
        app: &'a str,
        device: &'a str,
        version: &'a str,
    ) -> Option<Use<'a>> {
        if self.allowed != Some(true) || self.last_day == Some(today) {
            return None;
        }
        let last = self.last_day;
        let kept = self
            .first_day
            .and_then(|day| day.checked_add_days(STAYED_AFTER));
        Some(Use {
            app,
            device,
            version,
            week: last.is_none_or(|day| day.iso_week() != today.iso_week()),
            month: last
                .is_none_or(|day| (day.year(), day.month()) != (today.year(), today.month())),
            first: last.is_none(),
            stayed: kept.is_some_and(|kept| last < Some(kept) && kept <= today),
        })
    }

    /// Remembers that the message of `today` arrived.
    pub fn sent(&mut self, today: NaiveDate) {
        self.first_day.get_or_insert(today);
        self.last_day = Some(today);
    }
}

#[cfg(test)]
mod tests;
