// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

use super::*;
use crate::remote::catalog::CatalogQuery;
use serde_json::json;

fn bytes(value: serde_json::Value) -> Vec<u8> {
    serde_json::to_vec(&value).unwrap()
}

#[test]
fn every_message_carries_the_format_version() {
    let value: serde_json::Value = serde_json::from_slice(&encode(&Message::Ping)).unwrap();
    assert_eq!(value, json!({"v": 1, "type": "ping"}));
}

#[test]
fn messages_read_back() {
    let messages = [
        Message::Request {
            kind: RequestKind::Control,
            resume: Some("ab".into()),
            id: None,
            direction: None,
            what: None,
            counts: None,
            providers: None,
            keys: None,
        },
        Message::Pending { expires_in: 30, re: None },
        Message::Closed {
            reason: CloseReason::NotDiscoverable,
        },
        Message::Command {
            id: 3,
            command: Command::Seek {
                item_id: "m".into(),
                to: None,
                by: Some(-10.0),
            },
        },
        Message::Command {
            id: 4,
            command: Command::Subtitle {
                item_id: "m".into(),
                track_id: None,
            },
        },
        Message::Catalog {
            id: 5,
            query: CatalogQuery::Groups {
                content_type: "live".into(),
                cursor: None,
                limit: 10,
            },
        },
        Message::Catalog {
            id: 6,
            query: CatalogQuery::Episodes {
                series_id: "series-7".into(),
                cursor: Some("ep-3".into()),
                limit: 20,
            },
        },
        Message::State(VersionedState {
            epoch: "e".into(),
            version: 9,
            state: PlaybackSnapshot::default(),
        }),
        Message::Ok { re: 3, version: 9 },
        Message::Error {
            re: None,
            code: ErrorCode::StaleItem,
        },
    ];
    for message in messages {
        assert_eq!(decode(&encode(&message)).unwrap(), message);
    }
}

#[test]
fn the_wire_format_is_camel_case_with_snake_case_reasons() {
    let value: serde_json::Value = serde_json::from_slice(&encode(&Message::Command {
        id: 1,
        command: Command::Load {
            item_id: "live-1".into(),
            start_at: Some(5.0),
            source: None,
        },
    }))
    .unwrap();
    assert_eq!(
        value,
        json!({"v": 1, "type": "command", "id": 1, "command": {"action": "load", "itemId": "live-1", "startAt": 5.0}})
    );
    let value: serde_json::Value = serde_json::from_slice(&encode(&Message::Closed {
        reason: CloseReason::IdentityMismatch,
    }))
    .unwrap();
    assert_eq!(value["reason"], "identity_mismatch");
}

#[test]
fn a_load_names_a_source_only_where_one_was_picked() {
    let load = |source| Command::Load {
        item_id: "movie-1".into(),
        start_at: None,
        source,
    };
    assert_eq!(
        serde_json::to_value(load(Some(2))).unwrap(),
        json!({"action": "load", "itemId": "movie-1", "source": 2})
    );
    let older = json!({"action": "load", "itemId": "movie-1"});
    assert_eq!(serde_json::to_value(load(None)).unwrap(), older);
    assert_eq!(serde_json::from_value::<Command>(older).unwrap(), load(None));
}

#[test]
fn subtitles_from_a_controller_on_the_wire() {
    let command = Command::ExternalSubtitle {
        item_id: "m".into(),
        part: 1,
        last: false,
        cues: vec![Cue {
            start: 1.5,
            end: 3.0,
            text: "Hi".into(),
        }],
        delay: -0.5,
    };
    let value = serde_json::to_value(&command).unwrap();
    assert_eq!(
        value,
        json!({"action": "externalSubtitle", "itemId": "m", "part": 1, "last": false,
            "cues": [{"start": 1.5, "end": 3.0, "text": "Hi"}], "delay": -0.5})
    );
    assert_eq!(serde_json::from_value::<Command>(value).unwrap(), command);
    // An older target says nothing about them, so it can't show them.
    let older: Capabilities = serde_json::from_value(json!({"pause": true})).unwrap();
    assert!(!older.external_subtitles);
    let newer = Capabilities {
        external_subtitles: true,
        ..Capabilities::default()
    };
    assert_eq!(
        serde_json::to_value(newer).unwrap()["externalSubtitles"],
        true
    );
}

