// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

use super::*;
use crate::test_support::{Logged, TestApp};
use serde_json::{json, Value};

const ALL: [KeyService; 3] = KeyService::ALL;

fn key(service: KeyService, key: &str) -> ServiceKey {
    ServiceKey {
        service,
        key: key.into(),
    }
}

/// The key Settings shows for a service, by its command's name for it.
fn in_settings(app: &TestApp, service: &str) -> Value {
    app.invoke(&format!("get_{service}_api_key"), json!({}))
        .unwrap()
}

fn set_in_settings(app: &TestApp, service: &str, key: &str) {
    app.invoke(&format!("set_{service}_api_key"), json!({ "key": key }))
        .unwrap();
}

fn outcomes(app: &TestApp, keys: &[ServiceKey]) -> Vec<(KeyService, KeyOutcome)> {
    save(&app.handle(), keys)
        .into_iter()
        .map(|r| (r.service, r.outcome))
        .collect()
}

#[test]
fn only_the_services_with_a_key_here_are_listed() {
    let app = TestApp::new();
    assert_eq!(services(&app.handle()), []);
    set_in_settings(&app, "gemini", "made-up-gemini");
    set_in_settings(&app, "omdb", "made-up-omdb");
    // No screen sets a key for MDBList, so it isn't offered.
    set_in_settings(&app, "mdblist", "made-up-mdblist");
    assert_eq!(
        services(&app.handle()),
        [KeyService::Omdb, KeyService::Gemini]
    );
    // The webview gets the names and nothing else.
    assert_eq!(
        app.invoke("remote_key_services", json!({})),
        Ok(json!(["omdb", "gemini"]))
    );
}

#[test]
fn the_keys_read_are_the_ones_settings_saved() {
    let app = TestApp::new();
    set_in_settings(&app, "omdb", "made-up-omdb");
    set_in_settings(&app, "opensubtitles", "made-up-subtitles");
    set_in_settings(&app, "gemini", "made-up-gemini");
    assert_eq!(
        read(&app.handle(), &ALL),
        [
            key(KeyService::Omdb, "made-up-omdb"),
            key(KeyService::OpenSubtitles, "made-up-subtitles"),
            key(KeyService::Gemini, "made-up-gemini"),
        ]
    );
    // Only the ones asked for, and one that's gone by now is blank.
    set_in_settings(&app, "gemini", "");
    assert_eq!(
        read(&app.handle(), &[KeyService::Gemini]),
        [key(KeyService::Gemini, "")]
    );
}

#[test]
fn saved_keys_show_in_settings_and_say_what_became_of_them() {
    let app = TestApp::new();
    set_in_settings(&app, "omdb", "made-up-old");
    set_in_settings(&app, "gemini", "made-up-gemini");
    let sent = [
        key(KeyService::Omdb, "made-up-new"),
        key(KeyService::OpenSubtitles, "made-up-subtitles"),
        key(KeyService::Gemini, "made-up-gemini"),
    ];
    assert_eq!(
        outcomes(&app, &sent),
        [
            (KeyService::Omdb, KeyOutcome::Replaced),
            (KeyService::OpenSubtitles, KeyOutcome::Added),
            (KeyService::Gemini, KeyOutcome::Same),
        ]
    );
    assert_eq!(in_settings(&app, "omdb"), "made-up-new");
    assert_eq!(in_settings(&app, "opensubtitles"), "made-up-subtitles");
    assert_eq!(in_settings(&app, "gemini"), "made-up-gemini");
}

#[test]
fn what_isnt_a_key_is_turned_down_and_the_saved_one_stays() {
    let app = TestApp::new();
    set_in_settings(&app, "omdb", "made-up-old");
    for bad in ["", "  ", "made up", "made-up\n", "caf\u{e9}"] {
        let sent = [
            key(KeyService::Omdb, bad),
            key(KeyService::Unknown, "made-up-other"),
            key(KeyService::OpenSubtitles, "made-up-subtitles"),
        ];
        let results = outcomes(&app, &sent);
        assert_eq!(
            results[0],
            (KeyService::Omdb, KeyOutcome::Failed),
            "{bad:?}"
        );
        assert_eq!(results[1], (KeyService::Unknown, KeyOutcome::Failed));
        // The rest still go.
        assert_ne!(results[2].1, KeyOutcome::Failed, "{bad:?}");
    }
    assert_eq!(in_settings(&app, "omdb"), "made-up-old");
}

#[test]
fn a_key_that_cant_be_written_failed_and_the_rest_are_saved() {
    let app = TestApp::new();
    // Gemini's key has a file of its own, and a folder is in its place.
    std::fs::create_dir_all(app.app_dir().join("gemini.json")).unwrap();
    let sent = [
        key(KeyService::Gemini, "made-up-gemini"),
        key(KeyService::Omdb, "made-up-omdb"),
    ];
    for _ in 0..2 {
        assert_eq!(
            outcomes(&app, &sent)[0],
            (KeyService::Gemini, KeyOutcome::Failed),
            "trying again doesn't make it saved"
        );
    }
    assert_eq!(in_settings(&app, "omdb"), "made-up-omdb");
}

#[test]
fn no_key_is_logged_whether_it_saves_or_not() {
    let app = TestApp::new();
    std::fs::create_dir_all(app.app_dir().join("gemini.json")).unwrap();
    let logged = Logged::default();
    let guard = logged.start();
    let results = save(
        &app.handle(),
        &[
            key(KeyService::Omdb, "made-up-omdb"),
            key(KeyService::OpenSubtitles, "made-up and malformed"),
            key(KeyService::Gemini, "made-up-gemini"),
        ],
    );
    read(&app.handle(), &ALL);
    drop(guard);
    let text = logged.text();
    assert!(text.contains("saved an API key"), "{text}");
    assert!(text.contains("couldn't save an API key"), "{text}");
    assert!(!text.contains("made-up"), "{text}");
    assert!(!format!("{results:?}").contains("made-up"));
}
