// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Providers, channels, the guide, watch history and channel groups.

use super::*;
use crate::test_support::Logged;
use mvp_core::http::test_server::{self, route};
use std::sync::Arc;

/// 12:00 UTC on 4 March 2026, when the first program in [`GUIDE`] starts.
const NOON: i64 = 1_772_625_600;
const HOUR: i64 = 3600;

/// Two programs on `news.test` and one on `film.test`, from noon to 15:00.
/// It runs out at [`GUIDE_RUNS_OUT`].
const GUIDE: &str = r#"<tv>
<programme start="20260304120000 +0000" stop="20260304130000 +0000" channel="news.test"><title>Noon News</title><desc>The day so far</desc><category>News</category></programme>
<programme start="20260304130000 +0000" stop="20260304140000 +0000" channel="news.test"><title>Weather</title></programme>
<programme start="20260304140000 +0000" stop="20260304150000 +0000" channel="film.test"><title>Evening News Film</title></programme>
</tv>"#;

/// When [`GUIDE`] runs out: 14:00, when `news.test`'s last program ends,
/// so that half of its two channels have no programs left.
const GUIDE_RUNS_OUT: i64 = NOON + 2 * HOUR;

/// What many Xtream panels send when they have no guide.
const GUIDE_WITHOUT_PROGRAMS: &str =
    r#"<tv><channel id="news.test"><display-name>News</display-name></channel></tv>"#;

const LOGIN_ACCEPTED: &str = r#"{"user_info":{"auth":1,"status":"Active"}}"#;
const LOGIN_REFUSED: &str = r#"{"user_info":{"auth":0,"status":"Banned"}}"#;

/// A playlist with one live channel per name, all in the News group, and a
/// guide address in the header when `guide` is given.
fn playlist(guide: Option<&str>, names: &[&str]) -> String {
    let mut text = match guide {
        Some(url) => format!("#EXTM3U x-tvg-url=\"{url}\"\n"),
        None => "#EXTM3U\n".to_string(),
    };
    for (i, name) in names.iter().enumerate() {
        text.push_str(&format!(
            "#EXTINF:-1 tvg-id=\"{name}.test\" group-title=\"News\",{name}\nhttp://example.test/live/{i}.ts\n"
        ));
    }
    text
}

/// An Xtream panel that takes any login, with one live channel and one series
/// of two episodes. It has no movies, so those requests get a 404.
fn xtream_panel() -> (String, std::sync::mpsc::Receiver<String>) {
    test_server::serve_routes(vec![
        route("action= ", "200 OK", LOGIN_ACCEPTED),
        route(
            "action=get_live_streams",
            "200 OK",
            r#"[{"name":"News One","stream_id":101,"epg_channel_id":"news.test","category_id":"1"}]"#,
        ),
        route(
            "action=get_live_categories",
            "200 OK",
            r#"[{"category_id":"3","category_name":"Sports"},{"category_id":"1","category_name":"News"}]"#,
        ),
        route(
            "action=get_series ",
            "200 OK",
            r#"[{"series_id":7,"name":"Show","category_id":"2"}]"#,
        ),
        route(
            "action=get_series_categories",
            "200 OK",
            r#"[{"category_id":"2","category_name":"Drama"}]"#,
        ),
        route(
            "action=get_series_info",
            "200 OK",
            r#"{"info":{"name":"The Show"},"episodes":{"1":[
                {"id":"9002","episode_num":2,"title":"Second"},
                {"id":"9001","episode_num":1,"title":"First"}]}}"#,
        ),
    ])
}

async fn group_order(app: &TestApp, content_type: &str) -> Vec<String> {
    get_group_order(app.state(), content_type.into())
        .await
        .unwrap()
}

/// A provider with no login, named after its id.
fn provider(id: &str, provider_type: ProviderType, url: &str) -> Provider {
    Provider {
        id: id.into(),
        name: format!("Provider {id}"),
        provider_type,
        url: url.into(),
        username: None,
        password: None,
        last_updated: None,
        channel_count: 0,
        epg_url: None,
    }
}

/// An Xtream provider with a login.
fn xtream_provider(id: &str, url: &str) -> Provider {
    Provider {
        username: Some("user".into()),
        password: Some("pass".into()),
        ..provider(id, ProviderType::Xtream, url)
    }
}

/// A live channel in the News group.
fn channel(id: &str, name: &str, url: &str) -> Channel {
    Channel {
        id: id.into(),
        name: name.into(),
        url: url.into(),
        group_title: "News".into(),
        content_type: "live".into(),
        ..Default::default()
    }
}

/// Saves `provider` and its channels straight to the cache.
fn add_provider(app: &TestApp, provider: &Provider, channels: &[Channel]) {
    let cache = cache(app);
    cache.upsert_provider(provider).unwrap();
    cache.save_channels(&provider.id, channels).unwrap();
}

/// The one saved provider. Fails the test if there are more or none.
async fn only_provider(app: &TestApp) -> Provider {
    let mut providers = get_providers(app.state()).await.unwrap();
    assert_eq!(providers.len(), 1, "{providers:?}");
    providers.remove(0)
}

/// The parts the app sends every saved channel in.
async fn channel_parts(app: &TestApp) -> Vec<Vec<Channel>> {
    let sent = Arc::new(Mutex::new(Vec::new()));
    let received = sent.clone();
    let parts = tauri::ipc::Channel::new(move |part| {
        received.lock().unwrap().push(part.deserialize().unwrap());
        Ok(())
    });
    let count = get_all_channels(app.state(), parts).await.unwrap();
    let parts: Vec<Vec<Channel>> = std::mem::take(&mut *sent.lock().unwrap());
    assert_eq!(parts.iter().map(Vec::len).sum::<usize>(), count);
    parts
}

/// Every saved channel, put together from its parts as the page does.
async fn all_channels(app: &TestApp) -> Vec<Channel> {
    channel_parts(app).await.concat()
}

/// The names of every saved channel, in the order the app lists them.
async fn channel_names(app: &TestApp) -> Vec<String> {
    let channels = all_channels(app).await;
    channels.into_iter().map(|ch| ch.name).collect()
}

/// The ids of the channels marked as favorites.
async fn favorite_ids(app: &TestApp) -> Vec<String> {
    let channels = all_channels(app).await;
    channels
        .into_iter()
        .filter(|ch| ch.is_favorite)
        .map(|ch| ch.id)
        .collect()
}

/// Loads the Xtream panel at `url` as "Panel", logging in as "user" with
/// `password`.
async fn load_panel(app: &TestApp, url: &str, password: &str) -> Result<Vec<Channel>, String> {
    load_xtream_provider(
        app.handle(),
        app.state(),
        "Panel".into(),
        url.into(),
        "user".into(),
        password.into(),
    )
    .await
}

