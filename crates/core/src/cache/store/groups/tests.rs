// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

use super::*;
use crate::models::playlist::{Provider, ProviderType};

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

/// A channel with its name as its id, in `group`.
fn channel(name: &str, content_type: &str, group: &str) -> Channel {
    Channel {
        id: name.into(),
        name: name.into(),
        url: format!("http://panel.example/{name}"),
        group_title: group.into(),
        content_type: content_type.into(),
        ..Channel::default()
    }
}

/// Two providers that both have live News, and one with movies called News too.
fn store() -> CacheStore {
    let store = CacheStore::open_in_memory().unwrap();
    for id in ["p1", "p2"] {
        store.upsert_provider(&provider(id)).unwrap();
    }
    store.save_channels("p1", &first_list()).unwrap();
    store
        .save_channels("p2", &[channel("sky", "live", "News")])
        .unwrap();
    store
}

fn first_list() -> [Channel; 4] {
    [
        channel("bbc", "live", "News"),
        channel("cnn", "live", "News"),
        channel("espn", "live", "Sports"),
        channel("network", "movie", "News"),
    ]
}

fn choice(provider_id: &str, content_type: &str, name: &str, hidden: bool) -> GroupChoice {
    GroupChoice {
        provider_id: provider_id.into(),
        content_type: content_type.into(),
        name: name.into(),
        hidden,
    }
}

fn hide(store: &CacheStore, group: &str) {
    store
        .choose_groups(&[choice("p1", "live", group, true)])
        .unwrap();
}

fn ids(channels: Vec<Channel>) -> Vec<String> {
    channels.into_iter().map(|c| c.id).collect()
}

fn hidden(store: &CacheStore) -> Vec<(String, String, String)> {
    store
        .provider_groups()
        .unwrap()
        .into_iter()
        .filter(|g| g.hidden)
        .map(|g| (g.provider_id, g.content_type, g.name))
        .collect()
}

#[test]
fn a_hidden_groups_channels_leave_the_lists_of_its_provider_and_kind_only() {
    let store = store();
    hide(&store, "News");
    assert_eq!(
        ids(store.get_all_channels().unwrap()),
        ["espn", "network", "sky"]
    );
    assert_eq!(ids(store.get_live_channels().unwrap()), ["espn", "sky"]);

    store
        .choose_groups(&[choice("p1", "live", "News", false)])
        .unwrap();
    assert_eq!(
        ids(store.get_all_channels().unwrap()),
        ["bbc", "cnn", "espn", "network", "sky"]
    );
}

#[test]
fn a_favorite_shows_from_a_hidden_group_and_says_so() {
    let store = store();
    store.toggle_favorite("bbc").unwrap();
    store.toggle_favorite("espn").unwrap();
    let marked = |store: &CacheStore| {
        let live = store.get_live_channels().unwrap();
        live.into_iter()
            .map(|c| (c.id, c.group_hidden))
            .collect::<Vec<_>>()
    };
    assert!(marked(&store).iter().all(|(_, hidden)| !hidden));
    hide(&store, "News");
    assert_eq!(
        marked(&store),
        [
            ("bbc".into(), true),
            ("espn".into(), false),
            ("sky".into(), false)
        ]
    );
}

#[test]
fn a_hidden_channel_is_still_found_by_its_id_and_stays_through_a_refresh() {
    let store = store();
    hide(&store, "News");
    store.save_channels("p1", &first_list()).unwrap();
    assert_eq!(ids(store.get_live_channels().unwrap()), ["espn", "sky"]);
    assert!(store.get_channel_by_id("bbc").unwrap().is_some());
    assert_eq!(store.get_channels("p1").unwrap().len(), 4);
}

#[test]
fn the_groups_say_how_much_they_hold_and_which_are_hidden() {
    let store = store();
    let episode = |name: &str, show: Option<&str>| Channel {
        series_title: show.map(str::to_owned),
        ..channel(name, "series", "Drama")
    };
    store
        .save_channels(
            "p2",
            &[
                episode("Dark S01E01", Some("Dark")),
                episode("Dark S01E02", Some("Dark")),
                episode("Lost", None),
            ],
        )
        .unwrap();
    store
        .upsert_channel(DOWNLOADS_PROVIDER, &channel("kept", "movie", "Old"))
        .unwrap();
    hide(&store, "Sports");
    let group = |provider: &str, kind: &str, name: &str, channel_count, hidden| ProviderGroup {
        provider_id: provider.into(),
        content_type: kind.into(),
        name: name.into(),
        channel_count,
        hidden,
    };
    assert_eq!(
        store.provider_groups().unwrap(),
        [
            group("p1", "live", "News", 2, false),
            group("p1", "live", "Sports", 1, true),
            group("p1", "movie", "News", 1, false),
            group("p2", "series", "Drama", 2, false),
        ]
    );
}

