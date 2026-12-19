// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

use super::*;
use crate::models::channel::Channel;
use crate::models::playlist::{Provider, ProviderType};
use crate::remote::library::{unpack, MAX_UNPACKED};
use crate::remote::transfer::merge::Plan;

fn provider(id: &str) -> Provider {
    Provider {
        id: id.into(),
        name: id.into(),
        provider_type: ProviderType::M3u,
        url: "http://panel.example/list.m3u".into(),
        username: None,
        password: None,
        last_updated: None,
        channel_count: 1,
        epg_url: None,
    }
}

fn channel(id: &str, name: &str) -> Channel {
    Channel {
        id: id.into(),
        name: name.into(),
        url: "http://panel.example/1.ts".into(),
        content_type: "live".into(),
        ..Channel::default()
    }
}

fn store() -> CacheStore {
    let store = CacheStore::open_in_memory().unwrap();
    store.upsert_provider(&provider("p1")).unwrap();
    store
        .save_channels("p1", &[channel("a", "A"), channel("b", "B")])
        .unwrap();
    store
}

#[test]
fn the_version_changes_with_every_provider_and_channel() {
    let store = store();
    let mut version = store.library_version();
    let mut changed = |what: &str| {
        assert_ne!(store.library_version(), version, "{what}");
        version = store.library_version();
    };
    store.upsert_provider(&provider("p2")).unwrap();
    changed("a provider added");
    store.save_channels("p2", &[channel("c", "C")]).unwrap();
    changed("its channels");
    store.save_channels("p2", &[channel("c", "C2")]).unwrap();
    changed("a refresh");
    store
        .update_provider_credentials("p2", "New name", "http://other.example", None, None)
        .unwrap();
    changed("a provider renamed");
    store
        .set_provider_epg_url("p2", Some("http://guide.example"))
        .unwrap();
    changed("a guide address");
    store
        .upsert_channel("__downloads__", &channel("e", "E"))
        .unwrap();
    changed("a download's episode");
    store.remove_provider("p2").unwrap();
    changed("a provider removed");
}

#[test]
fn removing_a_provider_counts_its_channels_too() {
    let store = store();
    let version = store.library_version();
    store.remove_provider("p1").unwrap();
    // The provider and its two channels.
    assert_eq!(store.library_version(), version + 3);
}

#[test]
fn the_version_stays_for_what_a_kept_copy_doesnt_hold() {
    let store = store();
    let version = store.library_version();
    store.toggle_favorite("a").unwrap();
    let plan = Plan {
        favorites: std::iter::once("b".to_owned()).collect(),
        ..Plan::default()
    };
    assert_eq!(store.apply_transfer(&plan).unwrap().favorites.added, 1);
    store.record_play_start("a", "A", None, "live").unwrap();
    store.clear_watch_history().unwrap();
    store.pin_group("p1", "live", "News", 0).unwrap();
    assert_eq!(store.library_version(), version);
    // The favorites are what says so instead.
    let mut favorites: Vec<_> = store.favorites().unwrap().into_iter().collect();
    favorites.sort();
    assert_eq!(
        favorites,
        [("a".into(), "A".into()), ("b".into(), "B".into())]
    );
}

#[test]
fn the_rows_know_the_version_they_are_from() {
    let store = store();
    let rows = store.library_rows().unwrap();
    assert_eq!(rows.version, store.library_version());
    assert!(!rows.sites.shareable("http://logos.panel.example/a.png"));
}

#[test]
fn only_a_series_gets_a_show_from_its_name() {
    let store = store();
    let movie = Channel {
        content_type: "movie".into(),
        ..channel("m", "Best of S02E05")
    };
    store.save_channels("p1", &[movie]).unwrap();
    let packed = store.library_rows().unwrap().pack().packed();
    let json = unpack(&packed, MAX_UNPACKED).unwrap();
    let read: Vec<Channel> = serde_json::from_slice(&json).unwrap();
    assert_eq!((&read[0].series_title, read[0].season), (&None, None));
}

#[test]
fn a_series_saved_without_its_numbers_gets_them_from_its_name() {
    let store = store();
    let named = Channel {
        content_type: "series".into(),
        ..channel("e", "The Show S02E05")
    };
    let known = Channel {
        series_title: Some("Other".into()),
        season: Some(1),
        episode: Some(1),
        ..named.clone()
    };
    for (saved, expected) in [(named, ("The Show", 2, 5)), (known, ("Other", 1, 1))] {
        store.save_channels("p1", &[saved]).unwrap();
        let packed = store.library_rows().unwrap().pack().packed();
        let json = unpack(&packed, MAX_UNPACKED).unwrap();
        let read: Vec<Channel> = serde_json::from_slice(&json).unwrap();
        assert_eq!(read[0].series_title.as_deref(), Some(expected.0));
        assert_eq!(
            (read[0].season, read[0].episode),
            (Some(expected.1), Some(expected.2))
        );
    }
}
