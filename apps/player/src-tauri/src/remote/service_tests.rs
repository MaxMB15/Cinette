// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! The target as the app runs it, through the mock app: its commands, its
//! events and its settings file, with a phone on a loopback connection.
//! Nothing is advertised on the network; the advertiser only records.

use super::*;
use crate::remote::test_client::{self, Client, WAIT};
use crate::test_support::TestApp;
use mvp_core::http::test_server::{self, route, serve_routes};
use mvp_core::models::channel::Channel;
use mvp_core::models::playlist::{Provider, ProviderType};
use mvp_core::remote::catalog::CatalogItem;
use mvp_core::remote::controller::Event;
use mvp_core::remote::library::{unpack, LibraryCall, LibraryChange, MAX_UNPACKED};
use mvp_core::remote::message::{CloseReason, ErrorCode};
use mvp_core::remote::settings::ControlMode;
use serde_json::{json, Value};
use tauri::test::MockRuntime;
use tauri::Listener;
use tokio::sync::mpsc;
use tokio::time::timeout;

struct Running {
    app: TestApp,
    events: mpsc::UnboundedReceiver<(String, Value)>,
    /// Events read while waiting for another, oldest first.
    unclaimed: Vec<(String, Value)>,
    advertised: Arc<Mutex<Vec<Registration>>>,
    port: u16,
    /// Stands in for discovery: what's sent here is what browsing found.
    found: mpsc::UnboundedSender<discovery::Event>,
    /// What the app asked of the system to keep running for transfers.
    kept: Arc<Mutex<Vec<bool>>>,
}

const EVENTS: [&str; 18] = [
    "remote://save-progress",
    "remote://library-changed",
    "remote://history-imported",
    "remote://consent",
    "remote://consent-hidden",
    "remote://sessions",
    "remote://command",
    "remote://devices",
    "remote://controller",
    "remote://state",
    "remote://transfer",
    "remote://transfer-target",
    "remote://providers-added",
    "remote://renamed",
    "remote://app-open",
    "remote://blocked",
    "remote://library-progress",
    "remote://link-library-changed",
];

impl Running {
    /// The app with remote control started, after `before` has had the
    /// chance to save settings.
    async fn start(before: impl FnOnce(&TestApp)) -> Self {
        let app = TestApp::new();
        before(&app);
        let (tx, events) = mpsc::unbounded_channel();
        for name in EVENTS {
            let tx = tx.clone();
            app.handle().listen_any(name, move |event| {
                let payload = serde_json::from_str(event.payload()).unwrap();
                let _ = tx.send((name.to_owned(), payload));
            });
        }
        let advertised = Arc::new(Mutex::new(Vec::new()));
        let record = advertised.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (found, found_rx) = mpsc::unbounded_channel();
        let kept = Arc::new(Mutex::new(Vec::new()));
        let keep = kept.clone();
        start_on(
            &app.handle(),
            app.app_dir(),
            listener,
            Box::new(move |r: &Registration| {
                lock(&record).push(r.clone());
                None
            }),
            move || found_rx,
            // Tests load one item after another at once.
            target::Limits {
                load_gap: Duration::ZERO,
                ..target::Limits::STANDARD
            },
            Transfers::new(Box::new(move |on| lock(&keep).push(on))),
        )
        .unwrap();
        Self {
            app,
            events,
            unclaimed: Vec::new(),
            advertised,
            port,
            found,
            kept,
        }
    }

    fn invoke(&self, command: &str, args: Value) -> Result<Value, Value> {
        self.app.invoke(command, args)
    }

    fn service_settings(&self) -> RemoteSettings {
        self.app.handle().state::<RemoteService>().settings()
    }

    fn service_device_id(&self) -> DeviceId {
        self.app.handle().state::<RemoteService>().device_id()
    }

    fn device_id(&self) -> DeviceId {
        DeviceId::parse(
            self.invoke("remote_get_settings", json!({})).unwrap()["deviceId"]
                .as_str()
                .unwrap(),
        )
        .unwrap()
    }

    async fn phone(&self) -> Client {
        self.phone_with(DeviceKey::generate()).await
    }

    /// A phone with `key`, as the same device asking again.
    async fn phone_with(&self, key: DeviceKey) -> Client {
        test_client::connect(self.port, self.device_id(), key, "Phone", None).await
    }

    /// The oldest event called `name` not yet taken, waiting for one.
    async fn event(&mut self, name: &str) -> Value {
        if let Some(i) = self.unclaimed.iter().position(|(got, _)| got == name) {
            return self.unclaimed.remove(i).1;
        }
        loop {
            let (got, payload) = timeout(WAIT, self.events.recv())
                .await
                .unwrap_or_else(|_| panic!("no {name} event came"))
                .unwrap();
            if got == name {
                return payload;
            }
            self.unclaimed.push((got, payload));
        }
    }

    fn last_advertised(&self) -> Option<Registration> {
        lock(&self.advertised).last().cloned()
    }
}

