// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

use super::*;
use crate::test_support::TestApp;
use mvp_core::http::test_server::{client, serve_in_order};
use serde_json::{json, Value};

const OK: (&str, &str) = ("204 No Content", "");

fn day(text: &str) -> NaiveDate {
    text.parse().unwrap()
}

fn allow(app: &TestApp, allowed: bool) -> Value {
    app.invoke("set_tally_allowed", json!({ "allowed": allowed }))
        .unwrap()
}

/// The message in a request, which must say nothing about who sent it.
fn message(request: &str) -> Value {
    let (head, body) = request.split_once("\r\n\r\n").unwrap();
    let head = head.to_lowercase();
    assert!(head.starts_with("post /count "), "{head}");
    for header in ["user-agent", "cookie", "accept-language", "referer"] {
        assert!(!head.contains(header), "{head}");
    }
    serde_json::from_str(body).unwrap()
}

#[tokio::test]
async fn counts_a_day_once_after_a_yes() {
    let app = TestApp::new();
    let (url, requests) = serve_in_order(&[OK, OK]);
    let url = format!("{url}/count");
    let count = async |today| count(&app.handle(), &client(), &url, day(today)).await;

    count("2027-01-04").await.unwrap();
    allow(&app, false);
    count("2027-01-04").await.unwrap();
    assert!(requests.try_recv().is_err(), "sent without a yes");

    allow(&app, true);
    count("2027-01-04").await.unwrap();
    count("2027-01-04").await.unwrap();
    count("2027-01-05").await.unwrap();
    let sent: Vec<Value> = requests.try_iter().map(|r| message(&r)).collect();
    let (first, second) = (&sent[0], &sent[1]);
    assert_eq!(sent.len(), 2);
    assert_eq!(first["app"], "cinette");
    assert_eq!(
        first["version"],
        app.handle().package_info().version.to_string()
    );
    let device = serde_json::to_value(crate::remote::device::device_type()).unwrap();
    assert_eq!(first["device"], device);
    assert_eq!(
        (&first["first"], &first["week"]),
        (&json!(true), &json!(true))
    );
    assert_eq!(
        (&second["first"], &second["week"]),
        (&json!(false), &json!(false))
    );
    assert_eq!(
        app.invoke("get_tally", json!({})).unwrap(),
        json!({ "allowed": true, "firstDay": "2027-01-04", "lastDay": "2027-01-05" })
    );
}

#[tokio::test]
async fn tries_a_day_again_when_the_counter_was_down() {
    let app = TestApp::new();
    allow(&app, true);
    let (url, requests) = serve_in_order(&[("500 Internal Server Error", ""), OK]);
    let url = format!("{url}/count");
    let count = async || count(&app.handle(), &client(), &url, day("2027-01-04")).await;
    count().await.unwrap_err();
    assert_eq!(read(&app.handle()).unwrap().last_day, None);
    count().await.unwrap();
    assert_eq!(requests.try_iter().count(), 2);
}

#[tokio::test]
async fn two_calls_at_once_count_one_day() {
    let app = TestApp::new();
    allow(&app, true);
    let (url, requests) = serve_in_order(&[OK, OK]);
    let url = format!("{url}/count");
    let client = client();
    let handle = app.handle();
    let count = || count(&handle, &client, &url, day("2027-01-04"));
    let (one, two) = tokio::join!(count(), count());
    one.and(two).unwrap();
    assert_eq!(requests.try_iter().count(), 1);
}

#[test]
fn remembers_the_answer() {
    let app = TestApp::new();
    let get = || app.invoke("get_tally", json!({})).unwrap();
    assert_eq!(
        get(),
        json!({ "allowed": null, "firstDay": null, "lastDay": null })
    );
    assert_eq!(allow(&app, false)["allowed"], false);
    assert_eq!(allow(&app, true), get());
    assert_eq!(get()["allowed"], true);
}

#[test]
fn an_answer_it_cant_read_counts_as_none() {
    let app = TestApp::new();
    let store = app.handle().store(STORE_FILE).unwrap();
    store.set(TALLY_KEY, json!("yes"));
    assert_eq!(read(&app.handle()).unwrap(), Tally::default());
}

/// Tests are debug builds, so they reach no real counter.
#[test]
fn a_debug_build_sends_nothing() {
    let app = TestApp::new();
    allow(&app, true);
    app.invoke("count_today", json!({})).unwrap();
    assert_eq!(read(&app.handle()).unwrap().last_day, None);
}