/// Adds provider `p`, with a channel that [`GUIDE`] calls `news.test`, and
/// downloads the guide for it.
async fn add_provider_with_guide(app: &TestApp) {
    let guide_url = test_server::serve_once("200 OK", GUIDE);
    let news = Channel {
        tvg_id: Some("news.test".into()),
        logo_url: Some("http://example.test/news.png".into()),
        ..channel("p-news", "News One", "http://example.test/live/1.ts")
    };
    let with_guide = Provider {
        epg_url: Some(guide_url),
        ..provider("p", ProviderType::M3u, "http://example.test/list.m3u")
    };
    add_provider(app, &with_guide, &[news]);
    assert_eq!(
        refresh_epg(app.handle(), "p".into()).await,
        Ok(EpgRefresh {
            saved: 3,
            runs_out: Some(GUIDE_RUNS_OUT),
        })
    );
}

/// Checks that `provider` was last updated at a time from `since` to now. The
/// page uses that time to decide when to refresh the provider next.
fn assert_updated_since(provider: &Provider, since: chrono::DateTime<chrono::Utc>) {
    let saved = provider.last_updated.as_deref().unwrap_or_default();
    let updated =
        chrono::DateTime::parse_from_rfc3339(saved).unwrap_or_else(|e| panic!("{saved:?}: {e}"));
    assert!(since <= updated && updated <= chrono::Utc::now(), "{saved}");
}

/// Settings shows how much each provider has, counted from its own channels.
#[tokio::test]
async fn content_counts_are_each_providers_own() {
    let app = TestApp::new();
    let film = Channel {
        content_type: "movie".into(),
        ..channel("f1", "Sintel", "http://example.test/f1")
    };
    let home = provider("p1", ProviderType::M3u, "http://example.test/home.m3u");
    let work = provider("p2", ProviderType::M3u, "http://example.test/work.m3u");
    add_provider(
        &app,
        &home,
        &[channel("a", "News", "http://example.test/a"), film],
    );
    add_provider(
        &app,
        &work,
        &[channel("b", "Sport", "http://example.test/b")],
    );

    let counts = get_content_counts(app.state(), "p1".into()).await.unwrap();

    let expected = ContentCounts {
        live: 1,
        movies: 1,
        series: 0,
    };
    assert_eq!(counts, expected);
}

#[tokio::test]
async fn a_playlist_from_a_url_is_saved_with_its_guide_address() {
    let app = TestApp::new();
    let body = playlist(Some("http://example.test/guide.xml"), &["Alpha", "Beta"]);
    let url = test_server::serve_once("200 OK", body);
    let before = chrono::Utc::now();

    let channels = load_m3u_playlist(app.handle(), app.state(), "Home".into(), url.clone())
        .await
        .unwrap();

    let saved = only_provider(&app).await;
    assert!(saved.id.starts_with("m3u-"), "{}", saved.id);
    assert_eq!(saved.name, "Home");
    assert_eq!(saved.provider_type, ProviderType::M3u);
    assert_eq!(saved.url, url);
    assert_eq!(
        saved.epg_url.as_deref(),
        Some("http://example.test/guide.xml")
    );
    assert_eq!(saved.channel_count, 2);
    assert_updated_since(&saved, before);

    let ids: Vec<&str> = channels.iter().map(|ch| ch.id.as_str()).collect();
    let expected = [format!("{}-ch-0", saved.id), format!("{}-ch-1", saved.id)];
    assert_eq!(ids, expected);
    assert_eq!(all_channels(&app).await, channels);
}

