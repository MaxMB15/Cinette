// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! History and provider transfers between a target and its controllers, in
//! memory: the consent spec 5 asks for, denial, expiry, interruption, and a
//! grant that can't be used twice.

use super::channel::FrameReader;
use super::consent::{Answer, CONSENT_TIMEOUT, DENIAL_BACKOFF};
use super::controller::{AskError, Event};
use super::message::{ErrorCode, Message};
use super::settings::{ControlMode, RemoteSettings};
use super::target::{Action, RATE};
use super::tests::Net;
use super::transfer::flow::{
    Asked, ControllerEvent, Direction, KeyOutcome, KeyResult, KeyService, Progress, ProviderKind,
    ProviderName, ProviderOutcome, ProviderResult, ProviderSettings, Saved, ServiceKey,
    GRANT_TIMEOUT, STEP_TIMEOUT,
};
use super::transfer::merge::{Report, Tally};
use super::transfer::refs::Salt;
use super::transfer::{Counts, Export, Item, ItemKind, ItemRef, Watched, What};
use std::time::Duration;

/// A target that offers both transfers, with one controller in a session.
fn connected() -> (Net, usize) {
    let mut net = Net::with_mode(ControlMode::Always);
    net.target.offer(true, true);
    let phone = net.connect("Phone");
    assert!(net.clients[phone].connected());
    (net, phone)
}

fn export(items: usize) -> Export {
    Export {
        items: (0..items)
            .map(|n| Item {
                reference: ItemRef {
                    tvg_id: Some(format!("channel-{n}.example")),
                    ..ItemRef::named(ItemKind::Live, format!("Channel {n} with a longer name"))
                },
                watched: Some(Watched {
                    first_watched_at: 1,
                    last_watched_at: 2,
                    play_count: 3,
                    watched_seconds: 4,
                }),
                position: None,
                favorite: true,
            })
            .collect(),
        pins: vec![],
        current: Some(ItemRef::named(ItemKind::Live, "Channel 0")),
        sent_at: 99,
        ..Export::default()
    }
}

/// An export's content, without the clocks the transfer stamps on it.
fn same_content(export: Export) -> Export {
    Export {
        sent_at: 0,
        received_at: 0,
        ..export
    }
}

fn report() -> Report {
    Report {
        history: Tally {
            added: 2,
            ..Tally::default()
        },
        ..Report::default()
    }
}

/// Lets time pass with the phone pinging, as a real controller does, so
/// only the transfer's own clocks run out.
fn wait(net: &mut Net, phone: usize, by: Duration) {
    let step = Duration::from_secs(5);
    let mut left = by;
    while left > Duration::ZERO {
        let now = step.min(left);
        if let Some(bytes) = net.clients[phone].controller.ping() {
            net.send(phone, bytes);
        }
        net.advance(now);
        left -= now;
    }
}

fn ask(net: &mut Net, client: usize, direction: Direction) {
    let counts = (direction == Direction::Send).then_some(Counts {
        history: 3,
        ..Counts::default()
    });
    let bytes = net.clients[client]
        .controller
        .ask_history(direction, What::ALL, counts, net.now)
        .unwrap();
    net.send(client, bytes);
}

fn transfer_events(net: &Net, client: usize) -> Vec<ControllerEvent> {
    net.clients[client]
        .events
        .iter()
        .filter_map(|e| match e {
            Event::Transfer(t) => Some(t.clone()),
            _ => None,
        })
        .collect()
}

fn last_progress(net: &Net, client: usize) -> Option<Progress> {
    transfer_events(net, client)
        .into_iter()
        .rev()
        .find_map(|e| match e {
            ControllerEvent::Progress { progress, .. } => Some(progress),
            _ => None,
        })
}

fn refused(net: &Net, client: usize) -> Option<ErrorCode> {
    transfer_events(net, client)
        .into_iter()
        .find_map(|e| match e {
            ControllerEvent::Refused(code) => Some(code),
            _ => None,
        })
}

/// The `ExportNeeded` the controller got, as (transfer, salt).
fn export_needed(net: &Net, client: usize) -> Option<(String, Salt)> {
    transfer_events(net, client)
        .into_iter()
        .find_map(|e| match e {
            ControllerEvent::ExportNeeded { transfer, salt, .. } => Some((transfer, salt)),
            _ => None,
        })
}

/// Takes the target's actions of one sort out of its log.
fn take<T>(net: &mut Net, f: impl Fn(&Action) -> Option<T>) -> Vec<T> {
    let found = net.log.iter().filter_map(&f).collect();
    net.log.retain(|a| f(a).is_none());
    found
}

fn imports(net: &mut Net) -> Vec<(super::ConnId, String, Salt, Export)> {
    take(net, |a| match a {
        Action::ImportHistory {
            conn,
            transfer,
            from,
            salt,
            export,
        } => {
            assert_eq!(from, "Phone");
            Some((*conn, transfer.clone(), *salt, (**export).clone()))
        }
        _ => None,
    })
}

fn target_progress(net: &Net) -> Vec<Progress> {
    net.log
        .iter()
        .filter_map(|a| match a {
            Action::TransferProgress { progress, .. } => Some(progress.clone()),
            _ => None,
        })
        .collect()
}