#[test]
fn unknown_fields_are_ignored() {
    let message = decode(&bytes(
        json!({"v": 1, "type": "pending", "expiresIn": 10, "later": true}),
    ))
    .unwrap();
    assert_eq!(message, Message::Pending { expires_in: 10, re: None });
}

#[test]
fn an_unknown_type_is_told_apart_from_a_bad_one() {
    assert_eq!(
        decode(&bytes(json!({"v": 1, "type": "teleport", "id": 8}))),
        Err(DecodeError::UnknownType { id: Some(8) })
    );
    assert_eq!(
        decode(&bytes(
            json!({"v": 1, "type": "command", "id": 8, "command": {"action": "explode"}})
        )),
        Err(DecodeError::Invalid { id: Some(8) })
    );
}

#[test]
fn a_newer_format_or_no_version_is_refused() {
    assert_eq!(
        decode(&bytes(json!({"v": 2, "type": "ping"}))),
        Err(DecodeError::Version(2))
    );
    assert_eq!(
        decode(&bytes(json!({"type": "ping"}))),
        Err(DecodeError::Malformed)
    );
    assert_eq!(
        decode(&bytes(json!({"v": 0, "type": "ping"}))),
        Err(DecodeError::Malformed)
    );
    assert_eq!(decode(&bytes(json!([1, 2]))), Err(DecodeError::Malformed));
    assert_eq!(decode(b"not json"), Err(DecodeError::Malformed));
    assert_eq!(
        decode(&bytes(json!({"v": u64::MAX, "type": "ping"}))),
        Err(DecodeError::Version(u32::MAX))
    );
}