#[tokio::test]
async fn a_playlist_that_fails_to_download_saves_nothing() {
    let app = TestApp::new();
    let url = test_server::serve_once("404 Not Found", "");

    let err = load_m3u_playlist(app.handle(), app.state(), "Home".into(), url)
        .await
        .unwrap_err();

    assert!(err.starts_with("Failed to load playlist:"), "{err}");
    assert!(get_providers(app.state()).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_playlist_file_is_saved_with_a_file_address_and_no_guide() {
    let app = TestApp::new();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("list.m3u");
    let body = playlist(Some("http://example.test/guide.xml"), &["Alpha"]);
    std::fs::write(&path, body).unwrap();
    let path = path.to_string_lossy().into_owned();

    let channels = load_m3u_file(app.handle(), app.state(), "Local".into(), path.clone())
        .await
        .unwrap();

    let saved = only_provider(&app).await;
    assert!(saved.id.starts_with("m3u-"), "{}", saved.id);
    assert_eq!(saved.name, "Local");
    assert_eq!(saved.url, format!("file://{path}"));
    assert_eq!(saved.epg_url, None);
    assert_eq!(saved.channel_count, 1);
    assert_eq!(channels.len(), 1);
    assert_eq!(channels[0].id, format!("{}-ch-0", saved.id));
    assert_eq!(channels[0].tvg_id.as_deref(), Some("Alpha.test"));
}

#[tokio::test]
async fn each_playlist_loaded_is_saved_as_a_provider_of_its_own() {
    let app = TestApp::new();
    let dir = tempfile::tempdir().unwrap();
    let lists = [
        ("first.m3u", &["Alpha", "Beta"][..]),
        ("second.m3u", &["Gamma"]),
    ];

    for (file, names) in lists {
        let path = dir.path().join(file);
        std::fs::write(&path, playlist(None, names)).unwrap();
        let path = path.to_string_lossy().into_owned();
        load_m3u_file(app.handle(), app.state(), file.into(), path)
            .await
            .unwrap();
    }

    let providers = get_providers(app.state()).await.unwrap();
    assert_eq!(providers.len(), 2, "{providers:?}");
    assert_ne!(providers[0].id, providers[1].id);
    assert_eq!(channel_names(&app).await, ["Alpha", "Beta", "Gamma"]);
}

#[tokio::test]
async fn a_file_that_is_not_a_playlist_is_rejected() {
    let app = TestApp::new();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.txt");
    std::fs::write(&path, "just some notes\n").unwrap();

    let err = load_m3u_file(
        app.handle(),
        app.state(),
        "Local".into(),
        path.to_string_lossy().into_owned(),
    )
    .await
    .unwrap_err();

    assert!(err.starts_with("Failed to parse playlist:"), "{err}");
    assert!(get_providers(app.state()).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_playlist_that_cannot_be_saved_is_an_error() {
    let app = TestApp::new();
    let db = cache_on_disk(&app);
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("list.m3u");
    std::fs::write(&file, playlist(None, &["Alpha"])).unwrap();
    let file = file.to_string_lossy().into_owned();
    let load_both = || async {
        let url = test_server::serve_once("200 OK", playlist(None, &["Alpha"]));
        let from_url = load_m3u_playlist(app.handle(), app.state(), "Home".into(), url).await;
        let from_file =
            load_m3u_file(app.handle(), app.state(), "Local".into(), file.clone()).await;
        (from_url.map(|_| ()), from_file.map(|_| ()))
    };
    let refused = || Err(SAVE_REFUSED.to_string());

    refuse_saves(&db, "providers");
    assert_eq!(load_both().await, (refused(), refused()));
    assert!(get_providers(app.state()).await.unwrap().is_empty());

    db.execute_batch("DROP TRIGGER refuse_providers").unwrap();
    refuse_saves(&db, "channels");
    assert_eq!(load_both().await, (refused(), refused()));
    assert!(channel_names(&app).await.is_empty());
}

#[tokio::test]
async fn an_xtream_panel_is_saved_with_its_login_and_guide_address() {
    let app = TestApp::new();
    let (url, _requests) = xtream_panel();
    let password = test_server::password();

    let channels = load_panel(&app, &url, &password).await.unwrap();

    let saved = only_provider(&app).await;
    assert!(saved.id.starts_with("xt-"), "{}", saved.id);
    assert_eq!(saved.provider_type, ProviderType::Xtream);
    assert_eq!(saved.username.as_deref(), Some("user"));
    assert_eq!(saved.password, Some(password.clone()));
    assert_eq!(
        saved.epg_url,
        Some(format!("{url}/xmltv.php?username=user&password={password}"))
    );
    assert_eq!(saved.channel_count, 2);

    let live = &channels[0];
    assert_eq!(live.id, format!("{}-live-101", saved.id));
    assert_eq!(live.url, format!("{url}/live/user/{password}/101.ts"));
    assert_eq!(live.group_title, "News");
    let series = &channels[1];
    assert_eq!(series.id, format!("{}-series-7", saved.id));
    assert_eq!(series.url, "xtream://series/7");
    // In the panel's order, with the category that has no channels yet too.
    assert_eq!(group_order(&app, "live").await, ["Sports", "News"]);
    assert_eq!(group_order(&app, "series").await, ["Drama"]);
}

#[tokio::test]
async fn a_panel_that_refuses_the_login_saves_nothing() {
    let app = TestApp::new();
    let url = test_server::serve_once("200 OK", LOGIN_REFUSED);

    // The panel turns every login away, so any password is wrong.
    let err = load_panel(&app, &url, &test_server::password())
        .await
        .unwrap_err();

    assert!(err.starts_with("Failed to connect:"), "{err}");
    assert!(get_providers(app.state()).await.unwrap().is_empty());
}

#[tokio::test]
async fn series_episodes_are_fetched_in_order_with_the_provider_prefix() {
    let app = TestApp::new();
    let (url, requests) = xtream_panel();
    let password = test_server::password();
    let channels = load_panel(&app, &url, &password).await.unwrap();
    let provider_id = only_provider(&app).await.id;
    let series_id = channels[1].id.clone();

    let episodes = get_xtream_series_episodes(app.state(), series_id)
        .await
        .unwrap();

    let ids: Vec<&str> = episodes.iter().map(|ep| ep.id.as_str()).collect();
    let expected = [
        format!("{provider_id}-xt-ep-7-s1-1"),
        format!("{provider_id}-xt-ep-7-s1-0"),
    ];
    assert_eq!(ids, expected);
    assert_eq!(episodes[0].name, "The Show S01E01 First");
    assert_eq!(
        episodes[0].url,
        format!("{url}/series/user/{password}/9001.mkv")
    );
    assert_eq!(episodes[0].group_title, "Drama");
    let asked_for_the_series = requests
        .try_iter()
        .any(|request| request.contains("action=get_series_info&series_id=7 "));
    assert!(asked_for_the_series);
}

#[tokio::test]
async fn loading_a_provider_logs_where_it_is_without_its_login() {
    let app = TestApp::new();
    let logged = Logged::default();
    let _logging = logged.start();
    let list = test_server::serve_once("200 OK", playlist(None, &["Alpha"]));
    let (panel, _requests) = xtream_panel();
    let password = test_server::password();
    // A playlist link from a panel carries the login in its query string. It
    // gets a value of its own so the playlist and the panel are checked separately.
    let list_login = format!("list-{}", std::process::id());

    let link = format!("{list}/get.php?username=user&password={list_login}");
    load_m3u_playlist(app.handle(), app.state(), "Home".into(), link)
        .await
        .unwrap();
    let channels = load_panel(&app, &panel, &password).await.unwrap();
    get_xtream_series_episodes(app.state(), channels[1].id.clone())
        .await
        .unwrap();

    let log = logged.text();
    assert!(log.contains(&format!("from {list}\n")), "{log}");
    assert!(log.contains(&format!("from {panel}\n")), "{log}");
    assert!(log.contains("fetched 2 episodes for series_id=7"), "{log}");
    // The panel has no movies, so the log names the lists that failed. The
    // password check below covers those lines too.
    assert!(log.contains("[Xtream] get_vod_streams failed: "), "{log}");
    assert!(
        log.contains("[Xtream] get_vod_categories failed: "),
        "{log}"
    );
    assert!(!log.contains(&list_login), "{log}");
    assert!(!log.contains(&password), "{log}");
}

#[tokio::test]
async fn episodes_are_only_fetched_for_xtream_series() {
    let app = TestApp::new();
    add_provider(
        &app,
        &provider("m3u", ProviderType::M3u, "http://example.test/list.m3u"),
        &[channel("m3u-ch-0", "Show", "xtream://series/7")],
    );
    add_provider(
        &app,
        &xtream_provider("xt", "http://example.test"),
        &[
            channel("xt-live", "News", "http://example.test/live/1.ts"),
            channel("xt-bad", "Broken", "xtream://series/seven"),
        ],
    );

    let episodes = |id: &str| get_xtream_series_episodes(app.state(), id.into());
    assert_eq!(
        episodes("missing").await,
        Err("Channel not found: missing".into())
    );
    assert_eq!(
        episodes("m3u-ch-0").await,
        Err("Not an Xtream provider".into())
    );
    assert_eq!(
        episodes("xt-live").await,
        Err("Invalid Xtream series URL".into())
    );
    let err = episodes("xt-bad").await.unwrap_err();
    assert!(err.starts_with("Invalid series ID:"), "{err}");
}

#[tokio::test]
async fn refreshing_a_file_provider_reads_the_file_again() {
    let app = TestApp::new();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("list.m3u");
    std::fs::write(&path, playlist(None, &["Alpha"])).unwrap();
    let path_text = path.to_string_lossy().into_owned();
    load_m3u_file(app.handle(), app.state(), "Local".into(), path_text)
        .await
        .unwrap();
    let id = only_provider(&app).await.id;
    std::fs::write(&path, playlist(None, &["Alpha", "Beta", "Gamma"])).unwrap();
    let before = chrono::Utc::now();
    let logged = Logged::default();
    let _logging = logged.start();

    refresh_provider(app.handle(), app.state(), id.clone())
        .await
        .unwrap();

    let refreshed = only_provider(&app).await;
    assert_eq!(refreshed.channel_count, 3);
    assert_updated_since(&refreshed, before);
    // Every list loaded, so no saved channels were kept in place of one.
    let log = logged.text();
    assert!(!log.contains("keeps its saved"), "{log}");
    let channels = all_channels(&app).await;
    let prefix = format!("{id}-ch-");
    assert_eq!(channels.len(), 3);
    assert!(channels.iter().all(|ch| ch.id.starts_with(&prefix)));
}

#[tokio::test]
async fn a_refresh_without_channels_keeps_the_saved_ones() {
    let app = TestApp::new();
    let (url, _requests) = test_server::serve_in_order(&[
        ("200 OK", &playlist(None, &["Alpha", "Beta"])),
        ("200 OK", "#EXTM3U\n"),
    ]);
    load_m3u_playlist(app.handle(), app.state(), "Home".into(), url)
        .await
        .unwrap();
    let saved = only_provider(&app).await;
    let favorite = all_channels(&app).await[0].id.clone();
    toggle_favorite(app.handle(), app.state(), favorite).await.unwrap();

    let err = refresh_provider(app.handle(), app.state(), saved.id.clone())
        .await
        .unwrap_err();
    assert!(err.contains("sent no channels"), "{err}");

    assert_eq!(channel_names(&app).await, ["Alpha", "Beta"]);
    assert!(all_channels(&app).await[0].is_favorite);
    // The refresh failed, so the card keeps the last one's time.
    assert_eq!(only_provider(&app).await.last_updated, saved.last_updated);
}

#[tokio::test]
async fn refreshing_a_url_provider_keeps_its_guide_address_unless_the_playlist_has_a_new_one() {
    let app = TestApp::new();
    let first = playlist(Some("http://example.test/old.xml"), &["Alpha"]);
    let second = playlist(Some("http://example.test/new.xml"), &["Alpha", "Beta"]);
    let third = playlist(None, &["Alpha", "Beta", "Gamma"]);
    let (url, _requests) =
        test_server::serve_in_order(&[("200 OK", &first), ("200 OK", &second), ("200 OK", &third)]);
    load_m3u_playlist(app.handle(), app.state(), "Home".into(), url)
        .await
        .unwrap();
    let id = only_provider(&app).await.id;

    refresh_provider(app.handle(), app.state(), id.clone())
        .await
        .unwrap();
    let saved = only_provider(&app).await;
    assert_eq!(
        saved.epg_url.as_deref(),
        Some("http://example.test/new.xml")
    );
    assert_eq!(saved.channel_count, 2);

    refresh_provider(app.handle(), app.state(), id)
        .await
        .unwrap();
    let saved = only_provider(&app).await;
    assert_eq!(
        saved.epg_url.as_deref(),
        Some("http://example.test/new.xml")
    );
    assert_eq!(saved.channel_count, 3);
    assert_eq!(channel_names(&app).await, ["Alpha", "Beta", "Gamma"]);
}

#[tokio::test]
async fn refreshing_an_xtream_provider_restores_its_guide_address() {
    let app = TestApp::new();
    let (url, _requests) = xtream_panel();
    load_panel(&app, &url, &test_server::password())
        .await
        .unwrap();
    let saved = only_provider(&app).await;
    set_epg_url(app.state(), saved.id.clone(), None)
        .await
        .unwrap();
    assert_eq!(only_provider(&app).await.epg_url, None);

    refresh_provider(app.handle(), app.state(), saved.id.clone())
        .await
        .unwrap();

    let refreshed = only_provider(&app).await;
    assert_eq!(refreshed.epg_url, saved.epg_url);
    assert_eq!(refreshed.channel_count, 2);
    assert_eq!(group_order(&app, "live").await, ["Sports", "News"]);
}

#[tokio::test]
async fn refreshing_an_xtream_provider_keeps_the_movies_its_panel_failed_to_list() {
    let app = TestApp::new();
    let (url, _requests) = xtream_panel();
    let mut channels = load_panel(&app, &url, &test_server::password())
        .await
        .unwrap();
    let id = only_provider(&app).await.id;
    // An earlier load listed a movie, and the panel now answers 404 for movies.
    let movie_id = format!("{id}-movie-5");
    channels.push(Channel {
        content_type: "movie".into(),
        ..channel(&movie_id, "Heat", "http://example.test/movie/5.mkv")
    });
    cache(&app).save_channels(&id, &channels).unwrap();
    toggle_favorite(app.handle(), app.state(), movie_id.clone())
        .await
        .unwrap();
    let logged = Logged::default();
    let _logging = logged.start();

    refresh_provider(app.handle(), app.state(), id.clone())
        .await
        .unwrap();

    let log = logged.text();
    let kept = format!("provider={id} keeps its saved movie channels");
    assert!(log.contains(&kept), "{log}");
    assert_eq!(channel_names(&app).await, ["Heat", "News One", "Show"]);
    assert_eq!(favorite_ids(&app).await, [movie_id]);
    assert_eq!(only_provider(&app).await.channel_count, 3);
}

/// A server that answers its one request with `body` once it's told to.
fn serve_when_told(body: String) -> (String, std::sync::mpsc::Sender<()>) {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/list.m3u", listener.local_addr().unwrap());
    let (tell, told) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let _ = stream.read(&mut [0; 4096]);
        told.recv().unwrap();
        let length = body.len();
        let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {length}\r\nConnection: close");
        stream.write_all(format!("{head}\r\n\r\n{body}").as_bytes()).unwrap();
    });
    (url, tell)
}

/// Add a playlist at `url` with one channel, without fetching it.
fn add_saved(app: &TestApp, url: &str) {
    let state = app.state();
    let cache = state.cache.lock().unwrap();
    let provider = Provider {
        id: "p".into(),
        name: "Home".into(),
        provider_type: ProviderType::M3u,
        url: url.into(),
        username: None,
        password: None,
        last_updated: None,
        channel_count: 0,
        epg_url: None,
    };
    cache.upsert_provider(&provider).unwrap();
}

#[tokio::test]
async fn a_new_name_given_during_a_refresh_stays() {
    let app = TestApp::new();
    let (url, tell) = serve_when_told(playlist(None, &["Alpha"]));
    add_saved(&app, &url);
    let rename = async {
        let (id, name) = ("p".into(), "Living room".into());
        update_provider(app.handle(), app.state(), id, name, url.clone(), None, None)
            .await
            .unwrap();
        tell.send(()).unwrap();
    };
    let (refreshed, ()) = tokio::join!(
        refresh_provider(app.handle(), app.state(), "p".into()),
        rename
    );
    refreshed.unwrap();
    let saved = only_provider(&app).await;
    assert_eq!((saved.name.as_str(), saved.channel_count), ("Living room", 1));
}

#[tokio::test]
async fn a_refresh_is_dropped_when_the_address_changes_meanwhile() {
    let app = TestApp::new();
    let (url, tell) = serve_when_told(playlist(None, &["Old"]));
    add_saved(&app, &url);
    let change = async {
        let (id, name, new) = ("p".into(), "Home".into(), "http://new.test/list.m3u".into());
        update_provider(app.handle(), app.state(), id, name, new, None, None)
            .await
            .unwrap();
        tell.send(()).unwrap();
    };
    let (refreshed, ()) = tokio::join!(
        refresh_provider(app.handle(), app.state(), "p".into()),
        change
    );
    refreshed.unwrap();
    let saved = only_provider(&app).await;
    assert_eq!(saved.url, "http://new.test/list.m3u");
    assert_eq!((saved.channel_count, saved.last_updated), (0, None));
}

#[tokio::test]
async fn refreshing_a_missing_provider_is_an_error() {
    let app = TestApp::new();
    assert_eq!(
        refresh_provider(app.handle(), app.state(), "gone".into()).await,
        Err("Provider not found: gone".into())
    );
}

#[tokio::test]
async fn a_failed_refresh_keeps_the_saved_channels() {
    let app = TestApp::new();
    let dir = tempfile::tempdir().unwrap();
    let missing_file = format!("file://{}", dir.path().join("gone.m3u").display());
    let failures = [
        (
            provider("file", ProviderType::M3u, &missing_file),
            "Failed to parse file:",
        ),
        (
            provider(
                "url",
                ProviderType::M3u,
                &test_server::serve_once("500 Internal Server Error", ""),
            ),
            "Failed to fetch:",
        ),
        (
            xtream_provider("xt", &test_server::serve_once("200 OK", LOGIN_REFUSED)),
            "Failed to connect:",
        ),
    ];

    for (source, expected) in failures {
        let kept = channel(
            &format!("{}-ch-0", source.id),
            "Kept",
            "http://example.test/1.ts",
        );
        add_provider(&app, &source, &[kept]);

        let err = refresh_provider(app.handle(), app.state(), source.id.clone())
            .await
            .unwrap_err();

        assert!(err.starts_with(expected), "{}: {err}", source.id);
        let saved = cache(&app).get_channels(&source.id).unwrap();
        assert_eq!(saved.len(), 1);
    }
}

#[tokio::test]
async fn updating_a_provider_changes_its_name_address_and_login() {
    let app = TestApp::new();
    add_provider(&app, &xtream_provider("xt", "http://example.test/old"), &[]);

    update_provider(
        app.handle(),
        app.state(),
        "xt".into(),
        "Renamed".into(),
        "http://example.test/new".into(),
        Some("other".into()),
        None,
    )
    .await
    .unwrap();

    let saved = only_provider(&app).await;
    assert_eq!(saved.name, "Renamed");
    assert_eq!(saved.url, "http://example.test/new");
    assert_eq!(saved.username.as_deref(), Some("other"));
    assert_eq!(saved.password, None);
}

#[tokio::test]
async fn removing_a_provider_removes_its_channels() {
    let app = TestApp::new();
    let one = provider("one", ProviderType::M3u, "http://example.test/1.m3u");
    let two = provider("two", ProviderType::M3u, "http://example.test/2.m3u");
    add_provider(
        &app,
        &one,
        &[channel("one-ch-0", "Alpha", "http://example.test/a")],
    );
    add_provider(
        &app,
        &two,
        &[channel("two-ch-0", "Beta", "http://example.test/b")],
    );

    remove_provider(app.handle(), app.state(), "one".into())
        .await
        .unwrap();

    assert_eq!(only_provider(&app).await.id, "two");
    assert_eq!(channel_names(&app).await, ["Beta"]);
}

#[tokio::test]
async fn a_favorite_toggles_on_and_off() {
    let app = TestApp::new();
    let list = provider("p", ProviderType::M3u, "http://example.test/list.m3u");
    let channels = [
        channel("p-ch-0", "Alpha", "http://example.test/a"),
        channel("p-ch-1", "Beta", "http://example.test/b"),
    ];
    add_provider(&app, &list, &channels);

    assert_eq!(
        toggle_favorite(app.handle(), app.state(), "p-ch-1".into()).await,
        Ok(true)
    );
    assert_eq!(favorite_ids(&app).await, ["p-ch-1"]);
    assert_eq!(
        toggle_favorite(app.handle(), app.state(), "p-ch-1".into()).await,
        Ok(false)
    );
    assert!(favorite_ids(&app).await.is_empty());
    assert!(toggle_favorite(app.handle(), app.state(), "missing".into())
        .await
        .is_err());
}

#[tokio::test]
async fn a_downloaded_guide_is_read_back_by_channel_and_time() {
    let app = TestApp::new();
    add_provider_with_guide(&app).await;

    let news = get_epg_programmes(app.state(), "news.test".into(), NOON, NOON + 2 * HOUR)
        .await
        .unwrap();
    let titles: Vec<&str> = news.iter().map(|p| p.title.as_str()).collect();
    assert_eq!(titles, ["Noon News", "Weather"]);
    assert_eq!(news[0].channel_id, "news.test");
    assert_eq!(news[0].description.as_deref(), Some("The day so far"));
    assert_eq!(news[0].category.as_deref(), Some("News"));
    assert_eq!((news[0].start_time, news[0].end_time), (NOON, NOON + HOUR));
    assert_eq!(news[1].description, None);

    let later = get_epg_programmes(
        app.state(),
        "news.test".into(),
        NOON + HOUR,
        NOON + 2 * HOUR,
    )
    .await
    .unwrap();
    assert_eq!(later.len(), 1);
    assert_eq!(later[0].title, "Weather");
}

#[tokio::test]
async fn the_guide_for_all_channels_is_sorted_by_channel_and_time() {
    let app = TestApp::new();
    add_provider_with_guide(&app).await;

    let all = get_epg_for_live_channels(app.state(), NOON, NOON + 3 * HOUR, None)
        .await
        .unwrap();
    let shown: Vec<(&str, &str)> = all
        .iter()
        .map(|p| (p.channel_id.as_str(), p.title.as_str()))
        .collect();
    assert_eq!(
        shown,
        [
            ("film.test", "Evening News Film"),
            ("news.test", "Noon News"),
            ("news.test", "Weather"),
        ]
    );

    let last_hour = get_epg_for_live_channels(app.state(), NOON + 2 * HOUR, NOON + 3 * HOUR, None)
        .await
        .unwrap();
    assert_eq!(last_hour.len(), 1);
    assert_eq!(last_hour[0].title, "Evening News Film");
    assert_eq!(last_hour[0].category, None);
}

#[tokio::test]
async fn the_guide_for_chosen_channels_leaves_the_others_out() {
    let app = TestApp::new();
    add_provider_with_guide(&app).await;

    let news = get_epg_for_live_channels(
        app.state(),
        NOON,
        NOON + 3 * HOUR,
        Some(vec!["news.test".into(), "missing.test".into()]),
    )
    .await
    .unwrap();
    let shown: Vec<(&str, &str)> = news
        .iter()
        .map(|p| (p.channel_id.as_str(), p.title.as_str()))
        .collect();
    assert_eq!(
        shown,
        [("news.test", "Noon News"), ("news.test", "Weather")]
    );
}

#[tokio::test]
async fn a_guide_search_names_the_channel_and_skips_what_has_ended() {
    let app = TestApp::new();
    add_provider_with_guide(&app).await;

    let found = search_epg_programmes(app.state(), "news".into(), NOON)
        .await
        .unwrap();
    // The film's guide channel isn't in the list, so nothing could play it.
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].title, "Noon News");
    assert_eq!(found[0].channel_name, "News One");
    assert_eq!(
        found[0].channel_logo_url.as_deref(),
        Some("http://example.test/news.png")
    );
    assert_eq!(found[0].description.as_deref(), Some("The day so far"));
    assert_eq!(
        (found[0].start_time, found[0].end_time),
        (NOON, NOON + HOUR)
    );

    let after_noon_news = search_epg_programmes(app.state(), "news".into(), NOON + HOUR)
        .await
        .unwrap();
    assert!(after_noon_news.is_empty());

    let blank = search_epg_programmes(app.state(), "  ".into(), NOON)
        .await
        .unwrap();
    assert!(blank.is_empty());
}