#[test]
fn always_allow_still_asks_before_a_transfer() {
    let (mut net, phone) = connected();
    assert_eq!(net.prompt(), None);
    ask(&mut net, phone, Direction::Send);
    let prompt = net.prompt().expect("the target asks its user");
    assert_eq!(prompt.name, "Phone");
    assert_eq!(
        prompt.asked,
        Some(super::transfer::flow::Asked::History {
            direction: Direction::Send,
            what: What::ALL,
            counts: Some(Counts {
                history: 3,
                ..Counts::default()
            }),
        })
    );
    assert_eq!(
        transfer_events(&net, phone),
        [ControllerEvent::Pending { expires_in: 30 }]
    );
    assert!(net.applied.is_empty());
}

#[test]
fn a_controls_dialog_has_nothing_asked() {
    let mut net = Net::new(RemoteSettings::default());
    net.connect("Phone");
    assert_eq!(net.prompt().unwrap().asked, None);
}

#[test]
fn sending_history_goes_in_chunks_and_is_written_once_at_the_end() {
    let (mut net, phone) = connected();
    // Big enough for more chunks than the rate limit allows messages in a
    // second, all sent at the same moment.
    let sent = export(12_000);
    let bytes = net.clients[phone]
        .controller
        .ask_history(Direction::Send, What::ALL, Some(sent.counts()), net.now)
        .unwrap();
    net.send(phone, bytes);
    net.answer(Answer::Allow);
    let (transfer, salt) = export_needed(&net, phone).expect("the phone is asked to export");
    let out = net.clients[phone]
        .controller
        .send_export(&transfer, Ok(sent.clone()), net.now);
    net.clients[phone].events.extend(out.events);
    net.send_all(phone, out.send);
    let found = imports(&mut net);
    assert_eq!(found.len(), 1);
    let (conn, got_transfer, got_salt, got) = found.into_iter().next().unwrap();
    assert_eq!((got_transfer.as_str(), got_salt), (transfer.as_str(), salt));
    assert_eq!(same_content(got), same_content(sent));
    let chunks = target_progress(&net)
        .iter()
        .filter(|p| matches!(p, Progress::Receiving { .. }))
        .count();
    assert!(chunks > 20, "{chunks} chunks");
    assert_eq!(target_progress(&net).last(), Some(&Progress::Saving));
    assert_eq!(last_progress(&net, phone), Some(Progress::Saving));

    let actions = net.target.imported(conn, &transfer, Ok(report()));
    net.handle(actions);
    assert_eq!(
        last_progress(&net, phone),
        Some(Progress::Done(Box::new(report())))
    );
    assert_eq!(
        target_progress(&net).last(),
        Some(&Progress::Done(Box::new(report())))
    );
    assert!(net.clients[phone].connected());
}

#[test]
fn importing_history_shows_a_preview_and_waits_for_start() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Import);
    net.answer(Answer::Allow);
    let (conn, transfer, salt, what) = take(&mut net, |a| match a {
        Action::ExportHistory {
            conn,
            transfer,
            salt,
            what,
        } => Some((*conn, transfer.clone(), *salt, *what)),
        _ => None,
    })
    .pop()
    .expect("the target exports");
    assert_eq!(what, What::ALL);
    let sent = export(5);
    let actions = net
        .target
        .exported(conn, &transfer, Ok(sent.clone()), net.now);
    net.handle(actions);
    net.pump();
    assert!(
        transfer_events(&net, phone).contains(&ControllerEvent::Preview {
            transfer: transfer.clone(),
            counts: sent.counts(),
        })
    );
    // Nothing comes until the phone's user starts it.
    assert!(!transfer_events(&net, phone)
        .iter()
        .any(|e| matches!(e, ControllerEvent::ImportReady { .. })));

    let out = net.clients[phone]
        .controller
        .start_import(&transfer, net.now);
    net.send_all(phone, out.send);
    let ready = transfer_events(&net, phone)
        .into_iter()
        .find_map(|e| match e {
            ControllerEvent::ImportReady {
                transfer,
                salt,
                export,
            } => Some((transfer, salt, *export)),
            _ => None,
        })
        .expect("the history arrives");
    assert_eq!(
        (ready.0, ready.1, same_content(ready.2)),
        (transfer.clone(), salt, same_content(sent))
    );

    let out = net.clients[phone]
        .controller
        .imported(&transfer, Ok(report()));
    net.clients[phone].events.extend(out.events);
    net.send_all(phone, out.send);
    assert_eq!(
        last_progress(&net, phone),
        Some(Progress::Done(Box::new(report())))
    );
    assert_eq!(
        target_progress(&net).last(),
        Some(&Progress::Done(Box::new(report())))
    );
}