#[test]
fn known_types_match_the_message_enum() {
    let samples = [
        Message::Nonce {
            nonce: String::new(),
        },
        Message::Reveal {
            nonce: String::new(),
        },
        Message::Request {
            kind: RequestKind::Control,
            resume: None,
            id: None,
            direction: None,
            what: None,
            counts: None,
            providers: None,
            keys: None,
        },
        Message::Pending { expires_in: 0, re: None },
        Message::Cancel,
        Message::Accepted {
            session_id: String::new(),
            state: VersionedState {
                epoch: String::new(),
                version: 0,
                state: PlaybackSnapshot::default(),
            },
        },
        Message::Closed {
            reason: CloseReason::Left,
        },
        Message::State(VersionedState {
            epoch: String::new(),
            version: 0,
            state: PlaybackSnapshot::default(),
        }),
        Message::Command {
            id: 0,
            command: Command::Stop,
        },
        Message::Catalog {
            id: 0,
            query: CatalogQuery::Groups {
                content_type: "live".into(),
                cursor: None,
                limit: 10,
            },
        },
        Message::CatalogPage {
            re: 0,
            items: vec![],
            next: None,
        },
        Message::Library {
            id: 0,
            call: crate::remote::library::LibraryCall::Channels,
        },
        Message::LibraryData {
            re: 0,
            seq: 0,
            last: true,
            size: Some(1),
            data: String::new(),
        },
        Message::LibraryAck { re: 0, seq: 0 },
        Message::Ok { re: 0, version: 0 },
        Message::Error {
            re: None,
            code: ErrorCode::Failed,
        },
        Message::Ping,
        Message::Pong,
        Message::Granted {
            re: 0,
            transfer: String::new(),
            salt: None,
            counts: None,
        },
        Message::TransferStart {
            transfer: String::new(),
        },
        Message::TransferChunk {
            transfer: String::new(),
            chunk: Chunk {
                seq: 0,
                last: true,
                sent_at: None,
                current: None,
                dropped: None,
                items: vec![],
                pins: vec![],
            },
        },
        Message::TransferAck {
            transfer: String::new(),
            seq: 0,
        },
        Message::TransferDone {
            transfer: String::new(),
            report: Report::default(),
        },
        Message::TransferError {
            transfer: String::new(),
            code: ErrorCode::Invalid,
        },
        Message::TransferCancel {
            transfer: String::new(),
        },
        Message::ProvidersSend {
            grant: String::new(),
            part: 0,
            last: true,
            providers: vec![],
            keys: vec![],
        },
        Message::ProvidersAdded {
            grant: String::new(),
            results: vec![],
            keys: vec![],
        },
        Message::Renamed {
            name: String::new(),
        },
        Message::AppOpen { open: true },
        Message::LibraryChanged {
            change: crate::remote::library::LibraryChange::History,
        },
    ];
    let types: Vec<String> = samples
        .iter()
        .map(|m| {
            serde_json::to_value(m).unwrap()["type"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect();
    assert_eq!(types, KNOWN_TYPES);
}

#[test]
fn device_types_read_back_from_their_record_value() {
    for t in DeviceType::ALL {
        assert_eq!(DeviceType::parse(t.as_str()), Some(t));
        assert_eq!(serde_json::to_value(t).unwrap(), t.as_str());
    }
    assert_eq!(DeviceType::parse("toaster"), None);
}

#[test]
fn values_from_a_newer_version_read_as_unknown() {
    let read = |value: &str| serde_json::Value::String(value.into());
    assert_eq!(
        serde_json::from_value::<Feature>(read("transfer")).unwrap(),
        Feature::Unknown
    );
    assert_eq!(
        serde_json::from_value::<Vec<Feature>>(json!(["control", "transfer"])).unwrap(),
        [Feature::Control, Feature::Unknown]
    );
    assert_eq!(
        serde_json::from_value::<DeviceType>(read("windows-tablet")).unwrap(),
        DeviceType::Other
    );
    assert_eq!(DeviceType::Other.as_str(), "other");
    assert_eq!(
        decode(&bytes(json!({"v": 1, "type": "closed", "reason": "sleeping"}))),
        Ok(Message::Closed {
            reason: CloseReason::Unknown
        })
    );
    assert_eq!(
        serde_json::from_value::<ErrorCode>(read("too_hot")).unwrap(),
        ErrorCode::Unknown
    );
}

#[test]
fn a_playback_error_goes_out_as_its_code() {
    for (error, code) in [
        (PlaybackError::OpenFailed, "openFailed"),
        (PlaybackError::LoadFailed, "loadFailed"),
        (PlaybackError::Refused, "refused"),
        (PlaybackError::Failed, "failed"),
    ] {
        let state = PlaybackSnapshot {
            status: PlaybackStatus::Error,
            error: Some(error),
            ..PlaybackSnapshot::default()
        };
        let value = serde_json::to_value(&state).unwrap();
        assert_eq!(value["error"], code);
        assert_eq!(
            serde_json::from_value::<PlaybackSnapshot>(value).unwrap(),
            state
        );
    }
    assert_eq!(
        serde_json::from_value::<PlaybackError>(json!("overheated")).unwrap(),
        PlaybackError::Unknown
    );
    // Free text reads as a code it doesn't know.
    let old = json!({"status": "error", "error": "http://user:pass@host/live.ts failed"});
    assert_eq!(
        serde_json::from_value::<PlaybackSnapshot>(old)
            .unwrap()
            .error,
        Some(PlaybackError::Unknown)
    );
}

#[test]
fn a_message_leaves_room_for_the_noise_tag() {
    // Noise sends at most 65535 bytes, 16 of them its tag.
    assert_eq!(MAX_MESSAGE, 65_519);
}

#[test]
fn common_version_picks_the_highest_both_speak() {
    assert_eq!(common_version(&[1, 2, 3], &[2, 3, 4]), Some(3));
    assert_eq!(common_version(&[1], &[2]), None);
    assert_eq!(common_version(&[], &[1]), None);
}

#[test]
fn a_rename_and_its_feature_on_the_wire() {
    assert_eq!(
        decode(&bytes(json!({"v": 1, "type": "renamed", "name": "Den"}))),
        Ok(Message::Renamed { name: "Den".into() })
    );
    assert_eq!(serde_json::to_value(Feature::Rename).unwrap(), "rename");
    assert_eq!(
        serde_json::from_value::<Feature>(json!("rename")).unwrap(),
        Feature::Rename
    );
}

#[test]
fn whether_the_app_is_open_and_its_feature_on_the_wire() {
    assert_eq!(
        decode(&bytes(json!({"v": 1, "type": "appOpen", "open": false}))),
        Ok(Message::AppOpen { open: false })
    );
    assert_eq!(serde_json::to_value(Feature::AppOpen).unwrap(), "appOpen");
    assert_eq!(
        serde_json::from_value::<Feature>(json!("appOpen")).unwrap(),
        Feature::AppOpen
    );
}

#[test]
fn only_iphones_and_ipads_play_in_the_background() {
    let plays: Vec<DeviceType> = DeviceType::ALL
        .into_iter()
        .filter(|t| t.plays_in_background())
        .collect();
    assert_eq!(plays, [DeviceType::Iphone, DeviceType::Ipad]);
}

#[test]
fn a_commands_name_is_its_action_on_the_wire() {
    let item_id = || "m".to_owned();
    for command in [
        Command::Load {
            item_id: item_id(),
            start_at: None,
            source: None,
        },
        Command::Play { item_id: item_id() },
        Command::Pause { item_id: item_id() },
        Command::Seek {
            item_id: item_id(),
            to: Some(1.0),
            by: None,
        },
        Command::Volume { value: 1 },
        Command::Subtitle {
            item_id: item_id(),
            track_id: None,
        },
        Command::Audio {
            item_id: item_id(),
            track_id: "1".into(),
        },
        Command::ExternalSubtitle {
            item_id: item_id(),
            part: 0,
            last: true,
            cues: Vec::new(),
            delay: 0.0,
        },
        Command::Stop,
    ] {
        let json = serde_json::to_value(&command).unwrap();
        assert_eq!(json["action"], command.name());
    }
}

#[test]
fn messages_without_keys_read_as_before_keys() {
    let request = json!({"v": 1, "type": "request", "kind": "providers", "id": 1,
        "providers": [{"name": "Home", "kind": "m3u"}]});
    assert!(matches!(
        decode(&bytes(request)),
        Ok(Message::Request { keys: None, .. })
    ));
    let send = json!({"v": 1, "type": "providersSend", "grant": "g", "part": 0, "providers": []});
    assert_eq!(
        decode(&bytes(send.clone())),
        Ok(Message::ProvidersSend {
            grant: "g".into(),
            part: 0,
            last: false,
            providers: vec![],
            keys: vec![],
        })
    );
    let added = json!({"v": 1, "type": "providersAdded", "grant": "g", "results": []});
    let read = decode(&bytes(added)).unwrap();
    assert_eq!(
        read,
        Message::ProvidersAdded {
            grant: "g".into(),
            results: vec![],
            keys: vec![],
        }
    );
    // And an older Cinette never sees the field without any.
    assert!(serde_json::to_value(&read).unwrap().get("keys").is_none());
    let sent = serde_json::to_value(decode(&bytes(send)).unwrap()).unwrap();
    assert!(sent.get("keys").is_none());
}

#[test]
fn a_service_only_a_newer_version_knows_doesnt_break_a_message() {
    use crate::remote::transfer::flow::{KeyOutcome, KeyResult, KeyService, ServiceKey};
    let request = json!({"v": 1, "type": "request", "kind": "providers", "id": 1,
        "keys": ["omdb", "openSubtitles", "gemini", "tmdb"]});
    let Ok(Message::Request {
        keys: Some(keys), ..
    }) = decode(&bytes(request))
    else {
        panic!("the request reads");
    };
    assert_eq!(
        keys,
        [
            KeyService::Omdb,
            KeyService::OpenSubtitles,
            KeyService::Gemini,
            KeyService::Unknown,
        ]
    );
    let send = json!({"v": 1, "type": "providersSend", "grant": "g", "part": 0, "providers": [],
        "keys": [{"service": "tmdb", "key": "made-up"}]});
    let Ok(Message::ProvidersSend { keys, .. }) = decode(&bytes(send)) else {
        panic!("the keys read");
    };
    let unknown = ServiceKey {
        service: KeyService::Unknown,
        key: "made-up".into(),
    };
    assert_eq!(keys, [unknown]);
    let added = json!({"v": 1, "type": "providersAdded", "grant": "g", "results": [],
        "keys": [{"service": "tmdb", "outcome": "paused"}]});
    let Ok(Message::ProvidersAdded { keys, .. }) = decode(&bytes(added)) else {
        panic!("the results read");
    };
    assert_eq!(
        keys,
        [KeyResult {
            service: KeyService::Unknown,
            outcome: KeyOutcome::Unknown,
        }]
    );
    assert_eq!(serde_json::to_value(Feature::ApiKeys).unwrap(), "apiKeys");
}

#[test]
fn a_bad_message_doesnt_say_the_key_in_it() {
    let bad = json!({"v": 1, "type": "providersSend", "grant": "g", "part": "first",
        "providers": [], "keys": [{"service": "omdb", "key": "made-up-key"}]});
    let error = decode(&bytes(bad)).unwrap_err();
    assert_eq!(error, DecodeError::Invalid { id: None });
    assert!(!format!("{error} {error:?}").contains("made-up"));
}