#[tokio::test]
async fn a_guide_without_programs_keeps_the_saved_one() {
    let app = TestApp::new();
    let (guide_url, _requests) =
        test_server::serve_in_order(&[("200 OK", GUIDE), ("200 OK", GUIDE_WITHOUT_PROGRAMS)]);
    let with_guide = Provider {
        epg_url: Some(guide_url),
        ..provider("p", ProviderType::M3u, "http://example.test/list.m3u")
    };
    add_provider(&app, &with_guide, &[]);
    assert_eq!(
        refresh_epg(app.handle(), "p".into()).await,
        Ok(EpgRefresh {
            saved: 3,
            runs_out: Some(GUIDE_RUNS_OUT),
        })
    );

    // The kept guide still runs out when it did.
    assert_eq!(
        refresh_epg(app.handle(), "p".into()).await,
        Ok(EpgRefresh {
            saved: 0,
            runs_out: Some(GUIDE_RUNS_OUT),
        })
    );

    let kept = get_epg_for_live_channels(app.state(), NOON, NOON + 3 * HOUR, None)
        .await
        .unwrap();
    assert_eq!(kept.len(), 3);
}

#[tokio::test]
async fn a_provider_without_a_guide_has_none_to_run_out() {
    let app = TestApp::new();
    let without_programs = Provider {
        epg_url: Some(test_server::serve_once("200 OK", GUIDE_WITHOUT_PROGRAMS)),
        ..provider("p", ProviderType::M3u, "http://example.test/list.m3u")
    };
    add_provider(&app, &without_programs, &[]);

    assert_eq!(
        refresh_epg(app.handle(), "p".into()).await,
        Ok(EpgRefresh {
            saved: 0,
            runs_out: None,
        })
    );
}