#[test]
fn an_import_the_target_cant_export_is_refused() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Import);
    net.answer(Answer::Allow);
    let (conn, transfer) = take(&mut net, |a| match a {
        Action::ExportHistory { conn, transfer, .. } => Some((*conn, transfer.clone())),
        _ => None,
    })
    .pop()
    .unwrap();
    let actions = net
        .target
        .exported(conn, &transfer, Err(ErrorCode::Failed), net.now);
    net.handle(actions);
    assert_eq!(refused(&net, phone), Some(ErrorCode::Failed));
    assert!(net.clients[phone].connected());
}

#[test]
fn a_denied_transfer_leaves_control_alone_and_asks_again_after_a_pause() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Send);
    net.answer(Answer::Deny);
    assert_eq!(refused(&net, phone), Some(ErrorCode::Denied));
    assert!(net.clients[phone].connected());
    assert_eq!(net.prompt(), None);
    assert_eq!(export_needed(&net, phone), None);
    // Denying a transfer doesn't block the device from control.
    assert!(net.target.blocked().is_empty());

    // Asking again at once is told to wait, with no dialog.
    net.clients[phone].events.clear();
    ask(&mut net, phone, Direction::Send);
    assert_eq!(refused(&net, phone), Some(ErrorCode::RateLimited));
    assert_eq!(net.prompt(), None);

    // After the pause the same device gets a dialog again.
    wait(&mut net, phone, DENIAL_BACKOFF);
    net.clients[phone].events.clear();
    ask(&mut net, phone, Direction::Send);
    assert_eq!(net.prompt().unwrap().name, "Phone");
    assert_eq!(refused(&net, phone), None);
    assert!(net.clients[phone].connected());
}

#[test]
fn a_dismissed_dialog_grants_nothing() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Send);
    net.answer(Answer::Dismiss);
    assert_eq!(refused(&net, phone), Some(ErrorCode::Denied));
    assert_eq!(export_needed(&net, phone), None);
}

#[test]
fn an_unanswered_transfer_expires_and_grants_nothing() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Send);
    wait(&mut net, phone, CONSENT_TIMEOUT);
    assert_eq!(refused(&net, phone), Some(ErrorCode::Expired));
    assert_eq!(net.prompt(), None);
    assert!(net.clients[phone].connected());
}

#[test]
fn cancelling_while_asking_takes_the_dialog_down() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Send);
    assert!(net.prompt().is_some());
    let out = net.clients[phone].controller.cancel_transfer();
    net.send_all(phone, out.send);
    assert_eq!(net.prompt(), None);
    assert!(net.clients[phone].connected());
    // Asking again works.
    ask(&mut net, phone, Direction::Send);
    assert!(net.prompt().is_some());
}

#[test]
fn a_cancel_with_nothing_asked_isnt_offered() {
    let (mut net, phone) = connected();
    let bytes = net.clients[phone]
        .controller
        .seal_raw(&Message::Cancel)
        .unwrap();
    net.send(phone, bytes);
    assert!(net.clients[phone]
        .events
        .contains(&Event::Error(ErrorCode::Unsupported)));
    assert!(net.clients[phone].connected());
}

/// Allows a "send" and returns the transfer id.
fn granted_send(net: &mut Net, phone: usize) -> String {
    ask(net, phone, Direction::Send);
    net.answer(Answer::Allow);
    export_needed(net, phone).unwrap().0
}

#[test]
fn a_transfer_cut_off_writes_nothing() {
    let (mut net, phone) = connected();
    let transfer = granted_send(&mut net, phone);
    let mut out = net.clients[phone]
        .controller
        .send_export(&transfer, Ok(export(12_000)), net.now);
    // Two chunks arrive before the connection drops.
    net.queue(phone, std::mem::take(&mut out.send));
    net.deliver(phone);
    net.deliver(phone);
    net.drop_link(phone);
    assert!(imports(&mut net).is_empty());
}

#[test]
fn a_cancelled_transfer_writes_nothing() {
    let (mut net, phone) = connected();
    let transfer = granted_send(&mut net, phone);
    let out = net.clients[phone]
        .controller
        .send_export(&transfer, Ok(export(12_000)), net.now);
    net.queue(phone, out.send);
    net.deliver(phone);
    net.deliver(phone);
    let out = net.clients[phone].controller.cancel_transfer();
    net.clients[phone].events.extend(out.events);
    net.send_all(phone, out.send);
    assert!(imports(&mut net).is_empty());
    assert_eq!(
        target_progress(&net).last(),
        Some(&Progress::Failed(ErrorCode::Cancelled))
    );
    assert_eq!(
        last_progress(&net, phone),
        Some(Progress::Failed(ErrorCode::Cancelled))
    );
    assert!(net.clients[phone].connected());
}

#[test]
fn a_transfer_that_stalls_expires_on_both_sides() {
    let (mut net, phone) = connected();
    let transfer = granted_send(&mut net, phone);
    wait(&mut net, phone, GRANT_TIMEOUT - Duration::from_millis(1));
    assert!(target_progress(&net).is_empty());
    wait(&mut net, phone, Duration::from_millis(1));
    assert_eq!(
        target_progress(&net).last(),
        Some(&Progress::Failed(ErrorCode::Expired))
    );
    // The phone hears it, and a late export is dropped.
    let out = net.clients[phone]
        .controller
        .send_export(&transfer, Ok(export(1)), net.now);
    assert!(out.send.is_empty());
    net.send_all(phone, out.send);
    assert!(imports(&mut net).is_empty());
    assert!(net.clients[phone].connected());
}