#[test]
fn new_groups_are_hidden_only_while_the_provider_says_so() {
    let store = store();
    hide(&store, "Sports");
    assert!(store.providers_hiding_new_groups().unwrap().is_empty());
    store.set_hide_new_groups("p1", true).unwrap();
    assert_eq!(store.providers_hiding_new_groups().unwrap(), ["p1"]);
    let sports = ("p1".to_string(), "live".to_string(), "Sports".to_string());
    // The groups there now stay as they were.
    assert_eq!(hidden(&store), std::slice::from_ref(&sports));

    let mut list = first_list().to_vec();
    list.push(channel("fight", "live", "PPV"));
    store.save_channels("p1", &list).unwrap();
    store
        .save_channels("p2", &[channel("sky", "live", "PPV")])
        .unwrap();
    let ppv = ("p1".to_string(), "live".to_string(), "PPV".to_string());
    assert_eq!(hidden(&store), [ppv.clone(), sports.clone()]);

    // Refreshing the provider's own row keeps the choice, and one shown since
    // stays shown.
    store.upsert_provider(&provider("p1")).unwrap();
    store
        .choose_groups(&[choice("p1", "live", "PPV", false)])
        .unwrap();
    store.save_channels("p1", &list).unwrap();
    assert_eq!(hidden(&store), std::slice::from_ref(&sports));

    store.set_hide_new_groups("p1", false).unwrap();
    list.push(channel("cartoon", "live", "Kids"));
    store.save_channels("p1", &list).unwrap();
    assert_eq!(hidden(&store), [sports]);
}

#[test]
fn a_group_the_provider_lists_without_channels_is_not_new() {
    let store = store();
    let listed = [("live", "Events".to_string())];
    store
        .save_channels_keeping("p1", &first_list(), &[], &listed)
        .unwrap();
    store.set_hide_new_groups("p1", true).unwrap();
    let mut list = first_list().to_vec();
    list.push(channel("final", "live", "Events"));
    store
        .save_channels_keeping("p1", &list, &[], &listed)
        .unwrap();
    assert!(hidden(&store).is_empty());
}

#[test]
fn the_choices_go_with_the_provider() {
    let store = store();
    hide(&store, "News");
    store.set_hide_new_groups("p1", true).unwrap();
    store.remove_provider("p1").unwrap();
    store.upsert_provider(&provider("p1")).unwrap();
    store.save_channels("p1", &first_list()).unwrap();
    assert!(hidden(&store).is_empty());
    assert!(store.providers_hiding_new_groups().unwrap().is_empty());
}

#[test]
fn a_choice_changes_the_library_only_when_it_changes_something() {
    let store = store();
    let before = store.library_version();
    hide(&store, "News");
    let after = store.library_version();
    assert_ne!(after, before);
    hide(&store, "News");
    assert_eq!(store.library_version(), after);
}

#[test]
fn controllers_get_what_this_device_shows() {
    let store = store();
    store.toggle_favorite("bbc").unwrap();
    hide(&store, "News");
    let packed = store.library_rows().unwrap().pack().packed();
    let json = crate::remote::library::unpack(&packed, crate::remote::library::MAX_UNPACKED);
    let channels: Vec<Channel> = serde_json::from_slice(&json.unwrap()).unwrap();
    let got: Vec<_> = channels.iter().map(|c| (&*c.id, c.group_hidden)).collect();
    assert_eq!(
        got,
        [
            ("bbc", true),
            ("espn", false),
            ("network", false),
            ("sky", false)
        ]
    );
}

#[test]
fn the_history_finds_channels_of_hidden_groups() {
    let store = store();
    let episode = |name: &str, show: Option<&str>| Channel {
        series_title: show.map(str::to_owned),
        ..channel(name, "series", "Drama")
    };
    store
        .save_channels(
            "p2",
            &[
                Channel {
                    id: "network-2".into(),
                    ..channel("network", "movie", "Drama")
                },
                channel("Network Story", "movie", "Drama"),
                episode("Dark S01E01", Some("Dark")),
                episode("dark S01E02", None),
                episode("Darkness Falls", None),
                episode("Dark", None),
            ],
        )
        .unwrap();
    let found =
        |kind: &str, id: &str, title: &str| ids(store.history_channels(kind, id, title).unwrap());
    hide(&store, "News");
    assert_eq!(found("live", "bbc", "Another name"), ["bbc"]);
    assert_eq!(found("live", "gone", "BBC"), ["bbc"]);
    assert_eq!(found("movie", "gone", "network"), ["network", "network-2"]);
    assert_eq!(
        found("series", "gone", "Dark"),
        ["Dark", "Dark S01E01", "dark S01E02"]
    );
    assert!(found("recording", "bbc", "bbc").is_empty());
}