#[tokio::test]
async fn a_guide_that_fails_to_download_is_an_error() {
    let app = TestApp::new();
    let with_guide = Provider {
        epg_url: Some(test_server::serve_once("500 Internal Server Error", "")),
        ..provider("p", ProviderType::M3u, "http://example.test/list.m3u")
    };
    add_provider(&app, &with_guide, &[]);

    let err = refresh_epg(app.handle(), "p".into()).await.unwrap_err();

    assert!(err.starts_with("Failed to fetch EPG:"), "{err}");
}

#[tokio::test]
async fn a_guide_needs_a_guide_address() {
    let app = TestApp::new();
    add_provider(
        &app,
        &provider("p", ProviderType::M3u, "http://example.test/list.m3u"),
        &[],
    );
    let missing = Err("No EPG URL configured for this provider".to_string());

    assert_eq!(refresh_epg(app.handle(), "p".into()).await, missing);
    assert_eq!(refresh_epg(app.handle(), "unknown".into()).await, missing);
}

#[tokio::test]
async fn the_guide_address_is_derived_for_xtream_and_stored_for_m3u() {
    let app = TestApp::new();
    add_provider(
        &app,
        &xtream_provider("xt", "http://example.test:8080/"),
        &[],
    );
    let m3u = Provider {
        epg_url: Some("http://example.test/guide.xml".into()),
        ..provider("m3u", ProviderType::M3u, "http://example.test/list.m3u")
    };
    add_provider(&app, &m3u, &[]);

    assert_eq!(
        detect_epg_url(app.state(), "xt".into()).await,
        Ok(Some(
            "http://example.test:8080/xmltv.php?username=user&password=pass".into()
        ))
    );
    assert_eq!(
        detect_epg_url(app.state(), "m3u".into()).await,
        Ok(Some("http://example.test/guide.xml".into()))
    );
    assert_eq!(
        detect_epg_url(app.state(), "unknown".into()).await,
        Ok(None)
    );

    set_epg_url(app.state(), "m3u".into(), None).await.unwrap();
    assert_eq!(detect_epg_url(app.state(), "m3u".into()).await, Ok(None));
}