#[test]
fn the_controller_gives_up_on_a_target_that_stops_answering() {
    let (mut net, phone) = connected();
    let transfer = granted_send(&mut net, phone);
    // The export goes out, but no acknowledgement comes back.
    let _ = net.clients[phone]
        .controller
        .send_export(&transfer, Ok(export(1)), net.now);
    let deadline = net.clients[phone].controller.next_deadline().unwrap();
    assert_eq!(deadline, net.now + STEP_TIMEOUT);
    let out = net.clients[phone]
        .controller
        .tick(deadline - Duration::from_millis(1));
    assert!(out.events.is_empty());
    let out = net.clients[phone].controller.tick(deadline);
    assert_eq!(out.send.len(), 1);
    assert!(out
        .events
        .contains(&Event::Transfer(ControllerEvent::Progress {
            transfer,
            progress: Progress::Failed(ErrorCode::Expired),
        })));
    assert!(!net.clients[phone].controller.is_closed());
}

#[test]
fn a_target_that_doesnt_offer_transfers_refuses_them() {
    let mut net = Net::with_mode(ControlMode::Always);
    let phone = net.connect("Phone");
    assert_eq!(
        net.clients[phone]
            .controller
            .ask_history(Direction::Send, What::ALL, None, net.now),
        Err(AskError::Unsupported)
    );
    // Asked anyway, the target refuses without a dialog.
    let request = super::transfer::flow::Asked::History {
        direction: Direction::Send,
        what: What::ALL,
        counts: Some(Counts::default()),
    }
    .request(77);
    let bytes = net.clients[phone].controller.seal_raw(&request).unwrap();
    net.send(phone, bytes);
    assert!(net.clients[phone].events.contains(&Event::Reply {
        request: 77,
        result: Err(ErrorCode::Unsupported),
    }));
    assert_eq!(net.prompt(), None);
}

#[test]
fn only_one_transfer_at_a_time() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Send);
    assert_eq!(
        net.clients[phone]
            .controller
            .ask_history(Direction::Import, What::ALL, None, net.now),
        Err(AskError::Busy)
    );
    let request = super::transfer::flow::Asked::History {
        direction: Direction::Import,
        what: What::ALL,
        counts: None,
    }
    .request(78);
    let bytes = net.clients[phone].controller.seal_raw(&request).unwrap();
    net.send(phone, bytes);
    assert!(net.clients[phone].events.contains(&Event::Reply {
        request: 78,
        result: Err(ErrorCode::Busy),
    }));
}

#[test]
fn a_request_for_nothing_is_invalid() {
    let (mut net, phone) = connected();
    let request = super::transfer::flow::Asked::History {
        direction: Direction::Send,
        what: What::default(),
        counts: None,
    }
    .request(79);
    let bytes = net.clients[phone].controller.seal_raw(&request).unwrap();
    net.send(phone, bytes);
    assert!(net.clients[phone].events.contains(&Event::Reply {
        request: 79,
        result: Err(ErrorCode::Invalid),
    }));
    assert_eq!(net.prompt(), None);
}

#[test]
fn a_controller_without_a_session_cant_ask() {
    let mut net = Net::new(RemoteSettings::default());
    let phone = net.connect("Phone");
    assert_eq!(
        net.clients[phone]
            .controller
            .ask_history(Direction::Send, What::ALL, None, net.now),
        Err(AskError::NotConnected)
    );
}

#[test]
fn never_allow_ends_a_transfer_waiting_for_its_dialog() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Send);
    net.set_mode(ControlMode::Never);
    assert_eq!(net.prompt(), None);
    assert!(!net.clients[phone].connected());
}

#[test]
fn turning_discovery_off_leaves_a_transfer_waiting_for_its_dialog() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Send);
    let settings = RemoteSettings {
        discoverable: false,
        ..net.target.settings().clone()
    };
    net.change_settings(settings);
    assert!(net.prompt().is_some());
    net.answer(Answer::Allow);
    assert!(export_needed(&net, phone).is_some());
}

#[test]
fn turning_discovery_off_still_refuses_a_control_request() {
    let mut net = Net::new(RemoteSettings::default());
    let phone = net.connect("Phone");
    let settings = RemoteSettings {
        discoverable: false,
        ..net.target.settings().clone()
    };
    net.change_settings(settings);
    assert_eq!(net.prompt(), None);
    assert!(net.clients[phone].closed);
}

#[test]
fn a_controller_leaving_takes_its_dialog_down() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Send);
    net.drop_link(phone);
    assert_eq!(net.prompt(), None);
}

#[test]
fn a_controller_revoked_while_asking_takes_its_dialog_down() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Send);
    let session = net.target.sessions()[0].session_id.clone();
    let actions = net.target.disconnect(&session);
    net.handle(actions);
    assert_eq!(net.prompt(), None);
}

