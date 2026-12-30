// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

use super::*;

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

fn counted_on(last: &str) -> Tally {
    Tally {
        allowed: Some(true),
        first_day: Some(day(last)),
        last_day: Some(day(last)),
    }
}

/// Whether `today` is the first time that week, that month and ever.
fn firsts(tally: &Tally, today: &str) -> Option<(bool, bool, bool)> {
    let due = tally.due(day(today), "app", "mac", "1.0.0")?;
    Some((due.week, due.month, due.first))
}

#[test]
fn nothing_is_due_without_a_yes() {
    for allowed in [None, Some(false)] {
        let tally = Tally {
            allowed,
            ..Tally::default()
        };
        assert_eq!(firsts(&tally, "2027-01-04"), None);
    }
}

#[test]
fn the_first_message_is_the_first_of_everything() {
    let tally = Tally {
        allowed: Some(true),
        ..Tally::default()
    };
    assert_eq!(firsts(&tally, "2027-01-06"), Some((true, true, true)));
}

#[test]
fn a_day_counts_once() {
    let tally = counted_on("2027-01-04");
    assert_eq!(firsts(&tally, "2027-01-04"), None);
    assert_eq!(firsts(&tally, "2027-01-05"), Some((false, false, false)));
}

#[test]
fn a_week_starts_on_monday() {
    let sunday = counted_on("2027-01-10");
    assert_eq!(firsts(&sunday, "2027-01-11"), Some((true, false, false)));
    // The same week of another year is another week.
    let last_year = counted_on("2026-01-12");
    assert_eq!(firsts(&last_year, "2027-01-20"), Some((true, true, false)));
    // This week runs from one year into the next.
    let new_years_eve = counted_on("2026-12-31");
    assert_eq!(
        firsts(&new_years_eve, "2027-01-01"),
        Some((false, true, false))
    );
}

#[test]
fn the_same_month_of_another_year_is_another_month() {
    let last_january = counted_on("2026-01-31");
    assert_eq!(
        firsts(&last_january, "2027-01-31"),
        Some((true, true, false))
    );
}

/// It's asked for once, however long the person was away.
#[test]
fn someone_who_stays_counts_once() {
    let mut tally = Tally {
        allowed: Some(true),
        ..Tally::default()
    };
    let mut use_on = |today: &str| {
        let today = day(today);
        let stayed = tally.due(today, "app", "mac", "1.0.0").unwrap().stayed;
        tally.sent(today);
        stayed
    };
    assert!(!use_on("2027-01-04"));
    assert!(!use_on("2027-02-02"));
    assert!(use_on("2027-02-03"));
    assert!(!use_on("2027-02-04"));
    assert!(!use_on("2027-06-01"));
    assert_eq!(tally.first_day, Some(day("2027-01-04")));
    assert_eq!(tally.last_day, Some(day("2027-06-01")));

    let away = counted_on("2027-01-04");
    assert!(
        away.due(day("2027-09-01"), "app", "mac", "1.0.0")
            .unwrap()
            .stayed
    );
}

/// A clock that was ahead for a while doesn't stop the counting.
#[test]
fn a_last_day_in_the_future_still_counts_today() {
    let ahead = counted_on("2036-05-01");
    assert_eq!(firsts(&ahead, "2027-01-04"), Some((true, true, false)));
}

/// The privacy policy lists what a message says, so nothing may be added
/// here without changing it there.
#[test]
fn a_message_says_this_and_nothing_else() {
    let tally = counted_on("2027-01-04");
    let due = tally.due(day("2027-02-01"), "cinette", "fire-tv", "1.0.0");
    assert_eq!(
        serde_json::to_string(&due.unwrap()).unwrap(),
        r#"{"app":"cinette","device":"fire-tv","version":"1.0.0","week":true,"month":true,"first":false,"stayed":false}"#
    );
}

#[test]
fn a_tally_is_saved_and_read_back() {
    let text = r#"{"allowed":true,"firstDay":"2027-01-04","lastDay":"2027-01-04"}"#;
    let tally: Tally = serde_json::from_str(text).unwrap();
    assert_eq!(tally, counted_on("2027-01-04"));
    assert_eq!(serde_json::to_string(&tally).unwrap(), text);
    assert_eq!(
        serde_json::from_str::<Tally>("{}").unwrap(),
        Tally::default()
    );
}
