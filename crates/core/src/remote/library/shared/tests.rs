// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

use super::*;
use crate::cache::store::CacheStore;
use crate::models::playlist::{Provider, ProviderType};

/// A store with one provider and `channels`.
fn store(channels: &[Channel]) -> CacheStore {
    let store = CacheStore::open_in_memory().unwrap();
    store
        .upsert_provider(&Provider {
            id: "p1".into(),
            name: "Home".into(),
            provider_type: ProviderType::Xtream,
            url: "http://panel.example:8080".into(),
            username: Some("user1".into()),
            password: Some("s3cret".into()),
            last_updated: None,
            channel_count: channels.len(),
            epg_url: Some("http://panel.example:8080/xmltv.php?password=s3cret".into()),
        })
        .unwrap();
    store.save_channels("p1", channels).unwrap();
    store
}

/// A channel with every field set, with a made-up login in its URLs.
fn full(id: &str, name: &str) -> Channel {
    Channel {
        id: id.into(),
        name: name.into(),
        url: format!("http://line.example/live/user1/s3cret/{id}.ts"),
        logo_url: Some("https://logos.other.tv/a.png".into()),
        group_title: "News".into(),
        tvg_id: Some("bbc.uk".into()),
        tvg_name: Some(String::new()),
        is_favorite: false,
        content_type: "series".into(),
        sources: vec![format!("http://backup.example/user1/s3cret/{id}.ts")],
        series_title: Some("Show".into()),
        season: Some(1),
        episode: Some(2),
        group_hidden: false,
    }
}

fn plain(id: &str, name: &str) -> Channel {
    Channel {
        id: id.into(),
        name: name.into(),
        url: format!("http://line.example/live/user1/s3cret/{id}.ts"),
        content_type: "live".into(),
        ..Channel::default()
    }
}

fn read(packed: &Packed) -> Vec<Channel> {
    serde_json::from_slice(&unpack(packed, MAX_UNPACKED).unwrap()).unwrap()
}

/// Enough channels for three parts. Those in the middle share one name, so
/// they reach over the end of a part.
fn many() -> Vec<Channel> {
    (0..2 * PART_ROWS + 7)
        .map(|i| {
            let name = match i {
                800..1_300 => "m".to_owned(),
                0..800 => format!("a{i:04}"),
                _ => format!("z{i:04}"),
            };
            plain(&format!("c{i}"), &name)
        })
        // Not saved in the order of their names.
        .rev()
        .collect()
}

/// The library as it's kept after `store`'s favorites changed.
fn updated(library: &mut SharedLibrary, store: &CacheStore) -> bool {
    library.update(store.library_version(), store.favorites().unwrap())
}

#[test]
fn a_whole_library_reads_as_the_channel_list_shows_it() {
    let store = store(&many());
    store.toggle_favorite("c3").unwrap();
    let shown: Vec<Channel> = store
        .get_all_channels()
        .unwrap()
        .into_iter()
        .map(|channel| Channel {
            url: String::new(),
            ..channel
        })
        .collect();
    let library = store.library_rows().unwrap().pack();
    assert_eq!(library.parts.len(), 3);
    assert_eq!(read(&library.packed()), shown);
}

#[test]
fn a_channel_keeps_all_but_its_urls() {
    let odd = Channel {
        name: "\"Quoted\" \\ caf\u{e9}".into(),
        ..full("x", "")
    };
    let library = store(std::slice::from_ref(&odd))
        .library_rows()
        .unwrap()
        .pack();
    let expected = Channel {
        url: String::new(),
        sources: vec![String::new()],
        ..odd
    };
    assert_eq!(read(&library.packed()), [expected]);
}

#[test]
fn no_login_stream_or_provider_logo_is_in_the_answer() {
    let logos = [
        ("own", Some("https://logos.other.tv/a.png"), true),
        ("server", Some("http://panel.example:8080/a.png"), false),
        ("stream", Some("http://img.line.example/a.png"), false),
        ("source", Some("http://backup.example/a.png"), false),
        (
            "token",
            Some("https://logos.other.tv/a.png?token=s3cret"),
            false,
        ),
        ("part", Some("https://logos.other.tv/a.png#s3cret"), false),
        (
            "login",
            Some("https://user1:s3cret@logos.other.tv/a.png"),
            false,
        ),
        ("data", Some("data:image/png;base64,AAAA"), false),
        ("none", None, false),
    ];
    let channels: Vec<Channel> = logos
        .iter()
        .map(|(id, logo, _)| Channel {
            logo_url: logo.map(str::to_owned),
            ..full(id, id)
        })
        .collect();
    let library = store(&channels).library_rows().unwrap().pack();
    let json = String::from_utf8(unpack(&library.packed(), MAX_UNPACKED).unwrap()).unwrap();
    // By their names, so a failure doesn't print what must stay out.
    for (what, text) in [
        ("the username", "user1"),
        ("the password", "s3cret"),
        ("a stream's site", "line.example"),
        ("the server", "panel.example"),
        ("a source's site", "backup.example"),
    ] {
        assert!(!json.contains(text), "{what} is in the answer");
    }
    let shown = read(&library.packed());
    for (id, logo, goes) in logos {
        let channel = shown.iter().find(|c| c.id == id).unwrap();
        assert_eq!(channel.logo_url.as_deref(), logo.filter(|_| goes), "{id}");
    }
    assert!(!library.sites().shareable("http://img.line.example/a.png"));
}