fn providers() -> Vec<ProviderSettings> {
    vec![ProviderSettings {
        name: "Home".into(),
        kind: ProviderKind::Xtream,
        url: "http://panel.example:8080".into(),
        username: Some("made-up-user".into()),
        password: Some("made-up-password".into()),
        epg_url: None,
    }]
}

/// A request for these providers and no API keys.
fn providers_only(providers: Vec<ProviderName>) -> Asked {
    Asked::Providers {
        providers,
        keys: vec![],
    }
}

fn ask_providers(net: &mut Net, phone: usize) {
    let names = vec![ProviderName {
        name: "Home".into(),
        kind: ProviderKind::Xtream,
    }];
    let bytes = net.clients[phone]
        .controller
        .ask_providers(names, vec![], net.now)
        .unwrap();
    net.send(phone, bytes);
}

fn provider_grant(net: &Net, phone: usize) -> Option<String> {
    transfer_events(net, phone)
        .into_iter()
        .find_map(|e| match e {
            ControllerEvent::ProvidersGranted { grant } => Some(grant),
            _ => None,
        })
}

fn saves(net: &mut Net) -> Vec<(super::ConnId, String, Vec<ProviderSettings>)> {
    take(net, |a| match a {
        Action::SaveProviders {
            conn,
            grant,
            from,
            providers,
            keys,
        } => {
            assert_eq!(from, "Phone");
            assert!(keys.is_empty());
            Some((*conn, grant.clone(), providers.clone()))
        }
        _ => None,
    })
}

#[test]
fn providers_go_only_after_their_own_allow() {
    let (mut net, phone) = connected();
    ask_providers(&mut net, phone);
    let prompt = net.prompt().unwrap();
    assert_eq!(
        prompt.asked,
        Some(providers_only(vec![ProviderName {
            name: "Home".into(),
            kind: ProviderKind::Xtream,
        }]))
    );
    net.answer(Answer::Allow);
    let grant = provider_grant(&net, phone).expect("the phone may send them now");
    let out = net.clients[phone]
        .controller
        .send_providers(&grant, providers(), vec![], net.now);
    net.send_all(phone, out.send);
    let saved = saves(&mut net);
    assert_eq!(saved.len(), 1);
    let (conn, got_grant, got) = saved.into_iter().next().unwrap();
    assert_eq!(got_grant, grant);
    assert_eq!(got, providers());

    let results = Saved {
        providers: vec![ProviderResult {
            name: "Home".into(),
            outcome: ProviderOutcome::Added,
            error: None,
            saved_as: None,
        }],
        keys: vec![],
    };
    let actions = net.target.providers_saved(conn, &grant, results.clone());
    net.handle(actions);
    assert_eq!(
        last_progress(&net, phone),
        Some(Progress::ProvidersDone(results))
    );
}

#[test]
fn a_denied_provider_request_never_sees_a_login() {
    let (mut net, phone) = connected();
    ask_providers(&mut net, phone);
    net.answer(Answer::Deny);
    assert_eq!(refused(&net, phone), Some(ErrorCode::Denied));
    assert_eq!(provider_grant(&net, phone), None);
    assert!(saves(&mut net).is_empty());
}

#[test]
fn a_provider_grant_takes_one_send() {
    let (mut net, phone) = connected();
    ask_providers(&mut net, phone);
    net.answer(Answer::Allow);
    let grant = provider_grant(&net, phone).unwrap();
    let send = Message::ProvidersSend {
        grant: grant.clone(),
        part: 0,
        last: true,
        providers: providers(),
        keys: vec![],
    };
    for _ in 0..2 {
        let bytes = net.clients[phone].controller.seal_raw(&send).unwrap();
        net.send(phone, bytes);
    }
    assert_eq!(saves(&mut net).len(), 1);
}

#[test]
fn a_provider_the_request_didnt_name_is_refused_with_the_rest() {
    let (mut net, phone) = connected();
    ask_providers(&mut net, phone);
    net.answer(Answer::Allow);
    let grant = provider_grant(&net, phone).unwrap();
    let mut sent = providers();
    let mut sneaky = providers().remove(0);
    sneaky.name = "Sneaky".into();
    sent.push(sneaky);
    let bytes = net.clients[phone]
        .controller
        .seal_raw(&Message::ProvidersSend {
            grant,
            part: 0,
            last: true,
            providers: sent,
            keys: vec![],
        })
        .unwrap();
    net.send(phone, bytes);
    assert!(saves(&mut net).is_empty());
    assert_eq!(
        target_progress(&net).last(),
        Some(&Progress::Failed(ErrorCode::Invalid))
    );
}

#[test]
fn a_grant_isnt_good_for_another_kind_of_transfer() {
    let (mut net, phone) = connected();
    let transfer = granted_send(&mut net, phone);
    let bytes = net.clients[phone]
        .controller
        .seal_raw(&Message::ProvidersSend {
            grant: transfer,
            part: 0,
            last: true,
            providers: providers(),
            keys: vec![],
        })
        .unwrap();
    net.send(phone, bytes);
    assert!(saves(&mut net).is_empty());
}