#[tokio::test]
async fn playing_counts_plays_and_adds_up_the_time_watched() {
    let app = TestApp::new();
    let logo = Some("http://example.test/logo.png".to_string());
    for _ in 0..2 {
        record_play_start(
            app.handle(),
            app.state(),
            "ch-1".into(),
            "News One".into(),
            logo.clone(),
            "live".into(),
        )
        .await
        .unwrap();
    }
    record_play_end(app.handle(), app.state(), "ch-1".into(), 30)
        .await
        .unwrap();
    record_play_end(app.handle(), app.state(), "ch-1".into(), 15)
        .await
        .unwrap();
    // A negative length, as from a clock that went backwards, adds nothing.
    record_play_end(app.handle(), app.state(), "ch-1".into(), -10)
        .await
        .unwrap();

    let history = get_watch_history(app.state(), 10, None).await.unwrap();
    assert_eq!(history.len(), 1);
    let entry = &history[0];
    assert_eq!(entry.channel_id, "ch-1");
    assert_eq!(entry.channel_name, "News One");
    assert_eq!(entry.channel_logo, logo);
    assert_eq!(entry.content_type, "live");
    assert_eq!(entry.play_count, 2);
    assert_eq!(entry.total_duration_seconds, 45);
    assert!(entry.first_watched_at <= entry.last_watched_at);
    assert_eq!(entry.series_title, None);
}

/// Plays a live channel, a movie and two episodes of one show.
async fn play_one_of_each(app: &TestApp) {
    for (id, name, content_type) in [
        ("live-1", "News One", "live"),
        ("movie-1", "A Film", "movie"),
        ("ep-1", "Show S01E01", "series"),
        ("ep-2", "Show S01E02", "series"),
    ] {
        record_play_start(
            app.handle(),
            app.state(),
            id.into(),
            name.into(),
            None,
            content_type.into(),
        )
        .await
        .unwrap();
    }
}

/// The ids in the history, sorted, since plays in the same second have no
/// set order.
async fn history_ids(app: &TestApp, content_type: Option<&str>) -> Vec<String> {
    let history = get_watch_history(app.state(), 10, content_type.map(String::from))
        .await
        .unwrap();
    let mut ids: Vec<String> = history.into_iter().map(|e| e.channel_id).collect();
    ids.sort();
    ids
}

#[tokio::test]
async fn history_can_be_limited_and_filtered_by_type() {
    let app = TestApp::new();
    play_one_of_each(&app).await;

    assert_eq!(history_ids(&app, Some("movie")).await, ["movie-1"]);
    assert_eq!(history_ids(&app, Some("series")).await, ["ep-1", "ep-2"]);
    let limited = get_watch_history(app.state(), 2, None).await.unwrap();
    assert_eq!(limited.len(), 2);
    let negative = get_watch_history(app.state(), -5, None).await.unwrap();
    assert!(negative.is_empty());
}