/// What the settings file holds under `key`.
fn saved(app: &TestApp, key: &str) -> Value {
    let text = std::fs::read_to_string(app.app_dir().join(SETTINGS_STORE_FILE)).unwrap();
    serde_json::from_str::<Value>(&text).unwrap()[key].clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn starts_with_the_defaults_and_a_saved_key() {
    let running = Running::start(|_| {}).await;
    let view = running.invoke("remote_get_settings", json!({})).unwrap();
    assert_eq!(view["discoverable"], json!(true));
    assert_eq!(view["remoteControl"], json!("ask"));
    assert_eq!(view["deviceName"], Value::Null);
    assert_eq!(view["defaultName"], json!(default_name()));
    let key = std::fs::read(running.app.app_dir().join(identity::KEY_FILE)).unwrap();
    let key = DeviceKey::from_private(key.try_into().unwrap());
    assert_eq!(view["deviceId"], json!(key.device_id().to_string()));
    assert_eq!(running.service_device_id(), key.device_id());

    // The first record goes out as the target starts.
    let deadline = std::time::Instant::now() + WAIT;
    while running.last_advertised().is_none() && std::time::Instant::now() < deadline {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let record = running.last_advertised().expect("advertised");
    assert_eq!(record.port, running.port);
    assert_eq!(record.instance, default_name());
}

#[tokio::test(flavor = "multi_thread")]
async fn uses_the_settings_saved_last_time() {
    let running = Running::start(|app| {
        let store = app.handle().store(SETTINGS_STORE_FILE).unwrap();
        store.set(
            SETTINGS_KEY,
            json!({ "discoverable": true, "remoteControl": "never", "deviceName": "Den" }),
        );
        store.save().unwrap();
    })
    .await;
    let view = running.invoke("remote_get_settings", json!({})).unwrap();
    assert_eq!(view["remoteControl"], json!("never"));
    assert_eq!(view["deviceName"], json!("Den"));
    let mut phone = running.phone().await;
    assert_eq!(phone.closed().await, Some(CloseReason::NotAllowed));
}

#[tokio::test(flavor = "multi_thread")]
async fn saving_settings_writes_them_and_tells_the_target() {
    let running = Running::start(|_| {}).await;
    let view = running
        .invoke(
            "remote_set_settings",
            json!({ "settings": { "discoverable": true, "remoteControl": "always", "deviceName": "  Den  " } }),
        )
        .unwrap();
    assert_eq!(view["remoteControl"], json!("always"));
    assert_eq!(view["deviceName"], json!("Den"));
    assert_eq!(
        saved(&running.app, SETTINGS_KEY),
        json!({ "discoverable": true, "remoteControl": "always", "deviceName": "Den" })
    );
    assert_eq!(
        running.service_settings().device_name.as_deref(),
        Some("Den")
    );
    // Always allow lets the phone straight in.
    let mut phone = running.phone().await;
    phone.connected().await;
    let deadline = std::time::Instant::now() + WAIT;
    while running.last_advertised().map(|r| r.instance) != Some("Den".into())
        && std::time::Instant::now() < deadline
    {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    assert_eq!(running.last_advertised().unwrap().instance, "Den");
}

#[tokio::test(flavor = "multi_thread")]
async fn never_allow_ends_sessions_even_when_it_cant_be_saved() {
    let running = Running::start(|_| {}).await;
    let mut phone = connected(&running).await;
    let saved = saved(&running.app, SETTINGS_KEY);
    // A folder where the file goes makes every write of it fail.
    let file = running.app.app_dir().join(SETTINGS_STORE_FILE);
    std::fs::remove_file(&file).unwrap();
    std::fs::create_dir(&file).unwrap();
    let error = running
        .invoke(
            "remote_set_settings",
            json!({ "settings": { "discoverable": true, "remoteControl": "never", "deviceName": null } }),
        )
        .unwrap_err();
    assert!(
        error.as_str().unwrap().contains("couldn't be saved"),
        "{error}"
    );
    assert_eq!(phone.closed().await, Some(CloseReason::Revoked));
    assert_eq!(
        running.service_settings().remote_control,
        ControlMode::Never
    );
    // The store keeps what it had, so the next write doesn't save it.
    let store = running.app.handle().store(SETTINGS_STORE_FILE).unwrap();
    assert_eq!(store.get(SETTINGS_KEY), Some(saved));
}

#[tokio::test(flavor = "multi_thread")]
async fn consent_goes_to_the_webview_and_its_answer_comes_back() {
    let mut running = Running::start(|_| {}).await;
    let mut phone = running.phone().await;
    let code = phone.code().await;
    phone.pending().await;
    let consent = running.event("remote://consent").await;
    // A page that wasn't listening yet finds it.
    let pending = running.invoke("remote_pending_consent", json!({})).unwrap();
    assert_eq!(pending["request"], consent["request"]);
    assert_eq!(pending["code"], consent["code"]);
    assert!(pending["expiresInMs"].as_u64().unwrap() <= consent["expiresInMs"].as_u64().unwrap());
    assert_eq!(consent["name"], json!("Phone"));
    assert_eq!(consent["deviceType"], json!("iphone"));
    assert_eq!(consent["code"], json!(code));
    assert_eq!(
        consent["deviceId"],
        json!(phone.key.device_id().to_string())
    );
    let expires = consent["expiresInMs"].as_u64().unwrap();
    assert!((25_000..=30_000).contains(&expires), "{expires}");

    running
        .invoke(
            "remote_answer_consent",
            json!({ "request": consent["request"], "answer": "allow" }),
        )
        .unwrap();
    phone.connected().await;
    assert_eq!(
        running.event("remote://consent-hidden").await,
        json!({ "request": consent["request"] })
    );
    assert_eq!(
        running.invoke("remote_pending_consent", json!({})),
        Ok(Value::Null),
        "an answered request is gone"
    );
    let sessions = running.event("remote://sessions").await;
    assert_eq!(sessions[0]["name"], json!("Phone"));
    assert_eq!(sessions[0]["deviceType"], json!("iphone"));
    assert_eq!(sessions[0]["connected"], json!(true));
    assert_eq!(
        sessions[0]["deviceId"],
        json!(phone.key.device_id().to_string())
    );
    let listed = running.invoke("remote_sessions", json!({})).unwrap();
    assert_eq!(listed, sessions);

    running
        .invoke(
            "remote_disconnect",
            json!({ "sessionId": sessions[0]["sessionId"] }),
        )
        .unwrap();
    assert_eq!(phone.closed().await, Some(CloseReason::Revoked));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_denied_device_is_blocked_until_unblocked() {
    let mut running = Running::start(|_| {}).await;
    let mut phone = running.phone().await;
    phone.pending().await;
    let consent = running.event("remote://consent").await;
    running
        .invoke(
            "remote_answer_consent",
            json!({ "request": consent["request"], "answer": "deny" }),
        )
        .unwrap();
    assert_eq!(phone.closed().await, Some(CloseReason::Denied));
    let id = phone.key.device_id().to_string();
    let blocked = json!([{ "deviceId": id, "name": "Phone" }]);
    assert_eq!(running.event("remote://blocked").await, blocked);
    assert_eq!(
        running.invoke("remote_blocked", json!({})).unwrap(),
        blocked
    );
    assert_eq!(saved(&running.app, BLOCKED_KEY), blocked);

    // Asking again gets no dialog.
    assert_eq!(
        running.phone_with(phone.key.clone()).await.closed().await,
        Some(CloseReason::Denied)
    );

    assert_eq!(
        running.invoke("remote_unblock", json!({ "deviceId": "nope" })),
        Err(json!("That isn't a device id."))
    );
    running
        .invoke("remote_unblock", json!({ "deviceId": id }))
        .unwrap();
    assert_eq!(running.event("remote://blocked").await, json!([]));
    assert_eq!(saved(&running.app, BLOCKED_KEY), json!([]));
    // No longer denied. The denial's short backoff still turns away every
    // new request for a few seconds, which the core's tests cover.
    assert_eq!(
        running.phone_with(phone.key.clone()).await.closed().await,
        Some(CloseReason::Busy)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_dismissed_request_blocks_nothing() {
    let mut running = Running::start(|_| {}).await;
    let mut phone = running.phone().await;
    phone.pending().await;
    let consent = running.event("remote://consent").await;
    // Only allow, deny and dismiss are answers.
    assert!(running
        .invoke(
            "remote_answer_consent",
            json!({ "request": consent["request"], "answer": "block" }),
        )
        .is_err());
    running
        .invoke(
            "remote_answer_consent",
            json!({ "request": consent["request"], "answer": "dismiss" }),
        )
        .unwrap();
    assert_eq!(phone.closed().await, Some(CloseReason::Denied));
    assert_eq!(
        running.invoke("remote_blocked", json!({})).unwrap(),
        json!([])
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn devices_blocked_before_stay_blocked_after_a_restart_and_a_new_identity() {
    let key = DeviceKey::generate();
    let blocked = json!([{ "deviceId": key.device_id().to_string(), "name": "Phone" }]);
    let saved_list = blocked.clone();
    let running = Running::start(move |app| {
        let store = app.handle().store(SETTINGS_STORE_FILE).unwrap();
        store.set(BLOCKED_KEY, saved_list);
        store.save().unwrap();
    })
    .await;
    running.invoke("remote_reset_identity", json!({})).unwrap();
    assert_eq!(
        running.invoke("remote_blocked", json!({})).unwrap(),
        blocked
    );
    let mut phone = running.phone_with(key).await;
    assert_eq!(phone.closed().await, Some(CloseReason::Denied));
}

async fn connected(running: &Running) -> Client {
    running
        .invoke(
            "remote_set_settings",
            json!({ "settings": { "discoverable": true, "remoteControl": "always", "deviceName": null } }),
        )
        .unwrap();
    let mut phone = running.phone().await;
    phone.connected().await;
    phone
}

#[tokio::test(flavor = "multi_thread")]
async fn commands_reach_the_webview_and_its_outcome_reaches_the_phone() {
    let mut running = Running::start(|_| {}).await;
    let mut phone = connected(&running).await;
    let (id, bytes) = phone.controller.command(Command::Stop).unwrap();
    phone.write(&bytes).await;
    let command = running.event("remote://command").await;
    assert_eq!(command["command"], json!({ "action": "stop" }));
    running
        .invoke(
            "remote_finish_command",
            json!({ "token": command["token"], "outcome": "failed" }),
        )
        .unwrap();
    let reply = phone
        .wait_for(|e| match e {
            Event::Reply { request, result } if *request == id => Some(*result),
            _ => None,
        })
        .await;
    assert_eq!(reply, Some(Err(ErrorCode::Failed)));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_players_state_reaches_the_phone_without_provider_logos() {
    let running = Running::start(|app| {
        app.state()
            .cache
            .lock()
            .unwrap()
            .upsert_provider(&Provider {
                id: "p1".into(),
                name: "Mine".into(),
                provider_type: ProviderType::Xtream,
                url: "http://iptv.example:8080".into(),
                username: Some("user".into()),
                password: Some("pass".into()),
                last_updated: None,
                channel_count: 0,
                epg_url: None,
            })
            .unwrap();
    })
    .await;
    let mut phone = connected(&running).await;
    running
        .invoke(
            "remote_set_state",
            json!({ "state": {
                "status": "playing",
                "item": { "id": "p1-live-1", "name": "News", "contentType": "live",
                          "logoUrl": "http://iptv.example:8080/logo.png" },
                "position": 3, "duration": 0, "volume": 20,
                "subtitleId": null, "audioId": null, "error": null
            } }),
        )
        .unwrap();
    let state = phone
        .wait_for(|e| match e {
            Event::State(s) if s.state.item.is_some() => Some(s.clone()),
            _ => None,
        })
        .await
        .unwrap();
    let item = state.state.item.unwrap();
    assert_eq!(item.id, "p1-live-1");
    assert_eq!(item.logo, None);
    assert_eq!(state.state.volume, Some(20));
}

#[tokio::test(flavor = "multi_thread")]
async fn catalog_queries_read_the_cache() {
    let running = Running::start(|app| {
        let channel = Channel {
            id: "p1-live-1".into(),
            name: "News".into(),
            url: "http://iptv.example/live/u/p/1.ts".into(),
            group_title: "UK".into(),
            content_type: "live".into(),
            ..Channel::default()
        };
        let state = app.state();
        let cache = state.cache.lock().unwrap();
        cache
            .upsert_provider(&Provider {
                id: "p1".into(),
                name: "Mine".into(),
                provider_type: ProviderType::M3u,
                url: "http://iptv.example/list.m3u".into(),
                username: None,
                password: None,
                last_updated: None,
                channel_count: 1,
                epg_url: None,
            })
            .unwrap();
        cache.save_channels("p1", &[channel]).unwrap();
    })
    .await;
    let mut phone = connected(&running).await;
    let (id, bytes) = phone
        .controller
        .catalog(CatalogQuery::Groups {
            content_type: "live".into(),
            cursor: None,
            limit: 100,
        })
        .unwrap();
    phone.write(&bytes).await;
    let items = phone
        .wait_for(|e| match e {
            Event::Page { request, items, .. } if *request == id => Some(items.clone()),
            _ => None,
        })
        .await
        .unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].name, "UK");
}

/// The items of the episodes page of `series_id`, as the phone gets them.
async fn ask_for_episodes(phone: &mut Client, series_id: &str) -> Vec<CatalogItem> {
    let (id, bytes) = phone
        .controller
        .catalog(CatalogQuery::Episodes {
            series_id: series_id.into(),
            cursor: None,
            limit: 100,
        })
        .unwrap();
    phone.write(&bytes).await;
    phone
        .wait_for(|e| match e {
            Event::Page { request, items, .. } if *request == id => Some(items.clone()),
            _ => None,
        })
        .await
        .unwrap()
}

/// The `remote://command` the webview gets with a load of `item_id`. The
/// load is finished, so the next can come.
async fn load_event(running: &mut Running, phone: &mut Client, item_id: &str) -> Value {
    let (id, bytes) = phone
        .controller
        .command(Command::Load {
            item_id: item_id.into(),
            start_at: None,
            source: None,
        })
        .unwrap();
    phone.write(&bytes).await;
    let event = running.event("remote://command").await;
    running
        .invoke(
            "remote_finish_command",
            json!({ "token": event["token"], "outcome": "ok" }),
        )
        .unwrap();
    phone
        .wait_for(|e| matches!(e, Event::Reply { request, .. } if *request == id).then_some(()))
        .await
        .unwrap();
    event
}

/// The channel the webview gets with a load of `item_id`, if any.
async fn channel_with_load(running: &mut Running, phone: &mut Client, item_id: &str) -> Value {
    let event = load_event(running, phone, item_id).await;
    event.get("channel").cloned().unwrap_or(Value::Null)
}

/// A provider on a loopback panel with one series, `p1-series-7`, of one
/// episode. The panel's URL and the requests it got come back too.
async fn with_series() -> (Running, String, std::sync::mpsc::Receiver<String>) {
    let (url, requests) = serve_routes(vec![route(
        "action=get_series_info",
        "200 OK",
        r#"{"info":{"name":"The Show"},"episodes":{"1":[
            {"id":"9001","episode_num":1,"title":"First"}]}}"#,
    )]);
    let running = Running::start(|app| {
        let state = app.state();
        let cache = state.cache.lock().unwrap();
        cache
            .upsert_provider(&Provider {
                id: "p1".into(),
                name: "Panel".into(),
                provider_type: ProviderType::Xtream,
                url: url.clone(),
                username: Some("user".into()),
                password: Some(test_server::password()),
                last_updated: None,
                channel_count: 1,
                epg_url: None,
            })
            .unwrap();
        let series = Channel {
            id: "p1-series-7".into(),
            name: "The Show".into(),
            url: "xtream://series/7".into(),
            group_title: "Drama".into(),
            content_type: "series".into(),
            ..Channel::default()
        };
        cache.save_channels("p1", &[series]).unwrap();
    })
    .await;
    (running, url, requests)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_load_carries_what_a_hidden_group_leaves_out_of_the_lists() {
    let (mut running, _, _) = with_series().await;
    let choice = json!({
        "providerId": "p1", "contentType": "series", "name": "Drama", "hidden": true
    });
    running
        .invoke("choose_groups", json!({ "choices": [choice] }))
        .unwrap();
    let mut phone = connected(&running).await;
    let event = load_event(&mut running, &mut phone, "p1-series-7").await;
    assert_eq!(event["channel"]["name"], "The Show");
    assert!(event.get("episodes").is_none());
    let gone = channel_with_load(&mut running, &mut phone, "gone").await;
    assert_eq!(gone, Value::Null);
}

#[tokio::test(flavor = "multi_thread")]
async fn episodes_are_loaded_from_the_provider_and_a_load_carries_the_episode() {
    let (mut running, url, requests) = with_series().await;
    let mut phone = connected(&running).await;
    let items = ask_for_episodes(&mut phone, "p1-series-7").await;
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].id, "p1-xt-ep-7-s1-0");
    assert_eq!(items[0].episode, Some(1));
    // Asked again soon, they come from what was loaded.
    let again = ask_for_episodes(&mut phone, "p1-series-7").await;
    assert_eq!(again, items);
    let asked = requests
        .try_iter()
        .filter(|r| r.contains("action=get_series_info"))
        .count();
    assert_eq!(asked, 1, "the provider is asked once");

    let event = load_event(&mut running, &mut phone, "p1-xt-ep-7-s1-0").await;
    let channel = &event["channel"];
    assert_eq!(channel["id"], "p1-xt-ep-7-s1-0");
    assert_eq!(channel["name"], "The Show S01E01 First");
    assert!(channel["url"].as_str().unwrap().starts_with(&url));
    assert_eq!(
        event["episodes"],
        json!([channel]),
        "the series comes along"
    );
    let other = load_event(&mut running, &mut phone, "p1-live-1").await;
    assert_eq!(
        other.get("channel"),
        None,
        "only episodes come with a channel"
    );
    assert_eq!(other.get("episodes"), None);
}

/// The JSON answer to `call`, as the phone gets it.
async fn ask_library(phone: &mut Client, call: LibraryCall) -> Value {
    let (id, bytes) = phone.controller.library(call).unwrap();
    phone.write(&bytes).await;
    let packed = phone
        .wait_for(|e| match e {
            Event::Library { request, packed } if *request == id => Some(packed.clone()),
            _ => None,
        })
        .await
        .unwrap();
    serde_json::from_slice(&unpack(&packed, MAX_UNPACKED).unwrap()).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn library_episodes_can_be_played_and_an_edit_shows_on_this_device_too() {
    let (mut running, _, _) = with_series().await;
    let mut phone = connected(&running).await;
    let episodes = ask_library(
        &mut phone,
        LibraryCall::SeriesEpisodes {
            series_id: "p1-series-7".into(),
        },
    )
    .await;
    assert_eq!(episodes[0]["id"], "p1-xt-ep-7-s1-0");
    assert_eq!(episodes[0]["url"], "");
    let channel = channel_with_load(&mut running, &mut phone, "p1-xt-ep-7-s1-0").await;
    assert_eq!(channel["id"], "p1-xt-ep-7-s1-0");

    let call = LibraryCall::ToggleFavorite {
        id: "p1-series-7".into(),
    };
    assert_eq!(ask_library(&mut phone, call.clone()).await, json!(true));
    let changed = running.event("remote://library-changed").await;
    assert_eq!(changed["call"], serde_json::to_value(&call).unwrap());
    assert_eq!(changed["answer"], json!(true));
    // Reading changes nothing, so nothing is said.
    ask_library(&mut phone, LibraryCall::Providers).await;
    ask_library(&mut phone, call).await;
    assert_eq!(
        running.event("remote://library-changed").await["answer"],
        json!(false)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn edits_on_this_device_and_by_a_controller_reach_every_controller() {
    let (running, _, _) = with_series().await;
    let mut phone = connected(&running).await;
    running
        .invoke(
            "record_play_start",
            json!({ "channelId": "p1-series-7", "channelName": "The Show",
                    "channelLogo": null, "contentType": "series" }),
        )
        .unwrap();
    running
        .invoke(
            "pin_group",
            json!({ "providerId": "p1", "contentType": "series",
                    "groupName": "Drama", "sortOrder": 0 }),
        )
        .unwrap();
    running
        .invoke("choose_groups", json!({ "choices": [] }))
        .unwrap();
    let call = LibraryCall::ToggleFavorite {
        id: "p1-series-7".into(),
    };
    assert_eq!(ask_library(&mut phone, call).await, json!(true));
    let mut changes = Vec::new();
    phone
        .wait_for(|e| {
            if let Event::LibraryChanged(change) = e {
                changes.push(change.clone());
            }
            (changes.len() == 4).then_some(())
        })
        .await;
    assert_eq!(
        changes,
        [
            LibraryChange::History,
            LibraryChange::PinnedGroups,
            LibraryChange::Channels,
            LibraryChange::Favorite {
                id: "p1-series-7".into(),
                favorite: true,
            },
        ]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn provider_changes_on_this_device_reach_every_controller() {
    let running = Running::start(|_| {}).await;
    let mut phone = connected(&running).await;
    let list = running.app.app_dir().join("list.m3u");
    std::fs::write(&list, "#EXTM3U\n#EXTINF:-1,News\nhttp://127.0.0.1:9/1.ts\n").unwrap();
    running
        .invoke(
            "load_m3u_file",
            json!({ "name": "Home", "path": list.to_str().unwrap() }),
        )
        .unwrap();
    let id = {
        let state = running.app.state();
        let providers = state.cache.lock().unwrap().get_providers().unwrap();
        providers[0].id.clone()
    };
    running
        .invoke("refresh_provider", json!({ "id": id }))
        .unwrap();
    running
        .invoke(
            "update_provider",
            json!({ "id": id, "name": "Den", "url": "http://example.test/list.m3u",
                    "username": null, "password": null }),
        )
        .unwrap();
    running
        .invoke("remove_provider", json!({ "id": id }))
        .unwrap();

    let mut changes = Vec::new();
    phone
        .wait_for(|e| {
            if let Event::LibraryChanged(change) = e {
                changes.push(change.clone());
            }
            (changes.len() == 10).then_some(())
        })
        .await;
    let with_lists = [
        LibraryChange::Providers,
        LibraryChange::Channels,
        LibraryChange::History,
    ];
    let expected = [
        // Added, then refreshed.
        &with_lists[..],
        &with_lists[..],
        // A new name or login leaves the channels as they were.
        &[LibraryChange::Providers],
        // Removed.
        &with_lists[..],
    ]
    .concat();
    assert_eq!(changes, expected);
}

#[tokio::test(flavor = "multi_thread")]
async fn loads_find_the_episodes_of_the_last_four_series_asked_for() {
    let series = |n: u32| format!("p1-series-{n}");
    let episode = |n: u32| format!("p1-ep-{n}");
    let mut running = Running::start(|app| {
        let state = app.state();
        let cache = state.cache.lock().unwrap();
        for n in 1..=5 {
            let ep = Channel {
                id: episode(n),
                name: format!("Episode {n}"),
                url: format!("http://iptv.example/series/user/pass/{n}.mkv"),
                content_type: "series".into(),
                season: Some(1),
                episode: Some(n),
                ..Channel::default()
            };
            cache.save_series_episodes(&series(n), &[ep]).unwrap();
        }
    })
    .await;
    let mut phone = connected(&running).await;
    // The second ask for series 1 moves it to the newest, and keeps one copy.
    for n in [1, 2, 3, 4, 1, 1] {
        ask_for_episodes(&mut phone, &series(n)).await;
    }
    for n in [2, 3, 4, 1] {
        let event = load_event(&mut running, &mut phone, &episode(n)).await;
        assert_eq!(event["channel"]["id"], episode(n), "series {n} is kept");
        let ids: Vec<&Value> = event["episodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| &e["id"])
            .collect();
        assert_eq!(ids, [&json!(episode(n))], "with its own series");
    }
    ask_for_episodes(&mut phone, &series(5)).await;
    let oldest = channel_with_load(&mut running, &mut phone, &episode(2)).await;
    assert_eq!(oldest, Value::Null, "series 2 is forgotten");
    let next = channel_with_load(&mut running, &mut phone, &episode(3)).await;
    assert_eq!(next["id"], episode(3));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_identity_is_saved_and_ends_sessions() {
    let running = Running::start(|_| {}).await;
    let mut phone = connected(&running).await;
    let before = running.device_id();
    let view = running.invoke("remote_reset_identity", json!({})).unwrap();
    let after = view["deviceId"].as_str().unwrap().to_owned();
    assert_ne!(after, before.to_string());
    let key = std::fs::read(running.app.app_dir().join(identity::KEY_FILE)).unwrap();
    let key = DeviceKey::from_private(key.try_into().unwrap());
    assert_eq!(key.device_id().to_string(), after);
    assert_eq!(phone.closed().await, Some(CloseReason::Shutdown));
}

#[tokio::test(flavor = "multi_thread")]
async fn quitting_tells_the_phone() {
    let running = Running::start(|_| {}).await;
    let mut phone = connected(&running).await;
    let handle: tauri::AppHandle<MockRuntime> = running.app.handle();
    tokio::task::spawn_blocking(move || stop_for_exit(&handle))
        .await
        .unwrap();
    assert_eq!(phone.closed().await, Some(CloseReason::Shutdown));
}

#[test]
fn quitting_without_remote_control_does_nothing() {
    let app = TestApp::new();
    stop_for_exit(&app.handle());
}

#[test]
fn commands_say_when_remote_control_did_not_start() {
    let app = TestApp::new();
    for (command, args) in [
        ("remote_get_settings", json!({})),
        ("remote_sessions", json!({})),
        ("remote_pending_consent", json!({})),
        ("remote_disconnect", json!({ "sessionId": "s" })),
    ] {
        assert_eq!(
            app.invoke(command, args),
            Err(json!("Remote control didn't start on this device.")),
            "{command}"
        );
    }
}

/// Two app instances in one process: `mac` finds `tv` as discovery would.
async fn pair(tv_mode: &str) -> (Running, Running) {
    let mac = Running::start(|_| {}).await;
    let tv = Running::start(|_| {}).await;
    tv.invoke(
        "remote_set_settings",
        json!({ "settings": { "discoverable": true, "remoteControl": tv_mode, "deviceName": "TV" } }),
    )
    .unwrap();
    let deadline = std::time::Instant::now() + WAIT;
    let record = loop {
        match tv.last_advertised() {
            Some(r) if r.instance == "TV" && r.txt.get_str("rc").is_some() => {
                let allowed =
                    r.txt.get_str("rc") == Some(if tv_mode == "never" { "0" } else { "1" });
                if allowed {
                    break r;
                }
            }
            _ => {}
        }
        assert!(std::time::Instant::now() < deadline, "tv never advertised");
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    };
    mac.found
        .send(discovery::Event::Found {
            instance: record.instance.clone(),
            host: format!("{}.local.", record.host_label),
            addrs: vec![std::net::IpAddr::from([127, 0, 0, 1])],
            port: record.port,
            txt: record.txt.clone(),
        })
        .unwrap();
    (mac, tv)
}

async fn phase(running: &mut Running, wanted: &str) -> Value {
    loop {
        let event = running.event("remote://controller").await;
        if event["phase"] == json!(wanted) {
            return event;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn one_instance_controls_another() {
    let (mut mac, mut tv) = pair("ask").await;
    let devices = mac.event("remote://devices").await;
    let tv_id = tv.device_id().to_string();
    assert_eq!(
        devices,
        json!([{ "deviceId": tv_id, "name": "TV", "deviceType": device_type().as_str(),
                 "controlAllowed": true, "available": true }])
    );
    assert_eq!(mac.invoke("remote_devices", json!({})).unwrap(), devices);

    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 1 }))
        .unwrap();
    let verifying = phase(&mut mac, "verifying").await;
    assert_eq!(verifying["deviceId"], json!(tv_id));
    let consent = tv.event("remote://consent").await;
    assert_eq!(
        consent["code"], verifying["code"],
        "both screens show one code"
    );
    assert_eq!(consent["name"], json!(default_name()));
    phase(&mut mac, "pending").await;
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    phase(&mut mac, "connected").await;
    let first = mac.event("remote://state").await;
    assert_eq!(first["deviceId"], json!(tv_id));

    // A command goes to the TV's player and its answer comes back.
    let reply = {
        let handle = mac.app.handle();
        tokio::task::spawn_blocking(move || {
            crate::test_support::invoke_on(
                &handle,
                "remote_command",
                json!({ "command": { "action": "stop" }, "link": 1 }),
            )
        })
    };
    let command = tv.event("remote://command").await;
    tv.invoke(
        "remote_finish_command",
        json!({ "token": command["token"], "outcome": "ok" }),
    )
    .unwrap();
    assert!(reply.await.unwrap().unwrap().is_u64());

    // A state from the TV reaches the Mac.
    tv.invoke(
        "remote_set_state",
        json!({ "state": {
            "status": "paused", "item": null, "position": 1, "duration": 0,
            "volume": null, "subtitleId": null, "audioId": null, "error": null
        } }),
    )
    .unwrap();
    loop {
        let state = mac.event("remote://state").await;
        if state["state"]["state"]["status"] == json!("paused") {
            break;
        }
    }

    // A catalog page from the TV's cache.
    let page = mac
        .invoke(
            "remote_catalog",
            json!({ "catalogQuery": { "kind": "groups", "contentType": "live", "limit": 100 }, "link": 1 }),
        )
        .unwrap();
    assert_eq!(page, json!({ "items": [], "next": null }));

    // And a library call, answered from the TV's cache. The JSON comes as
    // bytes, which the mock webview shows as an array of numbers.
    let bytes = mac
        .invoke(
            "remote_library",
            json!({ "call": { "name": "channels" }, "link": 1 }),
        )
        .unwrap();
    let bytes: Vec<u8> = serde_json::from_value(bytes).unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), json!([]));

    // Leaving ends the session on both sides. The webview asked, so no
    // event tells it.
    mac.invoke("remote_leave", json!({ "link": 1 })).unwrap();
    let deadline = std::time::Instant::now() + WAIT;
    while tv.invoke("remote_sessions", json!({})).unwrap() != json!([]) {
        assert!(std::time::Instant::now() < deadline);
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(
        mac.invoke(
            "remote_command",
            json!({ "command": { "action": "stop" }, "link": 1 })
        ),
        Err(json!("link_not_connected"))
    );
}

/// Waits for `running`'s controllers list to name `name`.
async fn session_named(running: &mut Running, name: &str) {
    loop {
        let sessions = running.event("remote://sessions").await;
        if sessions[0]["name"] == json!(name) {
            return;
        }
    }
}

fn rename(running: &Running, mode: &str, name: &str) {
    running
        .invoke(
            "remote_set_settings",
            json!({ "settings": { "discoverable": true, "remoteControl": mode, "deviceName": name } }),
        )
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_name_reaches_an_open_session_both_ways() {
    let (mut mac, mut tv) = pair("always").await;
    let tv_id = tv.device_id().to_string();
    mac.event("remote://devices").await;
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 1 }))
        .unwrap();
    phase(&mut mac, "connected").await;
    session_named(&mut tv, default_name()).await;

    rename(&mac, "ask", "Kitchen");
    session_named(&mut tv, "Kitchen").await;

    rename(&tv, "always", "Den");
    assert_eq!(
        mac.event("remote://renamed").await,
        json!({ "deviceId": tv_id, "link": 1, "name": "Den" })
    );
    // The same name again sends nothing.
    rename(&tv, "ask", "Den");
    rename(&tv, "ask", "Attic");
    assert_eq!(mac.event("remote://renamed").await["name"], json!("Attic"));
}

#[tokio::test(flavor = "multi_thread")]
async fn leaving_the_tvs_screen_and_coming_back_reach_the_controllers_webview() {
    let (mut mac, tv) = pair("always").await;
    let tv_id = tv.device_id().to_string();
    mac.event("remote://devices").await;
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 1 }))
        .unwrap();
    phase(&mut mac, "connected").await;

    let handle = tv.app.handle();
    // A panel over part of Cinette isn't leaving it.
    set_foreground(&handle, Lifecycle::Covered);
    set_foreground(&handle, Lifecycle::Background);
    assert_eq!(
        mac.event("remote://app-open").await,
        json!({ "deviceId": tv_id, "link": 1, "open": false })
    );
    // Nor is one that Android reports late coming back.
    set_foreground(&handle, Lifecycle::Covered);
    rename(&tv, "always", "Den");
    mac.event("remote://renamed").await;
    assert!(mac.unclaimed.iter().all(|(name, _)| name != "remote://app-open"));
    set_foreground(&handle, Lifecycle::Foreground);
    assert_eq!(mac.event("remote://app-open").await["open"], json!(true));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_to_the_controlled_devices_library_reaches_the_webview() {
    let (mut mac, tv) = pair("always").await;
    let tv_id = tv.device_id().to_string();
    mac.event("remote://devices").await;
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 1 }))
        .unwrap();
    phase(&mut mac, "connected").await;
    tv.invoke("clear_watch_history", json!({})).unwrap();
    assert_eq!(
        mac.event("remote://link-library-changed").await,
        json!({ "link": 1, "change": { "part": "history" } })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_name_changed_while_asking_reaches_the_session() {
    let (mut mac, mut tv) = pair("ask").await;
    let tv_id = tv.device_id().to_string();
    mac.event("remote://devices").await;
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 1 }))
        .unwrap();
    let consent = tv.event("remote://consent").await;
    phase(&mut mac, "pending").await;
    rename(&mac, "ask", "Kitchen");
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    phase(&mut mac, "connected").await;
    session_named(&mut tv, "Kitchen").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_target_disconnecting_ends_the_link() {
    let (mut mac, mut tv) = pair("always").await;
    let tv_id = tv.device_id().to_string();
    mac.event("remote://devices").await;
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 1 }))
        .unwrap();
    phase(&mut mac, "connected").await;
    let sessions = tv.event("remote://sessions").await;
    tv.invoke(
        "remote_disconnect",
        json!({ "sessionId": sessions[0]["sessionId"] }),
    )
    .unwrap();
    assert_eq!(
        phase(&mut mac, "closed").await["reason"],
        json!({ "target": "revoked" })
    );
    assert_eq!(
        mac.invoke(
            "remote_catalog",
            json!({ "catalogQuery": { "kind": "groups", "contentType": "live", "limit": 100 }, "link": 1 })
        ),
        Err(json!("link_not_connected"))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_command_names_its_code() {
    let (mut mac, tv) = pair("always").await;
    let tv_id = tv.device_id().to_string();
    mac.event("remote://devices").await;
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 1 }))
        .unwrap();
    phase(&mut mac, "connected").await;
    assert_eq!(
        mac.invoke(
            "remote_command",
            json!({ "command": { "action": "pause", "itemId": "nothing" }, "link": 1 })
        ),
        Err(json!("stale_item"))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn only_devices_on_the_network_that_allow_control_can_be_asked() {
    let (mut mac, tv) = pair("never").await;
    mac.event("remote://devices").await;
    assert_eq!(
        mac.invoke(
            "remote_connect",
            json!({ "deviceId": tv.device_id().to_string(), "link": 1 })
        ),
        Err(json!("That device doesn't allow remote control."))
    );
    assert_eq!(
        mac.invoke(
            "remote_connect",
            json!({ "deviceId": DeviceKey::generate().device_id().to_string(), "link": 1 })
        ),
        Err(json!("That device isn't on the network now."))
    );
    assert_eq!(
        mac.invoke("remote_connect", json!({ "deviceId": "nope", "link": 1 })),
        Err(json!("That isn't a device id."))
    );
    assert_eq!(
        mac.invoke(
            "remote_command",
            json!({ "command": { "action": "stop" }, "link": 1 })
        ),
        Err(json!("link_not_connected"))
    );
    // Leaving with nothing to leave is fine.
    mac.invoke("remote_leave", json!({ "link": 1 })).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_that_goes_away_leaves_the_list() {
    let (mut mac, _tv) = pair("ask").await;
    mac.event("remote://devices").await;
    mac.found
        .send(discovery::Event::Removed {
            instance: "TV".into(),
        })
        .unwrap();
    assert_eq!(mac.event("remote://devices").await, json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_late_leave_for_an_old_link_keeps_the_new_one() {
    let (mut mac, tv) = pair("always").await;
    let tv_id = tv.device_id().to_string();
    mac.event("remote://devices").await;
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 1 }))
        .unwrap();
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 2 }))
        .unwrap();
    // The leave for link 1 arrives after link 2 took its place.
    mac.invoke("remote_leave", json!({ "link": 1 })).unwrap();
    assert_eq!(mac.invoke("remote_link", json!({})), Ok(json!(2)));
    phase(&mut mac, "connected").await;
    mac.invoke("remote_leave", json!({ "link": 2 })).unwrap();
    assert_eq!(mac.invoke("remote_link", json!({})), Ok(json!(null)));
    // A connect the leave overtook on the way, numbered at or below it, is
    // refused, so it can't leave a link no one tracks.
    for link in [1, 2] {
        assert_eq!(
            mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": link })),
            Err(json!("That connection was left already."))
        );
    }
    assert_eq!(mac.invoke("remote_link", json!({})), Ok(json!(null)));
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 3 }))
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn connecting_again_is_not_undone_by_the_old_link_ending() {
    let (mut mac, mut tv) = pair("always").await;
    let tv_id = tv.device_id().to_string();
    mac.event("remote://devices").await;
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 1 }))
        .unwrap();
    phase(&mut mac, "connected").await;
    mac.invoke("remote_leave", json!({ "link": 1 })).unwrap();
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 2 }))
        .unwrap();
    phase(&mut mac, "connected").await;
    // The new session works, and the old one's end said nothing.
    let reply = {
        let handle = mac.app.handle();
        tokio::task::spawn_blocking(move || {
            crate::test_support::invoke_on(
                &handle,
                "remote_command",
                json!({ "command": { "action": "stop" }, "link": 2 }),
            )
        })
    };
    let command = tv.event("remote://command").await;
    tv.invoke(
        "remote_finish_command",
        json!({ "token": command["token"], "outcome": "ok" }),
    )
    .unwrap();
    assert!(reply.await.unwrap().is_ok());
    while let Ok((name, payload)) = mac.events.try_recv() {
        assert!(
            !(name == "remote://controller" && payload["phase"] == json!("closed")),
            "{payload}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_current_link_reaches_the_webview() {
    let mut running = Running::start(|_| {}).await;
    let own = DeviceKey::generate().device_id();
    let device = DeviceKey::generate().device_id();
    let host = TauriLinkHost {
        transfers: Arc::new(Transfers::untracked()),
        app: running.app.handle(),
        devices: Arc::new(Mutex::new(Devices::new(own))),
        link: Arc::new(Mutex::new(Some(LinkHandle::detached(2, device.clone())))),
        throttle: Arc::new(Mutex::new(Throttle::default())),
        sending: Arc::new(Mutex::new(None)),
        history: Arc::new(Mutex::new(None)),
    };
    let state = VersionedState {
        epoch: "e".into(),
        version: 1,
        state: mvp_core::remote::message::PlaybackSnapshot::default(),
    };
    // Link 1 was replaced by link 2.
    host.phase(1, &device, &Phase::Reconnecting { attempt: 1 });
    host.state(1, &device, &state);
    host.phase(2, &device, &Phase::Connected);
    host.state(
        2,
        &device,
        &VersionedState {
            version: 2,
            ..state
        },
    );
    // Events come in order, so the first of each is link 2's.
    let controller = running.event("remote://controller").await;
    assert_eq!(controller["phase"], json!("connected"));
    let shown = running.event("remote://state").await;
    assert_eq!(shown["state"]["version"], json!(2));
}

#[tokio::test(flavor = "multi_thread")]
async fn library_progress_and_changes_reach_the_webview_for_the_current_link_only() {
    let mut running = Running::start(|_| {}).await;
    let own = DeviceKey::generate().device_id();
    let device = DeviceKey::generate().device_id();
    let host = TauriLinkHost {
        transfers: Arc::new(Transfers::untracked()),
        app: running.app.handle(),
        devices: Arc::new(Mutex::new(Devices::new(own))),
        link: Arc::new(Mutex::new(Some(LinkHandle::detached(2, device.clone())))),
        throttle: Arc::new(Mutex::new(Throttle::default())),
        sending: Arc::new(Mutex::new(None)),
        history: Arc::new(Mutex::new(None)),
    };
    // Link 1 was replaced by link 2.
    host.library_progress(1, &device, 7, Some(9));
    host.library_progress(2, &device, 3, Some(8));
    host.library_progress(2, &device, 5, None);
    let first = running.event("remote://library-progress").await;
    assert_eq!(first, json!({ "link": 2, "received": 3, "total": 8 }));
    let second = running.event("remote://library-progress").await;
    assert_eq!(second, json!({ "link": 2, "received": 5, "total": null }));

    host.library_changed(1, LibraryChange::History);
    host.library_changed(2, LibraryChange::PinnedGroups);
    assert_eq!(
        running.event("remote://link-library-changed").await,
        json!({ "link": 2, "change": { "part": "pinnedGroups" } })
    );
}

#[test]
fn consent_asks_for_attention_at_most_every_two_minutes() {
    let now = Instant::now() + Duration::from_secs(300);
    assert!(may_raise(None, now));
    assert!(!may_raise(Some(now - Duration::from_secs(119)), now));
    assert!(may_raise(Some(now - RAISE_EVERY), now));
    assert!(may_raise(Some(now - Duration::from_secs(121)), now));
}

#[test]
fn provider_loads_come_four_at_once_then_one_a_second() {
    let start = Instant::now();
    let mut bucket = Bucket::full();
    for _ in 0..FETCH_BURST {
        assert!(bucket.take(start));
    }
    assert!(!bucket.take(start));
    assert!(!bucket.take(start + Duration::from_millis(999)));
    assert!(bucket.take(start + FETCH_EVERY));
    assert!(!bucket.take(start + FETCH_EVERY));
    // Half a second's wait carries over to the next token.
    assert!(!bucket.take(start + Duration::from_millis(1500)));
    assert!(bucket.take(start + FETCH_EVERY * 2));
    // A long wait fills it, but no further than the burst.
    let later = start + Duration::from_secs(60);
    for _ in 0..FETCH_BURST {
        assert!(bucket.take(later));
    }
    assert!(!bucket.take(later));
}

#[test]
fn a_token_earned_partway_through_isnt_lost_by_taking_one() {
    let start = Instant::now();
    let mut bucket = Bucket::full();
    for _ in 0..FETCH_BURST {
        assert!(bucket.take(start));
    }
    // Half a second into the second interval, the first one's token goes;
    // the second one's still comes a second after the first.
    assert!(bucket.take(start + Duration::from_millis(1500)));
    assert!(bucket.take(start + FETCH_EVERY * 2));
}

#[test]
fn tokens_earned_together_are_handed_out_once() {
    let start = Instant::now();
    let mut bucket = Bucket::full();
    for _ in 0..FETCH_BURST {
        assert!(bucket.take(start));
    }
    let later = start + FETCH_EVERY * 2;
    assert!(bucket.take(later));
    assert!(bucket.take(later));
    assert!(!bucket.take(later), "two intervals earn two");
}

#[test]
fn a_gate_lasts_while_anyone_holds_it() {
    let gates = Gates::default();
    let first = gates.enter("series-1");
    let second = gates.enter("series-1");
    assert!(Arc::ptr_eq(&first, &second), "one lock for one series");
    let other = gates.enter("series-2");
    assert!(!Arc::ptr_eq(&first, &other));
    gates.leave(first);
    assert_eq!(gates.len(), 2, "series-1 is still being loaded");
    gates.leave(second);
    gates.leave(other);
    assert_eq!(gates.len(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_flood_of_states_reaches_the_webview_as_a_few_with_the_newest_last() {
    let mut running = Running::start(|_| {}).await;
    let own = DeviceKey::generate().device_id();
    let device = DeviceKey::generate().device_id();
    let host = TauriLinkHost {
        transfers: Arc::new(Transfers::untracked()),
        app: running.app.handle(),
        devices: Arc::new(Mutex::new(Devices::new(own))),
        link: Arc::new(Mutex::new(Some(LinkHandle::detached(1, device.clone())))),
        throttle: Arc::new(Mutex::new(Throttle::default())),
        sending: Arc::new(Mutex::new(None)),
        history: Arc::new(Mutex::new(None)),
    };
    let state = |version| VersionedState {
        epoch: "e".into(),
        version,
        state: mvp_core::remote::message::PlaybackSnapshot::default(),
    };
    for version in 1..=50 {
        host.state(1, &device, &state(version));
    }
    let first = running.event("remote://state").await;
    assert_eq!(first["state"]["version"], json!(1));
    assert_eq!(first["link"], json!(1));
    let held = running.event("remote://state").await;
    assert_eq!(held["state"]["version"], json!(50), "the newest, held back");
    tokio::time::sleep(STATE_EVERY * 3).await;
    while let Ok((name, payload)) = running.events.try_recv() {
        assert_ne!(name, "remote://state", "only two: {payload}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_held_state_from_a_link_that_went_is_dropped() {
    let mut running = Running::start(|_| {}).await;
    let own = DeviceKey::generate().device_id();
    let device = DeviceKey::generate().device_id();
    let slot = Arc::new(Mutex::new(Some(LinkHandle::detached(1, device.clone()))));
    let host = TauriLinkHost {
        transfers: Arc::new(Transfers::untracked()),
        app: running.app.handle(),
        devices: Arc::new(Mutex::new(Devices::new(own))),
        link: slot.clone(),
        throttle: Arc::new(Mutex::new(Throttle::default())),
        sending: Arc::new(Mutex::new(None)),
        history: Arc::new(Mutex::new(None)),
    };
    let state = |version| VersionedState {
        epoch: "e".into(),
        version,
        state: mvp_core::remote::message::PlaybackSnapshot::default(),
    };
    host.state(1, &device, &state(1));
    host.state(1, &device, &state(2));
    running.event("remote://state").await;
    *lock(&slot) = Some(LinkHandle::detached(2, device.clone()));
    tokio::time::sleep(STATE_EVERY * 3).await;
    while let Ok((name, payload)) = running.events.try_recv() {
        assert_ne!(name, "remote://state", "{payload}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn links_are_named_by_the_webview_and_only_the_current_one_takes_commands() {
    let (mut mac, tv) = pair("always").await;
    let tv_id = tv.device_id().to_string();
    mac.event("remote://devices").await;
    assert_eq!(mac.invoke("remote_link", json!({})), Ok(json!(null)));
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 41 }))
        .unwrap();
    let connected = phase(&mut mac, "connected").await;
    assert_eq!(connected["link"], json!(41));
    assert_eq!(mac.invoke("remote_link", json!({})), Ok(json!(41)));
    assert_eq!(
        mac.invoke(
            "remote_command",
            json!({ "command": { "action": "stop" }, "link": 40 })
        ),
        Err(json!("link_not_connected"))
    );
    assert_eq!(
        mac.invoke(
            "remote_catalog",
            json!({ "catalogQuery": { "kind": "groups", "contentType": "live", "limit": 1 }, "link": 40 })
        ),
        Err(json!("link_not_connected"))
    );

    // Leaving says what the list is now, since the left device is no
    // longer kept in it.
    mac.invoke("remote_leave", json!({ "link": 41 })).unwrap();
    mac.event("remote://devices").await;
    assert_eq!(mac.invoke("remote_link", json!({})), Ok(json!(null)));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_identity_tells_the_webview_its_link_ended() {
    let (mut mac, tv) = pair("always").await;
    let tv_id = tv.device_id().to_string();
    mac.event("remote://devices").await;
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 7 }))
        .unwrap();
    phase(&mut mac, "connected").await;
    mac.invoke("remote_reset_identity", json!({})).unwrap();
    let closed = phase(&mut mac, "closed").await;
    assert_eq!(closed["link"], json!(7));
    assert_eq!(closed["reason"], json!("left"));
    assert_eq!(closed["deviceId"], json!(tv_id));
    mac.event("remote://devices").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn logos_another_device_sends_reach_the_webview_only_from_public_hosts() {
    let mut running = Running::start(|_| {}).await;
    let own = DeviceKey::generate().device_id();
    let device = DeviceKey::generate().device_id();
    let host = TauriLinkHost {
        transfers: Arc::new(Transfers::untracked()),
        app: running.app.handle(),
        devices: Arc::new(Mutex::new(Devices::new(own))),
        link: Arc::new(Mutex::new(Some(LinkHandle::detached(1, device.clone())))),
        throttle: Arc::new(Mutex::new(Throttle::default())),
        sending: Arc::new(Mutex::new(None)),
        history: Arc::new(Mutex::new(None)),
    };
    let with_logo = |logo: &str| VersionedState {
        epoch: "e".into(),
        version: 1,
        state: mvp_core::remote::message::PlaybackSnapshot {
            item: Some(CatalogItem {
                id: "live-1".into(),
                logo: Some(logo.into()),
                ..CatalogItem::default()
            }),
            ..Default::default()
        },
    };
    host.state(1, &device, &with_logo("http://192.168.1.1/admin.png"));
    let shown = running.event("remote://state").await;
    assert_eq!(shown["state"]["state"]["item"]["id"], json!("live-1"));
    assert_eq!(shown["state"]["state"]["item"].get("logo"), None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_catalog_page_keeps_only_logos_this_device_may_load() {
    let (mut mac, tv) = pair("always").await;
    {
        let state = tv.app.state();
        let cache = state.cache.lock().unwrap();
        cache
            .upsert_provider(&Provider {
                id: "p1".into(),
                name: "Mine".into(),
                provider_type: ProviderType::M3u,
                url: "http://iptv.example/list.m3u".into(),
                username: None,
                password: None,
                last_updated: None,
                channel_count: 2,
                epg_url: None,
            })
            .unwrap();
        let channel = |id: &str, logo: &str| Channel {
            id: id.into(),
            name: id.into(),
            url: format!("http://iptv.example/{id}.ts"),
            logo_url: Some(logo.into()),
            group_title: "UK".into(),
            content_type: "live".into(),
            ..Channel::default()
        };
        cache
            .save_channels(
                "p1",
                &[
                    channel("a", "http://10.1.1.1/a.png"),
                    channel("b", "https://logos.example/b.png"),
                ],
            )
            .unwrap();
    }
    let tv_id = tv.device_id().to_string();
    mac.event("remote://devices").await;
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 3 }))
        .unwrap();
    phase(&mut mac, "connected").await;
    let query = json!({ "kind": "items", "contentType": "live", "group": "UK", "limit": 10 });
    let page = mac
        .invoke(
            "remote_catalog",
            json!({ "catalogQuery": query, "link": 3 }),
        )
        .unwrap();
    let logos: Vec<Value> = page["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i.get("logo").cloned().unwrap_or(Value::Null))
        .collect();
    assert_eq!(logos, [Value::Null, json!("https://logos.example/b.png")]);
}

/// Waits until nothing listens on `port` any more.
async fn until_refused(port: u16) {
    let deadline = tokio::time::Instant::now() + WAIT;
    while tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .is_ok()
    {
        assert!(tokio::time::Instant::now() < deadline, "still listening");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_background_hides_the_device_and_the_foreground_brings_it_back() {
    let running = Running::start(|_| {}).await;
    let handle = running.app.handle();
    let service = handle.state::<RemoteService>();
    // The record from the start, which the target sends when it runs.
    let deadline = tokio::time::Instant::now() + WAIT;
    while running.last_advertised().is_none() {
        assert!(tokio::time::Instant::now() < deadline, "never advertised");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let before = lock(&running.advertised).len();

    service.set_foreground(false);
    service.follow_foreground().await;
    until_refused(running.port).await;
    // Not listening anywhere else either.
    until_refused(service.handle.port()).await;

    service.set_foreground(true);
    service.follow_foreground().await;
    let port = service.handle.port();
    tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .expect("listening again");
    let deadline = tokio::time::Instant::now() + WAIT;
    while lock(&running.advertised).len() == before {
        assert!(
            tokio::time::Instant::now() < deadline,
            "not advertised again"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(running.last_advertised().unwrap().port, port);
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_last_word_on_the_foreground_counts() {
    let running = Running::start(|_| {}).await;
    let handle = running.app.handle();
    let service = handle.state::<RemoteService>();
    // Away and back before either was carried out: nothing changes.
    service.set_foreground(false);
    service.set_foreground(true);
    service.follow_foreground().await;
    service.follow_foreground().await;
    assert_eq!(service.handle.port(), running.port);
    let mut phone = running.phone().await;
    phone.pending().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_app_going_to_the_background_reaches_the_service() {
    for state in [Lifecycle::Background, Lifecycle::Covered] {
        let running = Running::start(|_| {}).await;
        set_foreground(&running.app.handle(), state);
        until_refused(running.port).await;
    }
}

#[test]
fn going_to_the_background_without_remote_control_does_nothing() {
    let app = TestApp::new();
    set_foreground(&app.handle(), Lifecycle::Background);
    assert!(app.handle().try_state::<RemoteService>().is_none());
}

/// A listener on loopback, or the error `fail` gives while it gives one.
async fn bind_unless(fail: &Mutex<u32>) -> std::io::Result<tokio::net::TcpListener> {
    let failing = {
        let mut left = lock(fail);
        let failing = *left > 0;
        *left = left.saturating_sub(1);
        failing
    };
    if failing {
        return Err(std::io::Error::other("out of file descriptors"));
    }
    tokio::net::TcpListener::bind("127.0.0.1:0").await
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_listen_on_coming_back_is_tried_again() {
    let running = Running::start(|_| {}).await;
    let handle = running.app.handle();
    let service = handle.state::<RemoteService>();
    service.set_foreground(false);
    service.follow_foreground().await;
    until_refused(running.port).await;

    let fails = Mutex::new(1);
    service.set_foreground(true);
    service
        .follow_foreground_with(|| bind_unless(&fails), &[Duration::from_millis(10)])
        .await;
    let port = service.handle.port();
    tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .expect("listening after the second try");
}

#[tokio::test(flavor = "multi_thread")]
async fn it_stops_trying_once_the_tries_run_out_and_tries_again_next_time() {
    let running = Running::start(|_| {}).await;
    let handle = running.app.handle();
    let service = handle.state::<RemoteService>();
    service.set_foreground(false);
    service.follow_foreground().await;

    let fails = Mutex::new(3);
    service.set_foreground(true);
    service
        .follow_foreground_with(|| bind_unless(&fails), &[Duration::from_millis(10)])
        .await;
    assert_eq!(*lock(&fails), 1, "one try and one retry");
    // Still hidden, so the next change in the foreground tries again.
    service
        .follow_foreground_with(|| bind_unless(&fails), &[])
        .await;
    assert_eq!(*lock(&fails), 0);
    service
        .follow_foreground_with(|| bind_unless(&fails), &[])
        .await;
    tokio::net::TcpStream::connect(("127.0.0.1", service.handle.port()))
        .await
        .expect("listening");
}

#[tokio::test(flavor = "multi_thread")]
async fn it_stops_trying_when_the_app_goes_back_to_the_background() {
    let running = Running::start(|_| {}).await;
    let handle = running.app.handle();
    let service = handle.state::<RemoteService>();
    service.set_foreground(false);
    service.follow_foreground().await;

    let fails = Mutex::new(1);
    service.set_foreground(true);
    let retries = [Duration::from_millis(300)];
    let trying = service.follow_foreground_with(|| bind_unless(&fails), &retries);
    let leaving = async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        service.set_foreground(false);
    };
    tokio::join!(trying, leaving);
    assert_eq!(*lock(&fails), 0, "the first try failed");
    until_refused(service.handle.port()).await;
}

#[test]
fn the_multicast_lock_follows_the_foreground_only_while_remote_control_runs() {
    let app = TestApp::new();
    let mut called = Vec::new();
    set_foreground_with(&app.handle(), Lifecycle::Foreground, |hold| {
        called.push(hold)
    });
    assert!(called.is_empty(), "no remote control, no lock");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_multicast_lock_is_held_in_the_foreground_and_let_go_in_the_background() {
    let running = Running::start(|_| {}).await;
    let mut called = Vec::new();
    let handle = running.app.handle();
    set_foreground_with(&handle, Lifecycle::Background, |hold| called.push(hold));
    assert!(!handle
        .state::<RemoteService>()
        .wants_foreground
        .load(Ordering::SeqCst));
    set_foreground_with(&handle, Lifecycle::Foreground, |hold| called.push(hold));
    assert!(handle
        .state::<RemoteService>()
        .wants_foreground
        .load(Ordering::SeqCst));
    assert_eq!(called, [false, true]);
}

#[test]
fn ios_says_background_or_not() {
    assert_eq!(Lifecycle::from_background(true), Lifecycle::Background);
    assert_eq!(Lifecycle::from_background(false), Lifecycle::Foreground);
}

#[test]
fn only_ios_waits_and_only_until_the_user_has_opened_it() {
    assert!(waits_for_user(true, false));
    assert!(!waits_for_user(true, true));
    assert!(!waits_for_user(false, false));
    assert!(!waits_for_user(false, true));
}

/// Starts the service on loopback with nothing advertised, as a test's
/// stand-in for starting it on the network.
async fn start_on_loopback(app: &TestApp) -> Result<(), String> {
    start_on_loopback_in(app, app.app_dir(), &AtomicBool::new(false)).await
}

/// [`start_on_loopback`] with the key in `key_dir`, setting `browsed` when
/// the browse starts.
async fn start_on_loopback_in(
    app: &TestApp,
    key_dir: PathBuf,
    browsed: &AtomicBool,
) -> Result<(), String> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    start_on(
        &app.handle(),
        key_dir,
        listener,
        Box::new(|_: &Registration| None),
        || {
            browsed.store(true, Ordering::SeqCst);
            mpsc::unbounded_channel().1
        },
        target::Limits::STANDARD,
        Transfers::untracked(),
    )
}

#[tokio::test(flavor = "multi_thread")]
async fn opening_starts_remote_control_once_and_remembers_it() {
    let app = TestApp::new();
    assert!(!opened_before(&app.handle()));
    let mut multicast = Vec::new();
    open_with(&app.handle(), start_on_loopback(&app), |hold| {
        multicast.push(hold)
    })
    .await
    .unwrap();
    assert!(app.handle().try_state::<RemoteService>().is_some());
    assert!(
        opened_before(&app.handle()),
        "starts with the app from now on"
    );
    assert_eq!(multicast, [true], "holds the lock in the foreground");
    let text = std::fs::read_to_string(app.app_dir().join(SETTINGS_STORE_FILE)).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&text).unwrap()[OPENED_KEY],
        json!(true)
    );
    // Already running: nothing starts again.
    open_with(&app.handle(), async { panic!("started twice") }, |_| {
        panic!("held again")
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_that_fails_says_why_and_can_be_tried_again() {
    let app = TestApp::new();
    let failed = open_with(&app.handle(), async { Err("no port".to_owned()) }, |_| {
        panic!("no lock without remote control")
    })
    .await;
    assert_eq!(failed, Err("no port".to_owned()));
    assert!(app.handle().try_state::<RemoteService>().is_none());
    assert!(
        !opened_before(&app.handle()),
        "a failed start isn't remembered"
    );
    open_with(&app.handle(), start_on_loopback(&app), |_| {})
        .await
        .unwrap();
    assert!(app.handle().try_state::<RemoteService>().is_some());
    assert!(opened_before(&app.handle()));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_that_finishes_in_the_background_takes_no_lock() {
    let app = TestApp::new();
    let start = async {
        start_on_loopback(&app).await?;
        // The app went to the background meanwhile.
        app.handle().state::<RemoteService>().set_foreground(false);
        Ok(())
    };
    let mut multicast = Vec::new();
    open_with(&app.handle(), start, |hold| multicast.push(hold))
        .await
        .unwrap();
    assert!(multicast.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_that_fails_at_the_key_starts_no_browse() {
    let app = TestApp::new();
    // A file where the key's folder should be, so the key can't be saved.
    let blocked = app.app_dir().join("blocked");
    std::fs::create_dir_all(app.app_dir()).unwrap();
    std::fs::write(&blocked, b"not a folder").unwrap();
    let browsed = AtomicBool::new(false);
    let failed = start_on_loopback_in(&app, blocked, &browsed).await;
    assert!(failed.unwrap_err().contains("device key"));
    assert!(
        !browsed.load(Ordering::SeqCst),
        "no browse without remote control"
    );
    assert!(start_on_loopback_in(&app, app.app_dir(), &browsed)
        .await
        .is_ok());
    assert!(browsed.load(Ordering::SeqCst));
}

#[test]
fn the_launch_starts_it_unless_ios_waits_for_the_user() {
    let started = std::cell::Cell::new(0);
    let start = || {
        started.set(started.get() + 1);
        true
    };
    assert!(!start_at_launch_with(true, false, start), "iOS waits");
    assert_eq!(started.get(), 0);
    assert!(start_at_launch_with(true, true, start), "until opened once");
    assert!(
        start_at_launch_with(false, false, start),
        "elsewhere at once"
    );
    assert_eq!(started.get(), 2);
    assert!(
        !start_at_launch_with(false, false, || false),
        "says when it failed"
    );
}

/// The Mac controlling the TV, with an M3U provider the TV can load.
async fn mac_controls_tv_with_a_provider() -> (Running, Running, String) {
    let (url, _) = serve_routes(vec![route(
        "list.m3u",
        "200 OK",
        "#EXTM3U\n#EXTINF:-1 tvg-id=\"news.uk\",News\nhttp://127.0.0.1:9/1.ts\n",
    )]);
    let list = format!("{url}/list.m3u?password={}", test_server::password());
    let (mut mac, mut tv) = pair("always").await;
    {
        let state = mac.app.state();
        let cache = state.cache.lock().unwrap();
        cache
            .upsert_provider(&Provider {
                id: "m3u-home".into(),
                name: "Home".into(),
                provider_type: ProviderType::M3u,
                url: list.clone(),
                username: None,
                password: None,
                last_updated: None,
                channel_count: 1,
                epg_url: None,
            })
            .unwrap();
    }
    mac.event("remote://devices").await;
    let tv_id = tv.device_id().to_string();
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 1 }))
        .unwrap();
    let verifying = phase(&mut mac, "verifying").await;
    assert!(verifying["features"]
        .as_array()
        .unwrap()
        .contains(&json!("providers")));
    phase(&mut mac, "connected").await;
    let _ = &mut tv;
    (mac, tv, list)
}

/// The next `remote://transfer` event on the Mac with this `step`.
async fn transfer_step(mac: &mut Running, step: &str) -> Value {
    loop {
        let event = mac.event("remote://transfer").await;
        if event["step"] == json!(step) {
            return event;
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn every_controller_loads_the_providers_a_controller_sends() {
    let (mut mac, mut tv, _) = mac_controls_tv_with_a_provider().await;
    let mut phone = tv.phone().await;
    phone.connected().await;
    let send = {
        let handle = mac.app.handle();
        tokio::task::spawn_blocking(move || {
            crate::test_support::invoke_on(
                &handle,
                "remote_send_providers",
                json!({ "link": 1, "providerIds": ["m3u-home"], "keyServices": [] }),
            )
        })
    };
    let consent = tv.event("remote://consent").await;
    send.await.unwrap().unwrap();
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();

    let mut changes = Vec::new();
    phone
        .wait_for(|e| {
            if let Event::LibraryChanged(change) = e {
                changes.push(change.clone());
            }
            (changes.len() == 3).then_some(())
        })
        .await;
    assert_eq!(
        changes,
        [
            LibraryChange::Providers,
            LibraryChange::Channels,
            LibraryChange::History,
        ]
    );
    // The Mac that sent it shows the TV's library too.
    let changed = mac.event("remote://link-library-changed").await;
    assert_eq!(
        changed,
        json!({ "link": 1, "change": { "part": "providers" } })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn one_instance_sends_a_provider_to_another_after_its_own_allow() {
    let (mut mac, mut tv, list) = mac_controls_tv_with_a_provider().await;
    // Always allow let the Mac in without a dialog; providers still ask.
    let send = {
        let handle = mac.app.handle();
        tokio::task::spawn_blocking(move || {
            crate::test_support::invoke_on(
                &handle,
                "remote_send_providers",
                json!({ "link": 1, "providerIds": ["m3u-home"], "keyServices": [] }),
            )
        })
    };
    let consent = tv.event("remote://consent").await;
    assert_eq!(
        consent["asked"],
        json!({ "kind": "providers", "providers": [{ "name": "Home", "kind": "m3u" }] })
    );
    send.await.unwrap().unwrap();
    let pending = transfer_step(&mut mac, "pending").await;
    assert_eq!(pending["expiresInMs"], json!(30_000));
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();

    let added = tv.event("remote://providers-added").await;
    assert_eq!(added["names"], json!(["Home"]));
    loop {
        let done = transfer_step(&mut mac, "progress").await;
        if done["progress"]["state"] == json!("providersDone") {
            assert_eq!(
                done["progress"]["data"],
                json!({ "providers": [{ "name": "Home", "outcome": "added" }], "keys": [] })
            );
            break;
        }
    }
    let providers = tv
        .app
        .state()
        .cache
        .lock()
        .unwrap()
        .get_providers()
        .unwrap();
    assert_eq!(providers.len(), 1);
    assert_eq!(providers[0].name, "Home");
    assert_eq!(providers[0].url, list);
    assert_ne!(
        providers[0].id, "m3u-home",
        "the copy gets an id of its own"
    );
    let channels = tv
        .app
        .state()
        .cache
        .lock()
        .unwrap()
        .get_channels(&providers[0].id)
        .unwrap();
    assert_eq!(channels.len(), 1);
    loop {
        let event = tv.event("remote://transfer-target").await;
        if event["progress"]["state"] == json!("providersDone") {
            assert_eq!(event["kind"], json!("providers"));
            break;
        }
    }

    // Sending it again finds it there.
    let handle = mac.app.handle();
    tokio::task::spawn_blocking(move || {
        crate::test_support::invoke_on(
            &handle,
            "remote_send_providers",
            json!({ "link": 1, "providerIds": ["m3u-home"], "keyServices": [] }),
        )
    })
    .await
    .unwrap()
    .unwrap();
    let consent = tv.event("remote://consent").await;
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    loop {
        let done = transfer_step(&mut mac, "progress").await;
        if done["progress"]["state"] == json!("providersDone") {
            assert_eq!(
                done["progress"]["data"]["providers"][0]["outcome"],
                json!("exists")
            );
            break;
        }
    }
    assert_eq!(
        tv.app
            .state()
            .cache
            .lock()
            .unwrap()
            .get_providers()
            .unwrap()
            .len(),
        1
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_denied_provider_request_sends_no_login() {
    let (mut mac, mut tv, _) = mac_controls_tv_with_a_provider().await;
    let handle = mac.app.handle();
    tokio::task::spawn_blocking(move || {
        crate::test_support::invoke_on(
            &handle,
            "remote_send_providers",
            json!({ "link": 1, "providerIds": ["m3u-home"], "keyServices": [] }),
        )
    })
    .await
    .unwrap()
    .unwrap();
    let consent = tv.event("remote://consent").await;
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "deny" }),
    )
    .unwrap();
    let refused = transfer_step(&mut mac, "refused").await;
    assert_eq!(refused["code"], json!("denied"));
    assert!(tv
        .app
        .state()
        .cache
        .lock()
        .unwrap()
        .get_providers()
        .unwrap()
        .is_empty());
    // Control goes on.
    assert_eq!(mac.invoke("remote_link", json!({})).unwrap(), json!(1));
}

/// Waits for the results the Mac gets, and says what became of each key.
async fn key_results(mac: &mut Running) -> Value {
    loop {
        let done = transfer_step(mac, "progress").await;
        if done["progress"]["state"] == json!("providersDone") {
            return done["progress"]["data"]["keys"].clone();
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn one_instance_sends_its_keys_to_another_after_its_own_allow() {
    let (mut mac, mut tv, _) = mac_controls_tv_with_a_provider().await;
    for (command, key) in [
        ("set_omdb_api_key", "made-up-mac-omdb"),
        ("set_opensubtitles_api_key", "made-up-mac-subtitles"),
        ("set_gemini_api_key", "made-up-mac-gemini"),
    ] {
        mac.invoke(command, json!({ "key": key })).unwrap();
    }
    tv.invoke("set_omdb_api_key", json!({ "key": "made-up-tv-omdb" }))
        .unwrap();
    invoke_async(
        &mac,
        "remote_send_providers",
        json!({ "link": 1, "providerIds": ["m3u-home"], "keyServices": ["omdb", "gemini"] }),
    )
    .await
    .unwrap();

    // The dialog names the services, and which one it would replace.
    let consent = tv.event("remote://consent").await;
    let asked = json!({
        "kind": "providers",
        "providers": [{ "name": "Home", "kind": "m3u" }],
        "keys": [
            { "service": "omdb", "replaces": true },
            { "service": "gemini", "replaces": false },
        ],
    });
    assert_eq!(consent["asked"], asked);
    let pending = tv.invoke("remote_pending_consent", json!({})).unwrap();
    assert_eq!(pending["asked"], asked, "after a reload too");
    assert_eq!(
        tv.invoke("get_gemini_api_key", json!({})).unwrap(),
        Value::Null,
        "nothing is saved before Allow"
    );
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();

    assert_eq!(
        key_results(&mut mac).await,
        json!([
            { "service": "omdb", "outcome": "replaced" },
            { "service": "gemini", "outcome": "added" },
        ])
    );
    let added = tv.event("remote://providers-added").await;
    assert_eq!(added["names"], json!(["Home"]));
    assert_eq!(added["keys"], json!(["omdb", "gemini"]));
    assert!(!added.to_string().contains("made-up"), "{added}");
    let on_tv = |command| tv.invoke(command, json!({})).unwrap();
    assert_eq!(on_tv("get_omdb_api_key"), json!("made-up-mac-omdb"));
    assert_eq!(on_tv("get_gemini_api_key"), json!("made-up-mac-gemini"));
    assert_eq!(
        on_tv("get_opensubtitles_api_key"),
        Value::Null,
        "the one that wasn't picked stays here"
    );

    // Sent again on their own, they're the same, and the TV says nothing.
    tv.unclaimed
        .retain(|(name, _)| name != "remote://providers-added");
    invoke_async(
        &mac,
        "remote_send_providers",
        json!({ "link": 1, "providerIds": [], "keyServices": ["omdb"] }),
    )
    .await
    .unwrap();
    let consent = tv.event("remote://consent").await;
    assert_eq!(consent["asked"]["providers"], json!([]));
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    assert_eq!(
        key_results(&mut mac).await,
        json!([{ "service": "omdb", "outcome": "same" }])
    );
    assert!(!tv.has_had("remote://providers-added"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_key_removed_before_the_allow_failed_and_the_rest_go() {
    let (mut mac, mut tv, _) = mac_controls_tv_with_a_provider().await;
    mac.invoke("set_omdb_api_key", json!({ "key": "made-up-omdb" }))
        .unwrap();
    mac.invoke("set_gemini_api_key", json!({ "key": "made-up-gemini" }))
        .unwrap();
    invoke_async(
        &mac,
        "remote_send_providers",
        json!({ "link": 1, "providerIds": [], "keyServices": ["omdb", "gemini"] }),
    )
    .await
    .unwrap();
    let consent = tv.event("remote://consent").await;
    mac.invoke("set_omdb_api_key", json!({ "key": "" }))
        .unwrap();
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    assert_eq!(
        key_results(&mut mac).await,
        json!([
            { "service": "omdb", "outcome": "failed" },
            { "service": "gemini", "outcome": "added" },
        ])
    );
    let added = tv.event("remote://providers-added").await;
    assert_eq!(added["keys"], json!(["gemini"]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_denied_request_saves_no_key() {
    let (mut mac, mut tv, _) = mac_controls_tv_with_a_provider().await;
    mac.invoke("set_omdb_api_key", json!({ "key": "made-up-omdb" }))
        .unwrap();
    invoke_async(
        &mac,
        "remote_send_providers",
        json!({ "link": 1, "providerIds": [], "keyServices": ["omdb"] }),
    )
    .await
    .unwrap();
    let consent = tv.event("remote://consent").await;
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "deny" }),
    )
    .unwrap();
    let refused = transfer_step(&mut mac, "refused").await;
    assert_eq!(refused["code"], json!("denied"));
    assert!(!refused.to_string().contains("made-up"), "{refused}");
    assert_eq!(
        tv.invoke("get_omdb_api_key", json!({})).unwrap(),
        Value::Null
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn sending_needs_a_link_and_something_picked() {
    let (mac, _tv, _) = mac_controls_tv_with_a_provider().await;
    assert_eq!(
        mac.invoke(
            "remote_send_providers",
            json!({ "link": 9, "providerIds": ["m3u-home"], "keyServices": [] })
        ),
        Err(json!("Not connected to that device."))
    );
    assert_eq!(
        mac.invoke(
            "remote_send_providers",
            json!({ "link": 1, "providerIds": [], "keyServices": [] })
        ),
        Err(json!("Pick something to send."))
    );
    mac.invoke("remote_cancel_transfer", json!({ "link": 1 }))
        .unwrap();
}

/// One Xtream account with two movies, on a device whose provider id is
/// `prefix`, so two devices share the account but not the ids.
fn add_panel(running: &Running, prefix: &str) {
    let state = running.app.state();
    let cache = state.cache.lock().unwrap();
    cache
        .upsert_provider(&Provider {
            id: prefix.into(),
            name: "Panel".into(),
            provider_type: ProviderType::Xtream,
            url: "http://panel.example:8080".into(),
            username: Some("viewer".into()),
            password: Some(test_server::password()),
            last_updated: None,
            channel_count: 1,
            epg_url: None,
        })
        .unwrap();
    cache
        .save_channels(
            prefix,
            &[
                Channel {
                    id: format!("{prefix}-movie-8"),
                    name: "Heat".into(),
                    url: "http://panel.example:8080/movie/8.mkv".into(),
                    group_title: "Films".into(),
                    content_type: "movie".into(),
                    ..Channel::default()
                },
                Channel {
                    id: format!("{prefix}-movie-9"),
                    name: "Ronin".into(),
                    url: "http://panel.example:8080/movie/9.mkv".into(),
                    group_title: "Films".into(),
                    content_type: "movie".into(),
                    ..Channel::default()
                },
            ],
        )
        .unwrap();
}

/// The Mac controlling the TV, both with the same account.
async fn history_pair() -> (Running, Running) {
    let (mut mac, mut tv) = pair("always").await;
    add_panel(&mac, "xt-mac");
    add_panel(&tv, "xt-tv");
    mac.event("remote://devices").await;
    let tv_id = tv.device_id().to_string();
    mac.invoke("remote_connect", json!({ "deviceId": tv_id, "link": 1 }))
        .unwrap();
    let verifying = phase(&mut mac, "verifying").await;
    assert!(verifying["features"]
        .as_array()
        .unwrap()
        .contains(&json!("history")));
    phase(&mut mac, "connected").await;
    let _ = &mut tv;
    (mac, tv)
}

fn watch(running: &Running, channel_id: &str, position: f64) {
    let state = running.app.state();
    let cache = state.cache.lock().unwrap();
    cache
        .record_play_start(channel_id, "Heat", None, "movie")
        .unwrap();
    cache
        .save_playback_position("movie:heat", position, 6000.0)
        .unwrap();
}

/// Watches Ronin after Heat, so the item watched last isn't the one the
/// player has open.
async fn watch_ronin_later(running: &Running, prefix: &str) {
    // History keeps whole seconds.
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let state = running.app.state();
    let cache = state.cache.lock().unwrap();
    cache
        .record_play_start(&format!("{prefix}-movie-9"), "Ronin", None, "movie")
        .unwrap();
}

fn position_of(running: &Running) -> Option<f64> {
    running
        .app
        .state()
        .cache
        .lock()
        .unwrap()
        .get_playback_position("movie:heat")
        .unwrap()
        .map(|p| p.position_seconds)
}

/// Runs a command on a blocking thread, as the webview's calls run.
async fn invoke_async(
    running: &Running,
    command: &'static str,
    args: Value,
) -> Result<Value, Value> {
    let handle = running.app.handle();
    tokio::task::spawn_blocking(move || crate::test_support::invoke_on(&handle, command, args))
        .await
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn history_sent_to_another_instance_resumes_there() {
    let (mut mac, mut tv) = history_pair().await;
    watch(&mac, "xt-mac-movie-8", 1234.0);
    watch_ronin_later(&mac, "xt-mac").await;
    mac.invoke("toggle_favorite", json!({ "channelId": "xt-mac-movie-9" }))
        .unwrap();
    invoke_async(
        &mac,
        "remote_ask_history",
        json!({ "link": 1, "direction": "send",
                "what": { "history": true, "favorites": true, "pins": true },
                "playing": "xt-mac-movie-8" }),
    )
    .await
    .unwrap();
    let consent = tv.event("remote://consent").await;
    assert_eq!(consent["asked"]["kind"], json!("history"));
    assert_eq!(consent["asked"]["direction"], json!("send"));
    assert_eq!(consent["asked"]["counts"]["history"], json!(2));
    // A cancel for another link leaves this one alone.
    mac.invoke("remote_cancel_transfer", json!({ "link": 2 }))
        .unwrap();
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    // The Mac says it's sending as soon as it's allowed.
    let granted = transfer_step(&mut mac, "granted").await;
    assert!(granted["transfer"].is_string());

    let imported = tv.event("remote://history-imported").await;
    assert_eq!(imported["report"]["history"]["added"], json!(2));
    // The one playing, not the one watched last.
    assert_eq!(imported["channel"]["id"], json!("xt-tv-movie-8"));
    assert_eq!(imported["report"]["resume"]["position"], json!(1234.0));
    assert_eq!(position_of(&tv), Some(1234.0));
    assert_eq!(imported["favorites"], json!(["xt-tv-movie-9"]));
    // The Mac shows the TV's library, so it loads what an import adds.
    assert_eq!(
        changed_parts(&mut mac, 3).await,
        ["history", "channels", "pinnedGroups"]
    );
    loop {
        let event = transfer_step(&mut mac, "progress").await;
        if event["progress"]["state"] == json!("done") {
            assert_eq!(event["progress"]["data"]["positions"]["added"], json!(1));
            break;
        }
    }
    // Both kept running for it while it ran, and let go once it was done.
    assert_eq!(*lock(&mac.kept), [true, false]);
    until_kept(&tv, &[true, false]).await;
}

/// The next `count` parts of the controlled device's library that changed.
async fn changed_parts(running: &mut Running, count: usize) -> Vec<String> {
    let mut parts = Vec::new();
    for _ in 0..count {
        let changed = running.event("remote://link-library-changed").await;
        parts.push(changed["change"]["part"].as_str().unwrap().to_owned());
    }
    parts
}

#[tokio::test(flavor = "multi_thread")]
async fn an_import_without_favorites_leaves_the_channels_alone() {
    let (mut mac, mut tv) = history_pair().await;
    watch(&mac, "xt-mac-movie-8", 1234.0);
    ask_all(&mac, "send").await.unwrap();
    let consent = tv.event("remote://consent").await;
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    let imported = tv.event("remote://history-imported").await;
    assert_eq!(imported["favorites"], json!([]));
    assert_eq!(
        changed_parts(&mut mac, 2).await,
        ["history", "pinnedGroups"]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_library_is_read_while_the_user_decides() {
    let (mut running, ..) = with_series().await;
    let mut phone = running.phone().await;
    phone.pending().await;
    running.event("remote://consent").await;
    let state = running.app.state();
    let deadline = std::time::Instant::now() + WAIT;
    while !state.shared.is_kept() {
        assert!(std::time::Instant::now() < deadline, "never read");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_downloads_episodes_reach_every_controller() {
    let running = Running::start(|_| {}).await;
    let mut phone = connected(&running).await;
    let episode = |id: &str| {
        json!({ "id": id, "name": "The Show S01E01", "url": "http://127.0.0.1:9/1.mkv",
                "logoUrl": null, "groupTitle": "", "tvgId": null, "tvgName": null,
                "isFavorite": false, "contentType": "series", "sources": [] })
    };
    let about = |args: Value| {
        let mut all = json!({ "seriesChannelId": "s1", "seriesTitle": "The Show" });
        all.as_object_mut()
            .unwrap()
            .extend(args.as_object().unwrap().clone());
        all
    };
    running
        .invoke(
            "enqueue_episode_download",
            about(json!({ "episode": episode("e1") })),
        )
        .unwrap();
    running
        .invoke(
            "enqueue_episodes_batch",
            about(json!({ "episodes": [episode("e2"), episode("e3")] })),
        )
        .unwrap();
    let mut changes = Vec::new();
    phone
        .wait_for(|e| {
            if let Event::LibraryChanged(change) = e {
                changes.push(change.clone());
            }
            (changes.len() == 2).then_some(())
        })
        .await;
    assert_eq!(changes, [LibraryChange::Channels, LibraryChange::Channels]);
    let channels = ask_library(&mut phone, LibraryCall::Channels).await;
    assert_eq!(channels.as_array().unwrap().len(), 3);
}

/// Waits until `running` asked the system exactly `asked`, in order.
async fn until_kept(running: &Running, asked: &[bool]) {
    let deadline = tokio::time::Instant::now() + WAIT;
    while *lock(&running.kept) != asked {
        assert!(
            tokio::time::Instant::now() < deadline,
            "asked {:?}",
            lock(&running.kept)
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn history_imported_from_another_instance_waits_for_the_preview() {
    let (mut mac, mut tv) = history_pair().await;
    watch(&tv, "xt-tv-movie-8", 2000.0);
    watch_ronin_later(&tv, "xt-tv").await;
    invoke_async(
        &mac,
        "remote_ask_history",
        json!({ "link": 1, "direction": "import",
                "what": { "history": true, "favorites": false, "pins": false } }),
    )
    .await
    .unwrap();
    let consent = tv.event("remote://consent").await;
    assert_eq!(consent["asked"]["direction"], json!("import"));
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    // The TV's player saves where it is before the export.
    tv.event("remote://save-progress").await;
    tv.invoke(
        "remote_progress_saved",
        json!({ "playing": "xt-tv-movie-8" }),
    )
    .unwrap();
    let preview = transfer_step(&mut mac, "preview").await;
    assert_eq!(preview["counts"]["history"], json!(2));
    assert_eq!(
        position_of(&mac),
        None,
        "nothing is written before the start"
    );
    mac.invoke(
        "remote_start_import",
        json!({ "link": 1, "transfer": preview["transfer"] }),
    )
    .unwrap();
    let imported = mac.event("remote://history-imported").await;
    // The one the TV's player said it has open, not the one watched last.
    assert_eq!(imported["channel"]["id"], json!("xt-mac-movie-8"));
    assert_eq!(position_of(&mac), Some(2000.0));
    loop {
        let event = tv.event("remote://transfer-target").await;
        if event["progress"]["state"] == json!("done") {
            assert_eq!(event["kind"], json!("history"));
            break;
        }
    }
    // Done, so the next transfer can be asked for, either way.
    ask_all(&mac, "send").await.unwrap();
    tv.event("remote://consent").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_denied_history_transfer_writes_nothing() {
    let (mut mac, mut tv) = history_pair().await;
    watch(&mac, "xt-mac-movie-8", 1234.0);
    invoke_async(
        &mac,
        "remote_ask_history",
        json!({ "link": 1, "direction": "send",
                "what": { "history": true, "favorites": true, "pins": true } }),
    )
    .await
    .unwrap();
    let consent = tv.event("remote://consent").await;
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "deny" }),
    )
    .unwrap();
    let refused = transfer_step(&mut mac, "refused").await;
    assert_eq!(refused["code"], json!("denied"));
    assert_eq!(position_of(&tv), None);
    // Kept running while the TV asked, and not after the denial; the TV
    // never started one.
    assert_eq!(*lock(&mac.kept), [true, false]);
    assert!(lock(&tv.kept).is_empty());
    // The pause after the denial may turn the next one away on the TV, but this
    // device no longer thinks one is waiting.
    assert_ne!(
        ask_all(&mac, "send").await,
        Err(json!("Another transfer with that device is going on."))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn asking_for_history_needs_a_link_and_something_to_copy() {
    let (mac, _tv) = history_pair().await;
    assert_eq!(
        mac.invoke(
            "remote_ask_history",
            json!({ "link": 1, "direction": "send",
                    "what": { "history": false, "favorites": false, "pins": false } })
        ),
        Err(json!("Pick something to copy."))
    );
    assert_eq!(
        mac.invoke(
            "remote_ask_history",
            json!({ "link": 9, "direction": "import", "what": { "history": true } })
        ),
        Err(json!("Not connected to that device."))
    );
    assert_eq!(
        mac.invoke("remote_start_import", json!({ "link": 9, "transfer": "t" })),
        Err(json!("Not connected to that device."))
    );
    // A save no export waits for goes nowhere.
    mac.invoke("remote_progress_saved", json!({ "playing": null }))
        .unwrap();
}

impl Running {
    /// Whether an event called `name` came, looking at what came so far
    /// without waiting.
    fn has_had(&mut self, name: &str) -> bool {
        while let Ok(event) = self.events.try_recv() {
            self.unclaimed.push(event);
        }
        self.unclaimed.iter().any(|(got, _)| got == name)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_send_cancelled_while_it_waits_for_the_cache_never_asks() {
    let (mac, mut tv, _) = mac_controls_tv_with_a_provider().await;
    // Another thread holds the cache, as a refresh would.
    let (locked, release) = (
        std::sync::mpsc::channel::<()>(),
        std::sync::mpsc::channel::<()>(),
    );
    let (locked_tx, locked_rx) = locked;
    let (release_tx, release_rx) = release;
    let holder = mac.app.handle();
    let holding = std::thread::spawn(move || {
        let state = holder.state::<AppState>();
        let _held = state.cache.lock().unwrap();
        locked_tx.send(()).unwrap();
        release_rx.recv().unwrap();
    });
    locked_rx.recv().unwrap();
    let handle = mac.app.handle();
    let send = tokio::task::spawn_blocking(move || {
        crate::test_support::invoke_on(
            &handle,
            "remote_send_providers",
            json!({ "link": 1, "providerIds": ["m3u-home"], "keyServices": [] }),
        )
    });
    // The send is waiting on the cache when the user cancels.
    tokio::time::sleep(Duration::from_millis(100)).await;
    mac.invoke("remote_cancel_transfer", json!({ "link": 1 }))
        .unwrap();
    release_tx.send(()).unwrap();
    holding.join().unwrap();
    assert_eq!(send.await.unwrap(), Err(json!("Cancelled.")));
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!tv.has_had("remote://consent"));
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_a_waiting_send_takes_the_dialog_down_and_saves_nothing() {
    let (mac, mut tv, _) = mac_controls_tv_with_a_provider().await;
    invoke_async(
        &mac,
        "remote_send_providers",
        json!({ "link": 1, "providerIds": ["m3u-home"], "keyServices": [] }),
    )
    .await
    .unwrap();
    let consent = tv.event("remote://consent").await;
    mac.invoke("remote_cancel_transfer", json!({ "link": 1 }))
        .unwrap();
    let hidden = tv.event("remote://consent-hidden").await;
    assert_eq!(hidden["request"], consent["request"]);
    assert!(tv
        .app
        .state()
        .cache
        .lock()
        .unwrap()
        .get_providers()
        .unwrap()
        .is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_provider_removed_before_the_allow_sends_nothing() {
    let (mut mac, mut tv, _) = mac_controls_tv_with_a_provider().await;
    invoke_async(
        &mac,
        "remote_send_providers",
        json!({ "link": 1, "providerIds": ["m3u-home"], "keyServices": [] }),
    )
    .await
    .unwrap();
    let consent = tv.event("remote://consent").await;
    mac.app
        .state()
        .cache
        .lock()
        .unwrap()
        .remove_provider("m3u-home")
        .unwrap();
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    let refused = transfer_step(&mut mac, "refused").await;
    assert_eq!(refused["code"], json!("failed"));
    assert!(tv
        .app
        .state()
        .cache
        .lock()
        .unwrap()
        .get_providers()
        .unwrap()
        .is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn after_a_denial_the_same_providers_can_be_sent_again() {
    let (mut mac, mut tv, _) = mac_controls_tv_with_a_provider().await;
    let args = || json!({ "link": 1, "providerIds": ["m3u-home"], "keyServices": [] });
    invoke_async(&mac, "remote_send_providers", args())
        .await
        .unwrap();
    let consent = tv.event("remote://consent").await;
    // A second send while the first waits is refused here.
    assert_eq!(
        invoke_async(&mac, "remote_send_providers", args()).await,
        Err(json!("Another transfer with that device is going on."))
    );
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "deny" }),
    )
    .unwrap();
    transfer_step(&mut mac, "refused").await;
    // The pause after the denial turns the next one away on the TV, but this
    // device no longer thinks one is waiting.
    let again = invoke_async(&mac, "remote_send_providers", args()).await;
    assert_ne!(
        again,
        Err(json!("Another transfer with that device is going on."))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_history_send_cancelled_while_it_counts_never_asks() {
    let (mac, mut tv) = history_pair().await;
    let (locked_tx, locked_rx) = std::sync::mpsc::channel::<()>();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let holder = mac.app.handle();
    let holding = std::thread::spawn(move || {
        let state = holder.state::<AppState>();
        let _held = state.cache.lock().unwrap();
        locked_tx.send(()).unwrap();
        release_rx.recv().unwrap();
    });
    locked_rx.recv().unwrap();
    let ask = invoke_async(
        &mac,
        "remote_ask_history",
        json!({ "link": 1, "direction": "send",
                "what": { "history": true, "favorites": true, "pins": true } }),
    );
    let cancel = async {
        // The ask is counting, waiting on the cache, when the user cancels.
        tokio::time::sleep(Duration::from_millis(100)).await;
        mac.invoke("remote_cancel_transfer", json!({ "link": 1 }))
            .unwrap();
        release_tx.send(()).unwrap();
    };
    let (asked, ()) = tokio::join!(ask, cancel);
    holding.join().unwrap();
    assert_eq!(asked, Err(json!("Cancelled.")));
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!tv.has_had("remote://consent"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_history_ask_while_one_waits_is_busy_and_leaves_the_first() {
    let (mac, mut tv) = history_pair().await;
    watch(&mac, "xt-mac-movie-8", 1234.0);
    watch_ronin_later(&mac, "xt-mac").await;
    let what = json!({ "history": true, "favorites": true, "pins": true });
    invoke_async(
        &mac,
        "remote_ask_history",
        json!({ "link": 1, "direction": "send", "what": what, "playing": "xt-mac-movie-8" }),
    )
    .await
    .unwrap();
    let consent = tv.event("remote://consent").await;
    assert_eq!(
        invoke_async(
            &mac,
            "remote_ask_history",
            json!({ "link": 1, "direction": "import", "what": what }),
        )
        .await,
        Err(json!("Another transfer with that device is going on."))
    );
    // The first still carries the channel the player had open.
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    let imported = tv.event("remote://history-imported").await;
    assert_eq!(imported["channel"]["id"], json!("xt-tv-movie-8"));
}

/// Asks for a history transfer of everything, as the webview does.
async fn ask_all(mac: &Running, direction: &str) -> Result<Value, Value> {
    invoke_async(
        mac,
        "remote_ask_history",
        json!({ "link": 1, "direction": direction,
                "what": { "history": true, "favorites": true, "pins": true } }),
    )
    .await
}

#[tokio::test(flavor = "multi_thread")]
async fn a_history_ask_refused_as_busy_doesnt_hold_up_the_next() {
    let (mut mac, mut tv) = history_pair().await;
    watch(&mac, "xt-mac-movie-8", 1234.0);
    ask_all(&mac, "send").await.unwrap();
    let consent = tv.event("remote://consent").await;
    // The TV's cache is busy, so it's still writing when the Mac asks again.
    let (locked_tx, locked_rx) = std::sync::mpsc::channel::<()>();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let holder = tv.app.handle();
    let holding = std::thread::spawn(move || {
        let state = holder.state::<AppState>();
        let _held = state.cache.lock().unwrap();
        locked_tx.send(()).unwrap();
        release_rx.recv().unwrap();
    });
    locked_rx.recv().unwrap();
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    transfer_step(&mut mac, "granted").await;
    assert_eq!(
        ask_all(&mac, "import").await,
        Err(json!("Another transfer with that device is going on."))
    );
    release_tx.send(()).unwrap();
    holding.join().unwrap();
    loop {
        let event = transfer_step(&mut mac, "progress").await;
        if event["progress"]["state"] == json!("done") {
            break;
        }
    }
    // The refused ask left nothing behind, so the next one asks again.
    ask_all(&mac, "send").await.unwrap();
    tv.event("remote://consent").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_history_counts_are_what_a_send_would_carry() {
    let (mac, _tv) = history_pair().await;
    watch(&mac, "xt-mac-movie-8", 1234.0);
    let counts = invoke_async(
        &mac,
        "remote_history_counts",
        json!({ "what": { "history": true, "favorites": false, "pins": false } }),
    )
    .await
    .unwrap();
    assert_eq!(counts["history"], json!(1));
    assert_eq!(counts["positions"], json!(1));
}

/// Asks the TV to take the Mac's provider, as the webview does.
async fn send_home(mac: &Running) -> Result<Value, Value> {
    invoke_async(
        mac,
        "remote_send_providers",
        json!({ "link": 1, "providerIds": ["m3u-home"], "keyServices": [] }),
    )
    .await
}

fn tv_providers(tv: &Running) -> usize {
    tv.app
        .state()
        .cache
        .lock()
        .unwrap()
        .get_providers()
        .unwrap()
        .len()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_second_send_while_one_waits_is_busy_and_leaves_the_first() {
    let (mut mac, mut tv, _) = mac_controls_tv_with_a_provider().await;
    send_home(&mac).await.unwrap();
    let consent = tv.event("remote://consent").await;
    assert_eq!(
        send_home(&mac).await,
        Err(json!("Another transfer with that device is going on."))
    );
    // The first one still goes once it's allowed.
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    loop {
        let done = transfer_step(&mut mac, "progress").await;
        if done["progress"]["state"] == json!("providersDone") {
            break;
        }
    }
    assert_eq!(tv_providers(&tv), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancel_on_another_link_leaves_a_send_alone() {
    let (mut mac, mut tv, _) = mac_controls_tv_with_a_provider().await;
    send_home(&mac).await.unwrap();
    let consent = tv.event("remote://consent").await;
    mac.invoke("remote_cancel_transfer", json!({ "link": 2 }))
        .unwrap();
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    loop {
        let done = transfer_step(&mut mac, "progress").await;
        if done["progress"]["state"] == json!("providersDone") {
            break;
        }
    }
    assert_eq!(tv_providers(&tv), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_send_refused_as_busy_doesnt_hold_up_the_next() {
    let (mut mac, mut tv, _) = mac_controls_tv_with_a_provider().await;
    send_home(&mac).await.unwrap();
    let consent = tv.event("remote://consent").await;
    // The TV's cache is busy, so it's still saving when the Mac asks again.
    let (locked_tx, locked_rx) = std::sync::mpsc::channel::<()>();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let holder = tv.app.handle();
    let holding = std::thread::spawn(move || {
        let state = holder.state::<AppState>();
        let _held = state.cache.lock().unwrap();
        locked_tx.send(()).unwrap();
        release_rx.recv().unwrap();
    });
    locked_rx.recv().unwrap();
    tv.invoke(
        "remote_answer_consent",
        json!({ "request": consent["request"], "answer": "allow" }),
    )
    .unwrap();
    loop {
        let step = transfer_step(&mut mac, "progress").await;
        if step["progress"]["state"] == json!("saving") {
            break;
        }
    }
    assert_eq!(
        send_home(&mac).await,
        Err(json!("Another transfer with that device is going on."))
    );
    release_tx.send(()).unwrap();
    holding.join().unwrap();
    loop {
        let done = transfer_step(&mut mac, "progress").await;
        if done["progress"]["state"] == json!("providersDone") {
            break;
        }
    }
    // The refused send left nothing behind, so the next one asks again.
    send_home(&mac).await.unwrap();
    tv.event("remote://consent").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_transfer_that_ends_however_it_ends_frees_the_link_for_the_next() {
    let running = Running::start(|_| {}).await;
    let own = DeviceKey::generate().device_id();
    let device = DeviceKey::generate().device_id();
    let host = TauriLinkHost {
        transfers: Arc::new(Transfers::untracked()),
        app: running.app.handle(),
        devices: Arc::new(Mutex::new(Devices::new(own))),
        link: Arc::new(Mutex::new(Some(LinkHandle::detached(2, device.clone())))),
        throttle: Arc::new(Mutex::new(Throttle::default())),
        sending: Arc::new(Mutex::new(None)),
        history: Arc::new(Mutex::new(None)),
    };
    let progress = |progress: Progress| TransferUpdate::Progress {
        transfer: "t".into(),
        progress,
    };
    let waiting = |host: &TauriLinkHost<_>| {
        *host.sending.lock().unwrap() = Some((2, (vec!["p".into()], vec![])));
        *host.history.lock().unwrap() = Some((2, Some("ch".into())));
    };
    let held = |host: &TauriLinkHost<_>| {
        (
            host.sending.lock().unwrap().is_some(),
            host.history.lock().unwrap().is_some(),
        )
    };
    // Still going: the slots stay.
    waiting(&host);
    host.transfer(2, &device, &progress(Progress::Saving));
    assert_eq!(held(&host), (true, true));
    // Any end frees them, a failure before the export too.
    for end in [
        TransferUpdate::Refused(ErrorCode::Denied),
        progress(Progress::Failed(ErrorCode::Invalid)),
        progress(Progress::Done(Box::default())),
        progress(Progress::ProvidersDone(SavedHere::default())),
    ] {
        waiting(&host);
        host.transfer(2, &device, &end);
        assert_eq!(held(&host), (false, false), "{end:?}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_ask_that_fails_to_go_out_leaves_nothing_waiting() {
    let running = Running::start(|app| {
        app.state()
            .cache
            .lock()
            .unwrap()
            .upsert_provider(&Provider {
                id: "p1".into(),
                name: "Mine".into(),
                provider_type: ProviderType::Xtream,
                url: "http://iptv.example:8080".into(),
                username: Some("made-up-user".into()),
                password: Some("made-up-password".into()),
                last_updated: None,
                channel_count: 0,
                epg_url: None,
            })
            .unwrap();
    })
    .await;
    // A link whose task is gone: every ask fails, and no transfer starts
    // whose end could free anything.
    let device = DeviceKey::generate().device_id();
    {
        let handle = running.app.handle();
        let service = handle.state::<RemoteService>();
        *service.link.lock().unwrap() = Some(LinkHandle::detached(1, device));
    }
    let gone = Err(json!("Not connected to that device."));
    for _ in 0..2 {
        let sent = invoke_async(
            &running,
            "remote_send_providers",
            json!({ "link": 1, "providerIds": ["p1"], "keyServices": [] }),
        )
        .await;
        assert_eq!(sent, gone);
        let asked = invoke_async(
            &running,
            "remote_ask_history",
            json!({ "link": 1, "direction": "send",
                    "what": { "history": true, "favorites": true, "pins": true } }),
        )
        .await;
        assert_eq!(asked, gone);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_that_closes_lets_go_of_its_transfer() {
    let running = Running::start(|_| {}).await;
    let own = DeviceKey::generate().device_id();
    let device = DeviceKey::generate().device_id();
    let kept = Arc::new(Mutex::new(Vec::new()));
    let keep = kept.clone();
    let host = TauriLinkHost {
        transfers: Arc::new(Transfers::new(Box::new(move |on| lock(&keep).push(on)))),
        app: running.app.handle(),
        devices: Arc::new(Mutex::new(Devices::new(own))),
        link: Arc::new(Mutex::new(Some(LinkHandle::detached(1, device.clone())))),
        throttle: Arc::new(Mutex::new(Throttle::default())),
        sending: Arc::new(Mutex::new(None)),
        history: Arc::new(Mutex::new(None)),
    };
    host.transfer(1, &device, &TransferUpdate::Pending { expires_in: 30 });
    assert_eq!(*lock(&kept), [true]);
    host.phase(
        1,
        &device,
        &Phase::Closed {
            reason: super::link::Ended::Left,
        },
    );
    assert_eq!(*lock(&kept), [true, false]);
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_while_the_other_device_asks_lets_go_at_once() {
    let (mac, mut tv) = history_pair().await;
    watch(&mac, "xt-mac-movie-8", 1234.0);
    invoke_async(
        &mac,
        "remote_ask_history",
        json!({ "link": 1, "direction": "send",
                "what": { "history": true, "favorites": true, "pins": true } }),
    )
    .await
    .unwrap();
    tv.event("remote://consent").await;
    until_kept(&mac, &[true]).await;
    mac.invoke("remote_cancel_transfer", json!({ "link": 1 }))
        .unwrap();
    until_kept(&mac, &[true, false]).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn leaving_the_link_while_the_other_device_asks_lets_go() {
    let (mac, mut tv) = history_pair().await;
    watch(&mac, "xt-mac-movie-8", 1234.0);
    invoke_async(
        &mac,
        "remote_ask_history",
        json!({ "link": 1, "direction": "send",
                "what": { "history": true, "favorites": true, "pins": true } }),
    )
    .await
    .unwrap();
    tv.event("remote://consent").await;
    until_kept(&mac, &[true]).await;
    invoke_async(&mac, "remote_leave", json!({ "link": 1 }))
        .await
        .unwrap();
    until_kept(&mac, &[true, false]).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_that_ends_takes_its_transfers_along() {
    let running = Running::start(|_| {}).await;
    let kept = Arc::new(Mutex::new(Vec::new()));
    let keep = kept.clone();
    let host = TauriHost {
        transfers: Arc::new(Transfers::new(Box::new(move |on| lock(&keep).push(on)))),
        app: running.app.handle(),
        advertiser: Box::new(|_: &Registration| None),
        advertisement: Mutex::new(None),
        episodes: Mutex::new(VecDeque::new()),
        raised: Mutex::new(None),
        fetches: Mutex::new(Bucket::full()),
        loading: Gates::default(),
        prompt: Arc::new(Mutex::new(None)),
        progress: Arc::new(Mutex::new(None)),
    };
    let phone = DeviceKey::generate().device_id();
    let mac = DeviceKey::generate().device_id();
    let session = |device: &DeviceId| SessionInfo {
        session_id: "s".into(),
        device_id: device.clone(),
        name: "Phone".into(),
        device_type: DeviceType::Iphone,
        connected: false,
    };
    host.transfer(&TransferEvent {
        device_id: phone.to_string(),
        name: "Phone".into(),
        transfer: "t".into(),
        kind: mvp_core::remote::message::RequestKind::History,
        progress: Progress::Receiving { received: 1 },
    });
    assert_eq!(*lock(&kept), [true]);
    // Still a session, waiting to resume: the transfer may still finish.
    host.sessions_changed(&[session(&phone), session(&mac)]);
    assert_eq!(*lock(&kept), [true]);
    // A transfer this device asked for, on its own link, isn't the
    // sessions' to end.
    host.transfers.set("link:4", true);
    // Gone, as after Never allow or a new identity, with no word about it.
    host.sessions_changed(&[session(&mac)]);
    assert_eq!(*lock(&kept), [true], "the link's still runs");
    host.transfers.set("link:4", false);
    assert_eq!(*lock(&kept), [true, false]);
}

#[test]
fn a_target_key_names_its_device_and_no_other_key_does() {
    let key = target_key("abc", "t-1");
    assert_eq!(target_key_device(&key), Some("abc"));
    assert_eq!(target_key_device(&link_key(4)), None);
    assert_eq!(target_key_device("in:nocolon"), None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_late_close_from_an_old_link_leaves_the_new_links_transfer_alone() {
    let running = Running::start(|_| {}).await;
    let own = DeviceKey::generate().device_id();
    let device = DeviceKey::generate().device_id();
    let kept = Arc::new(Mutex::new(Vec::new()));
    let keep = kept.clone();
    let host = TauriLinkHost {
        transfers: Arc::new(Transfers::new(Box::new(move |on| lock(&keep).push(on)))),
        app: running.app.handle(),
        devices: Arc::new(Mutex::new(Devices::new(own))),
        link: Arc::new(Mutex::new(Some(LinkHandle::detached(2, device.clone())))),
        throttle: Arc::new(Mutex::new(Throttle::default())),
        sending: Arc::new(Mutex::new(None)),
        history: Arc::new(Mutex::new(None)),
    };
    host.transfer(2, &device, &TransferUpdate::Pending { expires_in: 30 });
    // Link 1, which link 2 replaced, says it closed only now.
    host.phase(
        1,
        &device,
        &Phase::Closed {
            reason: super::link::Ended::Left,
        },
    );
    assert_eq!(*lock(&kept), [true], "link 2's transfer still runs");
    assert_ne!(link_key(1), link_key(2));
}