#[test]
fn a_grant_is_only_good_on_its_own_connection() {
    let mut net = Net::with_mode(ControlMode::Always);
    net.target.offer(true, true);
    let phone = net.connect("Phone");
    let laptop = net.connect("Laptop");
    ask_providers(&mut net, phone);
    net.answer(Answer::Allow);
    let grant = provider_grant(&net, phone).unwrap();
    let bytes = net.clients[laptop]
        .controller
        .seal_raw(&Message::ProvidersSend {
            grant,
            part: 0,
            last: true,
            providers: providers(),
            keys: vec![],
        })
        .unwrap();
    net.send(laptop, bytes);
    assert!(saves(&mut net).is_empty());
}

#[test]
fn the_target_offers_what_it_was_told_to() {
    let mut net = Net::with_mode(ControlMode::Always);
    net.target.offer(false, true);
    let phone = net.connect("Phone");
    assert_eq!(
        net.clients[phone]
            .controller
            .ask_history(Direction::Send, What::ALL, None, net.now),
        Err(AskError::Unsupported)
    );
    assert!(net.clients[phone]
        .controller
        .ask_providers(
            vec![ProviderName {
                name: "Home".into(),
                kind: ProviderKind::M3u,
            }],
            vec![],
            net.now
        )
        .is_ok());
    net.target.offer(true, false);
    let laptop = net.connect("Laptop");
    assert!(net.clients[laptop]
        .controller
        .ask_providers(
            vec![ProviderName {
                name: "Home".into(),
                kind: ProviderKind::M3u,
            }],
            vec![],
            net.now
        )
        .is_err());
}

#[test]
fn a_transfer_request_over_the_rate_limit_is_refused() {
    let (mut net, phone) = connected();
    for _ in 0..super::target::RATE as usize {
        let bytes = net.clients[phone].controller.ping().unwrap();
        net.send(phone, bytes);
    }
    ask(&mut net, phone, Direction::Send);
    assert_eq!(net.prompt(), None);
    assert_eq!(refused(&net, phone), Some(ErrorCode::RateLimited));
}

// From the review of #343.

/// What the target does with one message from `client`, sent past the
/// controller. The actions are carried out after, so the link stays in step.
fn target_takes(net: &mut Net, client: usize, message: &Message) -> usize {
    let bytes = net.clients[client].controller.seal_raw(message).unwrap();
    let mut reader = FrameReader::new();
    reader.push(&bytes);
    let frame = reader.next_frame().unwrap().unwrap();
    let conn = net.clients[client].conn;
    let actions = net.target.receive(conn, &frame, net.now);
    let replies = actions
        .iter()
        .filter(|a| matches!(a, Action::Send { .. }))
        .count();
    net.handle(actions);
    net.pump();
    replies
}

fn made_up_id(n: usize) -> String {
    format!("{n:032x}")
}

#[test]
fn steps_of_no_transfer_here_get_an_error_each() {
    let (mut net, phone) = connected();
    let id = made_up_id(1);
    let answered = [
        Message::TransferStart {
            transfer: id.clone(),
        },
        Message::TransferAck {
            transfer: id.clone(),
            seq: 0,
        },
        Message::TransferDone {
            transfer: id.clone(),
            report: Report::default(),
        },
        Message::TransferChunk {
            transfer: id.clone(),
            chunk: super::transfer::chunks::Chunk {
                seq: 0,
                last: true,
                sent_at: Some(1),
                current: None,
                dropped: None,
                items: vec![],
                pins: vec![],
            },
        },
        Message::ProvidersSend {
            grant: id.clone(),
            part: 0,
            last: true,
            providers: providers(),
            keys: vec![],
        },
    ];
    for message in answered {
        assert_eq!(target_takes(&mut net, phone, &message), 1, "{message:?}");
        // The one answer is that there's no such transfer here.
        let heard = net.clients[phone].controller.heard.last().cloned();
        assert_eq!(
            heard,
            Some(Message::TransferError {
                transfer: id.clone(),
                code: ErrorCode::Invalid,
            }),
            "{message:?}"
        );
    }
    for quiet in [
        Message::TransferCancel {
            transfer: id.clone(),
        },
        Message::TransferError {
            transfer: id,
            code: ErrorCode::Failed,
        },
    ] {
        assert_eq!(target_takes(&mut net, phone, &quiet), 0, "{quiet:?}");
    }
    assert!(take(&mut net, |a| match a {
        Action::ExportHistory { .. } | Action::ImportHistory { .. } => Some(()),
        _ => None,
    })
    .is_empty());
    assert!(net.clients[phone].connected());
}

#[test]
fn an_id_this_side_never_makes_gets_no_answer() {
    let (mut net, phone) = connected();
    for id in ["x".repeat(60_000), "made-up".into(), "zz".repeat(16)] {
        let ack = Message::TransferAck {
            transfer: id,
            seq: 0,
        };
        assert_eq!(target_takes(&mut net, phone, &ack), 0);
    }
}