#[tokio::test]
async fn series_history_is_grouped_and_deleted_by_show() {
    let app = TestApp::new();
    play_one_of_each(&app).await;
    record_play_start(
        app.handle(),
        app.state(),
        "other-1".into(),
        "Other S02E05".into(),
        None,
        "series".into(),
    )
    .await
    .unwrap();

    let series = get_watch_history(app.state(), 10, Some("series".into()))
        .await
        .unwrap();
    let show_of = |id: &str| {
        let entry = series.iter().find(|e| e.channel_id == id).unwrap();
        entry.series_title.clone()
    };
    assert_eq!(show_of("ep-1").as_deref(), Some("Show"));
    assert_eq!(show_of("other-1").as_deref(), Some("Other"));

    delete_history_series(app.handle(), app.state(), "Show".into())
        .await
        .unwrap();

    assert_eq!(history_ids(&app, Some("series")).await, ["other-1"]);
    assert_eq!(history_ids(&app, None).await.len(), 3);
}

#[tokio::test]
async fn history_is_cleared_by_entry_by_type_or_all_at_once() {
    let app = TestApp::new();
    play_one_of_each(&app).await;
    save_playback_position(app.state(), "movie:A Film".into(), 60.0, 600.0)
        .await
        .unwrap();
    let position = || get_playback_position(app.state(), "movie:A Film".into());

    delete_history_entry(app.handle(), app.state(), "live-1".into())
        .await
        .unwrap();
    assert_eq!(history_ids(&app, None).await, ["ep-1", "ep-2", "movie-1"]);

    clear_watch_history_of_type(app.handle(), app.state(), "series".into())
        .await
        .unwrap();
    assert_eq!(history_ids(&app, None).await, ["movie-1"]);
    assert!(position().await.unwrap().is_some());

    clear_watch_history(app.handle(), app.state()).await.unwrap();
    assert!(history_ids(&app, None).await.is_empty());
    assert_eq!(position().await, Ok(None));
}

#[tokio::test]
async fn a_playback_position_is_saved_replaced_and_deleted() {
    let app = TestApp::new();
    let key = || "series:Show:1:2".to_string();
    assert_eq!(get_playback_position(app.state(), key()).await, Ok(None));

    save_playback_position(app.state(), key(), 30.0, 1200.0)
        .await
        .unwrap();
    save_playback_position(app.state(), key(), 95.5, 1200.0)
        .await
        .unwrap();

    let saved = get_playback_position(app.state(), key())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved.content_key, key());
    assert_eq!(saved.position_seconds, 95.5);
    assert_eq!(saved.duration_seconds, 1200.0);

    delete_playback_position(app.state(), key()).await.unwrap();
    assert_eq!(get_playback_position(app.state(), key()).await, Ok(None));
}