#[test]
fn what_a_channel_lacks_is_left_out() {
    let library = store(&[plain("a", "A")]).library_rows().unwrap().pack();
    assert_eq!(
        unpack(&library.packed(), MAX_UNPACKED).unwrap(),
        br#"[{"id":"a","isFavorite":false,"name":"A","url":"","groupTitle":"","contentType":"live"}]"#
    );
    let empty = store(&[]).library_rows().unwrap().pack();
    assert_eq!(unpack(&empty.packed(), MAX_UNPACKED).unwrap(), b"[]");
}

#[test]
fn each_other_source_goes_out_once() {
    let sources = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let twice = sources(&["http://a/1", "http://b/1", "http://b/1", "http://c/1"]);
    assert_eq!(other_sources("http://a/1", &twice), 2);
    assert_eq!(other_sources("http://d/1", &twice), 3);
    assert_eq!(other_sources("http://a/1", &[]), 0);
}

#[test]
fn a_favorite_changes_in_the_kept_copy() {
    let store = store(&many());
    let mut library = store.library_rows().unwrap().pack();
    // The first and last channel, both ends of a part, and channels with the
    // name that's in two parts.
    for id in ["c0", "c2006", "c999", "c1000", "c1299", "c800", "c1500"] {
        for favorite in [true, false, true] {
            assert_eq!(store.toggle_favorite(id).unwrap(), favorite);
            assert!(updated(&mut library, &store), "{id}");
            let again = store.library_rows().unwrap().pack();
            assert!(read(&library.packed()) == read(&again.packed()), "{id}");
            assert_eq!(library.favorites, again.favorites);
        }
    }
}

#[test]
fn several_favorites_change_at_once() {
    let store = store(&many());
    let mut library = store.library_rows().unwrap().pack();
    let toggle = |ids: &[&str]| {
        for id in ids {
            store.toggle_favorite(id).unwrap();
        }
    };
    toggle(&["c1", "c1200"]);
    assert!(updated(&mut library, &store));
    toggle(&["c1", "c1200", "c2000"]);
    assert!(updated(&mut library, &store));
    let again = store.library_rows().unwrap().pack();
    assert!(read(&library.packed()) == read(&again.packed()));
    // For more than there are parts, reading it again is quicker.
    toggle(&["c1", "c2", "c3", "c4"]);
    assert!(!updated(&mut library, &store));
}

#[test]
fn an_answer_on_its_way_out_stays_as_it_was() {
    let store = store(&[plain("a", "A")]);
    let mut library = store.library_rows().unwrap().pack();
    let sending = library.packed();
    assert!(updated(&mut library, &store));
    assert!(Arc::ptr_eq(&sending, &library.packed()), "nothing changed");
    store.toggle_favorite("a").unwrap();
    assert!(updated(&mut library, &store));
    assert!(!read(&sending)[0].is_favorite);
    assert!(read(&library.packed())[0].is_favorite);
}

#[test]
fn a_favorite_the_copy_lacks_has_it_read_again() {
    let store = store(&[plain("a", "A"), plain("b", "B")]);
    let mut library = store.library_rows().unwrap().pack();
    let favorites = HashMap::from([("gone".to_owned(), "A".to_owned())]);
    assert!(!library.update(store.library_version(), favorites));
}

#[test]
fn an_id_with_quotes_is_still_found() {
    let odd = "x\",\"isFavorite\":false,\"\\";
    let store = store(&[plain("x", "A"), plain(odd, "A")]);
    let mut library = store.library_rows().unwrap().pack();
    store.toggle_favorite(odd).unwrap();
    assert!(updated(&mut library, &store));
    let marks: Vec<(String, bool)> = read(&library.packed())
        .into_iter()
        .map(|c| (c.id, c.is_favorite))
        .collect();
    assert_eq!(marks, [("x".into(), false), (odd.into(), true)]);
}

#[test]
fn an_update_takes_no_room_to_grow() {
    let store = store(&many());
    let mut library = store.library_rows().unwrap().pack();
    store.toggle_favorite("c5").unwrap();
    assert!(updated(&mut library, &store));
    assert!(library.packed.capacity() < library.packed.len() + PART_ROWS);
}

#[test]
fn episodes_keep_their_order() {
    let series = Channel {
        url: format!("{SERIES_URL}42"),
        ..plain("show", "Show")
    };
    let packed = pack_channels(
        &[full("e2", "Z"), full("e1", "A"), series],
        &ProviderSites::default(),
    );
    let read = read(&packed);
    let ids: Vec<&str> = read.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ids, ["e2", "e1", "show"]);
    let urls: Vec<&str> = read.iter().map(|c| c.url.as_str()).collect();
    assert_eq!(urls, ["", "", SERIES_URL]);
}