#[test]
fn steps_of_no_transfer_count_against_the_rate_limit() {
    let (mut net, phone) = connected();
    for n in 0..25 {
        let ack = Message::TransferAck {
            transfer: made_up_id(n),
            seq: 0,
        };
        target_takes(&mut net, phone, &ack);
    }
    let id = net.command(phone, super::message::Command::Stop);
    assert!(net.clients[phone].events.contains(&Event::Reply {
        request: id,
        result: Err(ErrorCode::RateLimited),
    }));
}

#[test]
fn a_flood_of_made_up_steps_gets_only_as_many_answers_as_the_limit() {
    let (mut net, phone) = connected();
    let answered: usize = (0..200)
        .map(|n| {
            let ack = Message::TransferAck {
                transfer: made_up_id(n),
                seq: 0,
            };
            target_takes(&mut net, phone, &ack)
        })
        .sum();
    assert!(answered <= RATE as usize, "{answered}");
}

#[test]
fn a_cancel_that_crosses_the_grant_leaves_nothing_behind() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Send);
    // The phone cancels; its Cancel is on the way when the user allows.
    let out = net.clients[phone].controller.cancel_transfer();
    net.queue(phone, out.send);
    net.answer(Answer::Allow);
    net.pump();
    // The grant met no request on the phone, which said so.
    assert!(!net.clients[phone]
        .events
        .iter()
        .any(|e| matches!(e, Event::Error(_))));
    assert_eq!(export_needed(&net, phone), None);
    // The target let go of the grant, so asking again isn't refused as busy.
    net.clients[phone].events.clear();
    ask(&mut net, phone, Direction::Send);
    assert!(net.prompt().is_some());
    assert_eq!(refused(&net, phone), None);
}

#[test]
fn a_new_control_request_ends_a_transfer_request_without_a_ghost_session() {
    let mut net = Net::new(RemoteSettings::default());
    net.target.offer(true, true);
    let phone = net.connect("Phone");
    net.answer(Answer::Allow);
    assert!(net.clients[phone].connected());
    ask(&mut net, phone, Direction::Send);
    // The same device opens a second connection and asks for control.
    let key = net.clients[phone].key.clone();
    let again = net.connect_with(key, "Phone", None);
    assert_eq!(refused(&net, phone), Some(ErrorCode::Cancelled));
    assert!(
        net.clients[phone].connected(),
        "the session's connection stays"
    );
    // Dismissed, so only this request is refused. Deny would block the
    // device and end its session too.
    net.answer(Answer::Dismiss);
    assert!(!net.clients[again].connected());
    let sessions = net.last_sessions().unwrap();
    assert_eq!(sessions.len(), 1);
    assert!(sessions[0].connected);
    assert_eq!(net.target.sessions().len(), 1);
}

#[test]
fn a_transfer_lost_with_its_connection_says_so_on_the_target() {
    let (mut net, phone) = connected();
    let transfer = granted_send(&mut net, phone);
    let mut out = net.clients[phone]
        .controller
        .send_export(&transfer, Ok(export(12_000)), net.now);
    net.queue(phone, std::mem::take(&mut out.send));
    net.deliver(phone);
    net.drop_link(phone);
    assert_eq!(
        target_progress(&net).last(),
        Some(&Progress::Failed(ErrorCode::Cancelled))
    );
}

#[test]
fn a_transfer_lost_with_its_connection_says_so_on_the_controller() {
    let (mut net, phone) = connected();
    let transfer = granted_send(&mut net, phone);
    net.drop_link(phone);
    let controller = &mut net.clients[phone].controller;
    assert_eq!(
        controller.lost().events,
        vec![Event::Transfer(ControllerEvent::Progress {
            transfer,
            progress: Progress::Failed(ErrorCode::Cancelled),
        })]
    );
    // It's over, so it isn't lost twice.
    assert!(controller.lost().events.is_empty());
}

#[test]
fn a_request_lost_with_its_connection_says_so_on_the_controller() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Send);
    net.drop_link(phone);
    assert_eq!(
        net.clients[phone].controller.lost().events,
        vec![Event::Transfer(ControllerEvent::Refused(
            ErrorCode::Cancelled
        ))]
    );
}

#[test]
fn a_transfer_lost_with_its_session_says_so_on_the_controller() {
    let (mut net, phone) = connected();
    granted_send(&mut net, phone);
    let session = net.target.sessions()[0].session_id.clone();
    let actions = net.target.disconnect(&session);
    net.handle(actions);
    assert_eq!(
        last_progress(&net, phone),
        Some(Progress::Failed(ErrorCode::Cancelled))
    );
    assert_eq!(
        target_progress(&net).last(),
        Some(&Progress::Failed(ErrorCode::Cancelled))
    );
}

#[test]
fn a_broken_frame_while_asking_takes_the_dialog_down() {
    let (mut net, phone) = connected();
    ask(&mut net, phone, Direction::Send);
    assert!(net.prompt().is_some());
    let conn = net.clients[phone].conn;
    let actions = net.target.receive(conn, b"not sealed", net.now);
    net.handle(actions);
    assert_eq!(net.prompt(), None);
}