/// Puts the live group `group` of provider `p` under `category` at `order`.
async fn place_group(app: &TestApp, group: &str, category: Option<&str>, order: i64) {
    update_group_hierarchy_entry(
        app.state(),
        "p".into(),
        "live".into(),
        group.into(),
        category.map(String::from),
        order,
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn groups_are_placed_and_reordered_by_hand() {
    let app = TestApp::new();
    place_group(&app, "News", Some("Info"), 10).await;
    place_group(&app, "Sport", None, 20).await;

    reorder_group_hierarchy_entry(app.state(), "p".into(), "live".into(), "Sport".into(), 5)
        .await
        .unwrap();

    let expected = [
        ("Sport".to_string(), None, 5),
        ("News".to_string(), Some("Info".to_string()), 10),
    ];
    assert_eq!(groups(&app, "live").await, expected);
    assert!(groups(&app, "movie").await.is_empty());
    let entries = get_group_hierarchy(app.state(), "p".into(), "live".into())
        .await
        .unwrap();
    assert!(entries.iter().all(|e| e.is_user_override));

    delete_group_hierarchy(app.state(), "p".into(), "live".into())
        .await
        .unwrap();
    assert!(groups(&app, "live").await.is_empty());
}

#[tokio::test]
async fn a_category_is_renamed_or_removed_in_all_its_groups() {
    let app = TestApp::new();
    place_group(&app, "News", Some("Info"), 10).await;
    place_group(&app, "Weather", Some("Info"), 20).await;
    place_group(&app, "Sport", Some("Games"), 30).await;
    let categories = |groups: Vec<Placed>| groups.into_iter().map(|g| g.1).collect::<Vec<_>>();
    let facts = Some("Facts".to_string());
    let games = Some("Games".to_string());

    rename_super_category(
        app.state(),
        "p".into(),
        "live".into(),
        "Info".into(),
        "Facts".into(),
    )
    .await
    .unwrap();
    assert_eq!(
        categories(groups(&app, "live").await),
        [facts.clone(), facts, games.clone()]
    );

    delete_super_category(app.state(), "p".into(), "live".into(), "Facts".into())
        .await
        .unwrap();
    assert_eq!(categories(groups(&app, "live").await), [None, None, games]);
}

#[tokio::test]
async fn groups_are_pinned_in_order_and_unpinned() {
    let app = TestApp::new();
    let pin = |group: &str, order: i64| {
        pin_group(app.handle(), app.state(), "p".into(), "live".into(), group.into(), order)
    };
    let pinned =
        |content_type: &str| get_pinned_groups(app.state(), "p".into(), content_type.into());
    pin("Sport", 2).await.unwrap();
    pin("News", 1).await.unwrap();
    let names = |pins: Vec<PinnedGroup>| pins.into_iter().map(|g| g.group_name).collect::<Vec<_>>();
    assert_eq!(names(pinned("live").await.unwrap()), ["News", "Sport"]);

    unpin_group(app.handle(), app.state(), "p".into(), "live".into(), "News".into())
        .await
        .unwrap();

    assert_eq!(names(pinned("live").await.unwrap()), ["Sport"]);
    assert!(pinned("movie").await.unwrap().is_empty());
}

#[tokio::test]
async fn hidden_groups_leave_the_lists_and_come_back() {
    let app = TestApp::new();
    {
        let cache = cache(&app);
        cache
            .upsert_provider(&provider("p", ProviderType::M3u, ""))
            .unwrap();
        let channel = |id: &str, group: &str| Channel {
            id: id.into(),
            name: id.into(),
            group_title: group.into(),
            content_type: "live".into(),
            ..Channel::default()
        };
        cache
            .save_channels("p", &[channel("bbc", "News"), channel("espn", "Sports")])
            .unwrap();
    }
    let choose = async |hidden: bool| {
        let news =
            json!([{ "providerId": "p", "contentType": "live", "name": "News", "hidden": hidden }]);
        choose_groups(app.handle(), app.state(), serde_json::from_value(news).unwrap())
            .await
            .unwrap();
        let live = get_live_channels(app.state()).await.unwrap();
        live.into_iter().map(|c| c.id).collect::<Vec<_>>()
    };
    assert_eq!(choose(true).await, ["espn"]);
    set_hide_new_groups(app.state(), "p".into(), true)
        .await
        .unwrap();
    let group = |name: &str, hidden: bool| {
        json!({ "providerId": "p", "contentType": "live", "name": name,
                "channelCount": 1, "hidden": hidden })
    };
    let choices = get_group_choices(app.state()).await.unwrap();
    assert_eq!(
        serde_json::to_value(choices).unwrap(),
        json!({ "groups": [group("News", true), group("Sports", false)], "hidingNew": ["p"] })
    );
    let found = get_history_channels(app.state(), "live".into(), "bbc".into(), "BBC".into());
    assert_eq!(found.await.unwrap()[0].id, "bbc");
    assert_eq!(choose(false).await, ["bbc", "espn"]);
}

#[tokio::test]
async fn clearing_caches_drops_the_guide_and_subtitles_but_keeps_providers_and_history() {
    let app = TestApp::new();
    add_provider_with_guide(&app).await;
    play_one_of_each(&app).await;
    let subtitles = subtitles_folder(&app);
    std::fs::create_dir_all(&subtitles).unwrap();
    std::fs::write(
        subtitles.join("42.srt"),
        "1\n00:00:01,000 --> 00:00:02,000\nHi\n",
    )
    .unwrap();

    clear_all_caches(app.handle(), app.state()).await.unwrap();

    assert!(!subtitles.exists());
    let guide = get_epg_for_live_channels(app.state(), NOON, NOON + 3 * HOUR, None)
        .await
        .unwrap();
    assert!(guide.is_empty());
    assert_eq!(only_provider(&app).await.id, "p");
    assert_eq!(channel_names(&app).await, ["News One"]);
    assert_eq!(history_ids(&app, None).await.len(), 4);

    // With no subtitles folder left, clearing again still works.
    clear_all_caches(app.handle(), app.state()).await.unwrap();
}

#[tokio::test]
async fn a_subtitles_folder_that_cannot_be_removed_is_an_error() {
    let app = TestApp::new();
    let subtitles = subtitles_folder(&app);
    std::fs::create_dir_all(subtitles.parent().unwrap()).unwrap();
    std::fs::write(&subtitles, "not a folder").unwrap();

    assert!(clear_all_caches(app.handle(), app.state()).await.is_err());
    assert!(subtitles.is_file());
}

#[tokio::test]
async fn a_subtitle_file_is_read_as_text() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("1.srt");
    let text = "1\n00:00:01,000 --> 00:00:02,000\nHello\n";
    std::fs::write(&path, text).unwrap();
    let path = path.to_string_lossy().into_owned();

    assert_eq!(read_subtitle_file(path).await, Ok(text.to_string()));
    let missing = dir.path().join("2.srt").to_string_lossy().into_owned();
    assert!(read_subtitle_file(missing).await.is_err());
}

#[test]
fn install_info_points_manual_updates_at_the_latest_release() {
    let info = get_install_info();
    assert_eq!(
        info.release_url,
        "https://github.com/MaxMB15/Cinette/releases/latest"
    );
    if cfg!(target_os = "linux") {
        let known = ["appimage", "deb", "rpm", "native"];
        assert!(
            known.contains(&info.install_type.as_str()),
            "{}",
            info.install_type
        );
    } else {
        // macOS and Windows update through the built-in updater.
        assert_eq!(info.install_type, "native");
    }
}

#[tokio::test]
async fn a_playlist_whose_channels_cant_be_saved_leaves_no_provider() {
    let app = TestApp::new();
    let db = cache_on_disk(&app);
    refuse_saves(&db, "channels");
    let url = test_server::serve_once("200 OK", playlist(None, &["Alpha"]));
    let err = load_m3u_playlist(app.handle(), app.state(), "Home".into(), url)
        .await
        .unwrap_err();
    assert_eq!(err, SAVE_REFUSED);
    assert!(get_providers(app.state()).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_panel_whose_channels_cant_be_saved_leaves_no_provider() {
    let app = TestApp::new();
    let db = cache_on_disk(&app);
    refuse_saves(&db, "channels");
    let (url, _requests) = xtream_panel();
    let err = load_panel(&app, &url, &test_server::password())
        .await
        .unwrap_err();
    assert_eq!(err, SAVE_REFUSED);
    assert!(get_providers(app.state()).await.unwrap().is_empty());
}

#[tokio::test]
async fn a_big_library_arrives_in_parts_and_a_tv_gets_its_live_channels_first() {
    let app = TestApp::new();
    assert!(channel_parts(&app).await.is_empty());
    let channel = |i: usize, content_type: &str| Channel {
        id: format!("ch{i}"),
        name: format!("{i:05}"),
        content_type: content_type.into(),
        ..Channel::default()
    };
    let provider = provider("p1", ProviderType::M3u, "http://example.test/list.m3u");
    let mut channels: Vec<Channel> = (0..CHANNELS_PER_PART).map(|i| channel(i, "movie")).collect();
    add_provider(&app, &provider, &channels);
    assert_eq!(channel_parts(&app).await, [channels.clone()]);

    channels.push(channel(CHANNELS_PER_PART, "live"));
    cache(&app).save_channels("p1", &channels).unwrap();
    let (full, last) = channels.split_at(CHANNELS_PER_PART);
    assert_eq!(channel_parts(&app).await, [full, last]);
    assert_eq!(get_live_channels(app.state()).await.unwrap(), last);
}

#[tokio::test]
async fn an_xtream_provider_without_an_order_gets_the_panels() {
    let app = TestApp::new();
    let panel = vec![
        route(
            "action=get_live_categories",
            "200 OK",
            r#"[{"category_id":"3","category_name":"Sports"},{"category_id":"1","category_name":"News"}]"#,
        ),
        route(
            "action=get_vod_categories",
            "200 OK",
            r#"[{"category_id":"2","category_name":"Action"}]"#,
        ),
    ];
    let (url, requests) = test_server::serve_routes(panel);
    {
        let state = app.state();
        let cache = state.cache.lock().unwrap();
        cache.upsert_provider(&xtream_provider("x1", &url)).unwrap();
        cache.upsert_provider(&provider("m1", ProviderType::M3u, "http://list.test")).unwrap();
    }

    assert_eq!(learn_group_order(app.state()).await, Ok(true));
    assert_eq!(group_order(&app, "live").await, ["Sports", "News"]);
    assert_eq!(group_order(&app, "movie").await, ["Action"]);
    // Three small lists, of which the one for series fails, and no channels.
    assert_eq!(requests.try_iter().count(), 3);

    // It knows this one now. One doesn't answer, and one has no groups.
    let nothing = route("_categories", "200 OK", "[]");
    let (empty, _) = test_server::serve_routes(vec![nothing]);
    {
        let state = app.state();
        let cache = state.cache.lock().unwrap();
        cache.upsert_provider(&xtream_provider("gone", &test_server::refused_url())).unwrap();
        cache.upsert_provider(&xtream_provider("empty", &empty)).unwrap();
    }
    assert_eq!(learn_group_order(app.state()).await, Ok(false));
    assert_eq!(requests.try_iter().count(), 0);
}