#[test]
fn a_target_that_only_takes_history_refuses_providers() {
    let mut net = Net::with_mode(ControlMode::Always);
    net.target.offer(true, false);
    let phone = net.connect("Phone");
    let request = providers_only(vec![ProviderName {
        name: "Home".into(),
        kind: ProviderKind::M3u,
    }])
    .request(41);
    let bytes = net.clients[phone].controller.seal_raw(&request).unwrap();
    net.send(phone, bytes);
    assert!(net.clients[phone].events.contains(&Event::Reply {
        request: 41,
        result: Err(ErrorCode::Unsupported),
    }));
}

#[test]
fn a_request_right_after_another_devices_denial_is_told_to_wait() {
    let mut net = Net::with_mode(ControlMode::Always);
    net.target.offer(true, true);
    let phone = net.connect("Phone");
    let laptop = net.connect("Laptop");
    ask(&mut net, phone, Direction::Send);
    net.answer(Answer::Deny);
    ask(&mut net, laptop, Direction::Send);
    assert_eq!(refused(&net, laptop), Some(ErrorCode::RateLimited));
}

#[test]
fn a_target_never_sends_providers() {
    // A providers transfer from start to end: everything the target sends
    // back is a grant, a progress step or the results, never settings.
    let (mut net, phone) = connected();
    ask_providers(&mut net, phone);
    net.answer(Answer::Allow);
    let grant = provider_grant(&net, phone).unwrap();
    let out = net.clients[phone]
        .controller
        .send_providers(&grant, providers(), vec![], net.now);
    net.send_all(phone, out.send);
    let (conn, grant, _) = saves(&mut net).remove(0);
    let actions = net.target.providers_saved(conn, &grant, Saved::default());
    assert!(!actions
        .iter()
        .any(|a| matches!(a, Action::SaveProviders { .. })));
    net.handle(actions);
    assert!(!transfer_events(&net, phone)
        .iter()
        .any(|e| matches!(e, ControllerEvent::ProvidersGranted { grant: g } if *g != grant)));
    // Nothing the phone heard carries a provider's settings.
    let heard = &net.clients[phone].controller.heard;
    assert!(heard
        .iter()
        .any(|m| matches!(m, Message::ProvidersAdded { .. })));
    assert!(!heard
        .iter()
        .any(|m| matches!(m, Message::ProvidersSend { .. })));
}

// API keys

fn made_up_key(service: KeyService) -> ServiceKey {
    ServiceKey {
        service,
        key: "made-up-key".into(),
    }
}

#[test]
fn keys_go_on_their_own_only_after_allow_and_their_results_come_back() {
    // Always allow let the phone in without a dialog; keys still ask.
    let (mut net, phone) = connected();
    let services = vec![KeyService::Omdb, KeyService::Gemini];
    let bytes = net.clients[phone]
        .controller
        .ask_providers(vec![], services.clone(), net.now)
        .unwrap();
    net.send(phone, bytes);
    let prompt = net.prompt().unwrap();
    assert_eq!(
        prompt.asked,
        Some(Asked::Providers {
            providers: vec![],
            keys: services,
        })
    );
    assert_eq!(provider_grant(&net, phone), None);
    net.answer(Answer::Allow);
    let grant = provider_grant(&net, phone).expect("the phone may send them now");
    let keys = vec![
        made_up_key(KeyService::Omdb),
        made_up_key(KeyService::Gemini),
    ];
    let out = net.clients[phone]
        .controller
        .send_providers(&grant, vec![], keys.clone(), net.now);
    net.send_all(phone, out.send);
    let mut saved = take(&mut net, |a| match a {
        Action::SaveProviders {
            conn,
            providers,
            keys,
            ..
        } => {
            assert!(providers.is_empty());
            assert!(!format!("{a:?}").contains("made-up"));
            Some((*conn, keys.clone()))
        }
        _ => None,
    });
    assert_eq!(saved.len(), 1);
    let (conn, got) = saved.remove(0);
    assert_eq!(got, keys);

    let results = Saved {
        providers: vec![],
        keys: vec![
            KeyResult {
                service: KeyService::Omdb,
                outcome: KeyOutcome::Added,
            },
            KeyResult {
                service: KeyService::Gemini,
                outcome: KeyOutcome::Failed,
            },
        ],
    };
    let actions = net.target.providers_saved(conn, &grant, results.clone());
    net.handle(actions);
    assert_eq!(
        last_progress(&net, phone),
        Some(Progress::ProvidersDone(results))
    );
    // The target never sends a key back.
    assert!(!net.clients[phone]
        .controller
        .heard
        .iter()
        .any(|m| matches!(m, Message::ProvidersSend { .. })));
}

#[test]
fn a_denied_request_sends_no_key() {
    let (mut net, phone) = connected();
    let bytes = net.clients[phone]
        .controller
        .ask_providers(vec![], vec![KeyService::Omdb], net.now)
        .unwrap();
    net.send(phone, bytes);
    net.answer(Answer::Deny);
    assert_eq!(refused(&net, phone), Some(ErrorCode::Denied));
    // Even a send with no grant behind it goes nowhere.
    let keys = vec![made_up_key(KeyService::Omdb)];
    let out = net.clients[phone]
        .controller
        .send_providers("made-up", vec![], keys, net.now);
    assert!(out.send.is_empty());
}
