// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! The watcher against a headless mpv and streams from a loopback server
//! that cut out, stall or fail the way real servers do.

use super::*;
use crate::loadfile::loadfile;
use crate::test_support::{
    after_seconds, live_wav, player, wait_until, wav, MediaDir, Reply, Server, TestApp,
};
use serde_json::json;
use std::sync::mpsc;
use std::thread::JoinHandle;
use tauri::test::MockRuntime;

/// Plays streams four times as fast, so seconds of audio take a fraction of
/// that. Recovery is measured in stream time, so the logic is the same.
const SPEED: (&str, &str) = ("speed", "4");

/// A URL that is never fetched.
const UNUSED_URL: &str = "http://example.test/live/1.ts";

/// A watcher for `url` on a new client of `player`.
fn watcher(app: &TestApp, player: &Mpv, url: &str) -> Watcher<MockRuntime> {
    let client = player.create_client(None).expect("create a client");
    Watcher::new(
        client,
        url.to_string(),
        app.handle(),
        Arc::new(AtomicBool::new(false)),
        Arc::default(),
    )
}

/// A watcher running on a thread of its own, as `spawn` runs it. Dropping
/// it sets the kill flag, so a failed test doesn't leave it running.
struct Running {
    thread: Option<JoinHandle<()>>,
    kill: Arc<AtomicBool>,
}

impl Running {
    fn start(watcher: Watcher<MockRuntime>) -> Self {
        let kill = watcher.kill.clone();
        let thread = std::thread::spawn(move || watcher.run());
        Self {
            thread: Some(thread),
            kill,
        }
    }

    fn wait_for_exit(mut self) {
        let thread = self.thread.take().unwrap();
        wait_until("the watcher to exit", || thread.is_finished());
        thread.join().expect("the watcher thread panicked");
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.kill.store(true, Ordering::Release);
    }
}

fn names(events: &[(&'static str, serde_json::Value)]) -> Vec<&'static str> {
    events.iter().map(|(name, _)| *name).collect()
}

/// How many reloads `failed_before` has used up.
const PRIOR_ATTEMPTS: u32 = 5;

/// A watcher whose stream already failed `PRIOR_ATTEMPTS` times. Its next
/// reload waits 16 seconds, so `on_signal` only schedules it and nothing is
/// fetched, even when a slow machine takes seconds between signals.
fn failed_before(app: &TestApp, player: &Mpv) -> Watcher<MockRuntime> {
    let mut watcher = watcher(app, player, UNUSED_URL);
    watcher.attempt = PRIOR_ATTEMPTS;
    watcher
}

#[test]
fn reloads_a_dropped_stream_where_it_stopped() {
    // The connection drops six seconds in, the first reload gets a 404 and
    // the second gets the whole stream.
    let server = Server::start(
        wav(20),
        vec![Reply::CutAfter(after_seconds(6)), Reply::Status(404)],
    );
    let url = server.url();
    let app = TestApp::new();
    let events = app.record(&[EVENT_RECONNECTING, EVENT_RECONNECTED, EVENT_LOAD_FAILED]);
    let player = player(&[SPEED]);
    let running = Running::start(watcher(&app, &player, &url));

    loadfile(&player, &url, None).unwrap();
    events.wait_for(EVENT_RECONNECTED);
    // mpv runs out of data a little before the cut, at about four and a half
    // seconds. Starting over would put this near one second.
    let pos = player.get_property::<f64>("time-pos").unwrap();
    assert!(pos > 3.0, "playing at {pos}");

    assert_eq!(
        names(&events.all()),
        [EVENT_RECONNECTING, EVENT_RECONNECTING, EVENT_RECONNECTED]
    );
    assert_eq!(
        events.payloads(EVENT_RECONNECTING),
        [
            json!({ "url": url, "attempt": 1 }),
            json!({ "url": url, "attempt": 2 }),
        ]
    );
    assert_eq!(events.payloads(EVENT_RECONNECTED), [json!({ "url": url })]);
    let requests = server.requests();
    assert!(requests.len() >= 3, "{requests:?}");

    player.command("quit", &[]).unwrap();
    running.wait_for_exit();
}

#[test]
fn spawn_starts_a_watcher_for_the_stream() {
    let server = Server::start(wav(20), vec![Reply::CutAfter(after_seconds(6))]);
    let url = server.url();
    let app = TestApp::new();
    let events = app.record(&[EVENT_RECONNECTING]);
    let player = player(&[SPEED]);
    let kill = Arc::new(AtomicBool::new(false));
    let client = player.create_client(None).expect("create a client");
    spawn(
        client,
        url.clone(),
        app.handle(),
        kill.clone(),
        Arc::default(),
    );

    loadfile(&player, &url, None).unwrap();
    assert_eq!(
        events.wait_for(EVENT_RECONNECTING),
        json!({ "url": url, "attempt": 1 })
    );
    // spawn keeps no handle to join. The watcher ends within a second of
    // the quit, when its wait for the next event times out.
    kill.store(true, Ordering::Release);
    player.command("quit", &[]).unwrap();
}

#[test]
fn gives_up_once_the_attempts_run_out() {
    let server = Server::start(wav(20), vec![Reply::CutAfter(after_seconds(6))]);
    let url = server.url();
    let app = TestApp::new();
    let events = app.record(&[EVENT_RECONNECTING, EVENT_LOAD_FAILED, EVENT_WINDOW_CLOSED]);
    let player = player(&[SPEED]);
    loadfile(&player, &url, None).unwrap();
    wait_until("the stream to drop", || {
        player.get_property::<bool>("eof-reached").unwrap_or(false)
    });

    // The watcher starts once the stream has dropped. Started earlier, it
    // would see the first second of playback as a recovery and start
    // counting again.
    let mut watcher = watcher(&app, &player, &url);
    watcher.attempt = MAX_ATTEMPTS;
    let running = Running::start(watcher);
    assert_eq!(events.wait_for(EVENT_LOAD_FAILED), json!({ "url": url }));

    // The watcher stays to report the fallback window closing.
    player.command("quit", &[]).unwrap();
    running.wait_for_exit();
    assert_eq!(
        names(&events.all()),
        [EVENT_LOAD_FAILED, EVENT_WINDOW_CLOSED]
    );
    assert_eq!(server.requests().len(), 1);
}

#[test]
fn after_giving_up_only_a_shutdown_counts() {
    let app = TestApp::new();
    let events = app.record(&[
        EVENT_RECONNECTING,
        EVENT_BUFFERING,
        EVENT_LOAD_FAILED,
        EVENT_WINDOW_CLOSED,
        EVENT_STATE_CHANGED,
    ]);
    let player = player(&[]);
    let mut watcher = watcher(&app, &player, UNUSED_URL);
    watcher.attempt = MAX_ATTEMPTS;
    watcher.arm_retry("test");
    assert!(watcher.gave_up);

    // Nothing is loaded, so each of these would otherwise arm a retry or
    // send an event.
    for signal in [
        Signal::EndFile(mpv_end_file_reason::Error),
        Signal::EofReached(true),
        Signal::PausedForCache(true),
        Signal::CoreIdle(true),
        Signal::PlaybackRestart,
    ] {
        assert!(watcher.on_signal(signal).is_continue());
    }
    assert!(watcher.next_retry_at.is_none());
    assert_eq!(watcher.attempt, MAX_ATTEMPTS + 1);

    // Nothing set the kill flag, as when the user closes the fallback window.
    assert!(watcher.on_signal(Signal::Shutdown).is_break());
    assert_eq!(
        events.all(),
        [
            (EVENT_LOAD_FAILED, json!({ "url": UNUSED_URL })),
            (EVENT_WINDOW_CLOSED, json!({ "url": UNUSED_URL })),
        ]
    );
}

#[test]
fn reports_a_stall_until_the_cache_refills() {
    // The server sends twelve seconds, then holds the connection open until
    // the test lets the rest through.
    let (release, held) = mpsc::channel();
    let server = Server::start(wav(20), vec![Reply::HoldAfter(after_seconds(12), held)]);
    let url = server.url();
    let app = TestApp::new();
    let events = app.record(&[EVENT_BUFFERING, EVENT_BUFFERED, EVENT_RECONNECTING]);
    let player = player(&[SPEED]);
    let running = Running::start(watcher(&app, &player, &url));

    loadfile(&player, &url, None).unwrap();
    // mpv only pauses for the cache once playback has started.
    wait_until("playback to start", || {
        player
            .get_property::<f64>("playback-time")
            .is_ok_and(|time| time > 0.0)
    });
    assert_eq!(events.wait_for(EVENT_BUFFERING), json!({ "url": url }));
    assert!(events.payloads(EVENT_BUFFERED).is_empty());

    release.send(()).unwrap();
    assert_eq!(events.wait_for(EVENT_BUFFERED), json!({ "url": url }));
    // The same read carried on, so nothing was reloaded.
    assert!(events.payloads(EVENT_RECONNECTING).is_empty());
    assert_eq!(server.requests().len(), 1);

    player.command("quit", &[]).unwrap();
    running.wait_for_exit();
}

#[test]
fn reloads_again_when_a_reload_never_moves() {
    let server = Server::start(wav(10), Vec::new());
    let url = server.url();
    let app = TestApp::new();
    let events = app.record(&[EVENT_RECONNECTING, EVENT_RECONNECTED]);
    let player = player(&[SPEED]);
    let mut watcher = watcher(&app, &player, &url);
    // The first reload restarted playback long enough ago to count as stuck.
    let stuck_for = Duration::from_secs(RECOVERY_STALL_TIMEOUT_SECS + 1);
    watcher.attempt = 1;
    watcher.recovery_baseline = Some(0.0);
    watcher.recovery_started_at = Some(Instant::now().checked_sub(stuck_for).unwrap());
    let running = Running::start(watcher);

    events.wait_for(EVENT_RECONNECTED);
    assert_eq!(
        events.all(),
        [
            (EVENT_RECONNECTING, json!({ "url": url, "attempt": 2 })),
            (EVENT_RECONNECTED, json!({ "url": url })),
        ]
    );
    assert!(!server.requests().is_empty());

    player.command("quit", &[]).unwrap();
    running.wait_for_exit();
}

#[test]
fn exits_once_its_kill_flag_is_set() {
    let app = TestApp::new();
    let player = player(&[]);
    let watcher = watcher(&app, &player, UNUSED_URL);
    let kill = watcher.kill.clone();
    let running = Running::start(watcher);

    kill.store(true, Ordering::Release);
    running.wait_for_exit();
}

#[test]
fn exits_when_the_player_shuts_down() {
    let app = TestApp::new();
    let events = app.record(&[EVENT_WINDOW_CLOSED]);
    let player = player(&[]);
    let running = Running::start(watcher(&app, &player, UNUSED_URL));

    // Nothing set the kill flag, as when the user closes the fallback window.
    player.command("quit", &[]).unwrap();
    running.wait_for_exit();
    assert_eq!(
        events.all(),
        [(EVENT_WINDOW_CLOSED, json!({ "url": UNUSED_URL }))]
    );
}

#[test]
fn a_shutdown_after_the_kill_flag_says_nothing() {
    let app = TestApp::new();
    let events = app.record(&[EVENT_WINDOW_CLOSED]);
    let player = player(&[]);
    let mut watcher = watcher(&app, &player, UNUSED_URL);

    // MpvState sets the flag, then destroys the player.
    watcher.kill.store(true, Ordering::Release);
    assert!(watcher.on_signal(Signal::Shutdown).is_break());
    assert!(events.all().is_empty(), "{:?}", events.all());
}

#[test]
fn only_an_error_or_an_early_end_arms_a_retry() {
    let app = TestApp::new();
    let player = player(&[]);
    let mut watcher = watcher(&app, &player, UNUSED_URL);

    // Nothing is loaded, so there is no position or duration, as on a live
    // stream, and any end of file is early.
    assert_eq!(
        watcher.end_file_trigger(mpv_end_file_reason::Error),
        Some("EndFile(Error)")
    );
    assert_eq!(
        watcher.end_file_trigger(mpv_end_file_reason::Eof),
        Some("EndFile(Eof premature)")
    );
    for reason in [
        mpv_end_file_reason::Stop,
        mpv_end_file_reason::Quit,
        mpv_end_file_reason::Redirect,
    ] {
        assert_eq!(watcher.end_file_trigger(reason), None, "reason {reason}");
    }

    // A retry that is already armed covers the same failure.
    watcher.next_retry_at = Some(Instant::now());
    assert_eq!(watcher.end_file_trigger(mpv_end_file_reason::Error), None);
    assert_eq!(watcher.end_file_trigger(mpv_end_file_reason::Eof), None);
}

#[test]
fn the_end_of_a_whole_file_is_not_a_failure() {
    let media = MediaDir::new();
    let path = media.file("tone.wav", &wav(10));
    let app = TestApp::new();
    let player = player(&[SPEED]);
    let mut watcher = watcher(&app, &player, &path);

    loadfile(&player, &path, Some("start=9")).unwrap();
    wait_until("the end of the file", || {
        player.get_property::<bool>("eof-reached").unwrap_or(false)
    });
    assert!(!watcher.is_premature_eof());
    assert_eq!(watcher.end_file_trigger(mpv_end_file_reason::Eof), None);
    assert!(watcher.on_signal(Signal::EofReached(true)).is_continue());
    assert_eq!(watcher.next_retry_at, None);
}

#[test]
fn recovery_starts_from_the_last_position_when_mpv_has_none() {
    let app = TestApp::new();
    let player = player(&[]);
    let mut watcher = watcher(&app, &player, UNUSED_URL);

    watcher.last_known_pos = Some(12.0);
    watcher.start_recovery_check();
    assert_eq!(watcher.recovery_baseline, Some(12.0));
    assert!(watcher.recovery_started_at.is_some());

    watcher.last_known_pos = None;
    watcher.start_recovery_check();
    assert_eq!(watcher.recovery_baseline, Some(0.0));
}

#[test]
fn remembers_only_real_positions_for_the_resume() {
    let app = TestApp::new();
    let player = player(&[]);
    let mut watcher = watcher(&app, &player, UNUSED_URL);

    watcher.on_time_pos(42.5);
    // A reload starts at zero, and mpv can report a position it can't
    // work out.
    for pos in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        watcher.on_time_pos(pos);
        assert_eq!(watcher.last_known_pos, Some(42.5), "after {pos}");
    }
}

#[test]
fn sends_buffering_and_buffered_once_each() {
    let app = TestApp::new();
    let events = app.record(&[EVENT_BUFFERING, EVENT_BUFFERED]);
    let player = player(&[]);
    let mut watcher = watcher(&app, &player, UNUSED_URL);

    // A full cache before any stall says nothing.
    watcher.on_paused_for_cache(false);
    for paused in [true, true, false, false] {
        watcher.on_paused_for_cache(paused);
    }
    assert_eq!(
        events.all(),
        [
            (EVENT_BUFFERING, json!({ "url": UNUSED_URL })),
            (EVENT_BUFFERED, json!({ "url": UNUSED_URL })),
        ]
    );
}

#[test]
fn says_when_the_video_stops_or_moves_and_after_a_seek() {
    let app = TestApp::new();
    let events = app.record(&[EVENT_STATE_CHANGED]);
    let player = player(&[]);
    let mut watcher = watcher(&app, &player, UNUSED_URL);

    for signal in [
        Signal::CoreIdle(true),
        Signal::TimePos(3.0),
        Signal::CoreIdle(false),
        Signal::PausedForCache(false),
        Signal::PlaybackRestart,
        Signal::Nothing,
    ] {
        assert!(watcher.on_signal(signal).is_continue());
    }
    assert_eq!(
        events.payloads(EVENT_STATE_CHANGED),
        vec![json!({ "url": UNUSED_URL }); 3]
    );
}

#[test]
fn mpv_reports_a_pause_a_resume_and_a_seek() {
    let server = Server::start(wav(20), Vec::new());
    let url = server.url();
    let app = TestApp::new();
    let player = player(&[]);
    let mut watcher = watcher(&app, &player, &url);
    watcher.observe();
    // Reads the watcher's events until `wanted` comes, as `run` reads them.
    let wait_for_signal = |wanted: Signal| {
        let what = format!("{wanted:?}");
        wait_until(&what, || signal(watcher.client.wait_event(0.1)) == wanted);
    };

    loadfile(&player, &url, None).unwrap();
    wait_for_signal(Signal::CoreIdle(false));
    player.set_property("pause", true).unwrap();
    wait_for_signal(Signal::CoreIdle(true));
    player.set_property("pause", false).unwrap();
    wait_for_signal(Signal::CoreIdle(false));
    player.command("seek", &["10", "absolute"]).unwrap();
    wait_for_signal(Signal::PlaybackRestart);
}

#[test]
fn a_reload_mpv_refuses_waits_like_the_next_attempt() {
    let app = TestApp::new();
    let player = player(&[]);
    // mpv can't take a URL with a NUL in it.
    let mut watcher = watcher(&app, &player, "http://example.test/a\0b");
    watcher.attempt = 2;
    watcher.recovery_baseline = Some(3.0);

    let before = Instant::now();
    watcher.reload();
    let after = Instant::now();
    let retry_at = watcher.next_retry_at.expect("another reload is scheduled");
    assert!(retry_at >= before + retry_delay(3) && retry_at <= after + retry_delay(3));
    assert_eq!(watcher.recovery_baseline, None);
}

#[test]
fn an_end_of_file_error_arms_a_retry() {
    let app = TestApp::new();
    let events = app.record(&[EVENT_RECONNECTING]);
    let player = player(&[]);
    let mut watcher = failed_before(&app, &player);

    let ended = Signal::EndFile(mpv_end_file_reason::Error);
    assert!(watcher.on_signal(ended).is_continue());
    assert!(watcher.next_retry_at.is_some());
    assert_eq!(
        events.payloads(EVENT_RECONNECTING),
        [json!({ "url": UNUSED_URL, "attempt": PRIOR_ATTEMPTS + 1 })]
    );
}

#[test]
fn one_failure_arms_one_retry_however_mpv_reports_it() {
    let app = TestApp::new();
    let events = app.record(&[EVENT_RECONNECTING]);
    let player = player(&[]);
    let mut watcher = failed_before(&app, &player);
    watcher.last_known_pos = Some(5.0);

    // Nothing is loaded, so the end counts as early, as on a live stream.
    for signal in [
        Signal::EofReached(true),
        Signal::EofReached(true),
        Signal::EndFile(mpv_end_file_reason::Error),
        Signal::IdleActive(true),
    ] {
        assert!(watcher.on_signal(signal).is_continue());
    }
    assert_eq!(
        events.payloads(EVENT_RECONNECTING),
        [json!({ "url": UNUSED_URL, "attempt": PRIOR_ATTEMPTS + 1 })]
    );
}

#[test]
fn going_idle_is_a_failure_only_after_playback() {
    let app = TestApp::new();
    let events = app.record(&[EVENT_RECONNECTING]);
    let player = player(&[]);
    let mut watcher = failed_before(&app, &player);

    // mpv starts out idle, before the stream has played.
    assert!(watcher.on_signal(Signal::IdleActive(true)).is_continue());
    assert!(events.all().is_empty());

    watcher.last_known_pos = Some(5.0);
    assert!(watcher.on_signal(Signal::IdleActive(true)).is_continue());
    assert_eq!(
        events.payloads(EVENT_RECONNECTING),
        [json!({ "url": UNUSED_URL, "attempt": PRIOR_ATTEMPTS + 1 })]
    );
}

#[test]
fn playback_counts_once_it_passes_the_first_second() {
    let app = TestApp::new();
    let player = player(&[]);
    let mut watcher = watcher(&app, &player, UNUSED_URL);

    for (pos, played) in [(None, false), (Some(1.0), false), (Some(1.5), true)] {
        watcher.last_known_pos = pos;
        assert_eq!(watcher.had_playback(), played, "at {pos:?}");
    }
}

#[test]
fn the_last_attempt_still_reloads() {
    let app = TestApp::new();
    let events = app.record(&[EVENT_RECONNECTING, EVENT_LOAD_FAILED]);
    let player = player(&[]);
    let mut watcher = watcher(&app, &player, UNUSED_URL);
    watcher.attempt = MAX_ATTEMPTS - 1;

    watcher.arm_retry("test");
    assert!(!watcher.gave_up);
    assert!(watcher.next_retry_at.is_some());
    watcher.arm_retry("test");
    assert!(watcher.gave_up);
    assert!(watcher.next_retry_at.is_none());
    assert_eq!(
        events.all(),
        [
            (
                EVENT_RECONNECTING,
                json!({ "url": UNUSED_URL, "attempt": MAX_ATTEMPTS })
            ),
            (EVENT_LOAD_FAILED, json!({ "url": UNUSED_URL })),
        ]
    );
}

#[test]
fn a_retry_waits_out_its_backoff() {
    let app = TestApp::new();
    let player = player(&[]);
    let mut watcher = watcher(&app, &player, UNUSED_URL);
    watcher.attempt = 2;

    let before = Instant::now();
    watcher.arm_retry("test");
    let after = Instant::now();
    let retry_at = watcher.next_retry_at.expect("a reload is scheduled");
    assert!(retry_at >= before + retry_delay(3) && retry_at <= after + retry_delay(3));
}

/// A live channel whose server goes away after six seconds, and the player
/// that has played all of it. `ranges` is whether the server offers byte
/// ranges. It refuses the next `refusals` requests.
fn lost_live_stream(ranges: bool, refusals: usize) -> (Server, Mpv) {
    let lost = Reply::Live {
        n: after_seconds(6),
        ranges,
    };
    let mut replies = vec![lost];
    replies.extend((0..refusals).map(|_| Reply::Status(404)));
    let server = Server::start(live_wav(20), replies);
    let player = player(&[SPEED]);
    loadfile(&player, &server.url(), None).unwrap();
    wait_until("the buffer to play out", || {
        player.get_property::<bool>("eof-reached").unwrap_or(false)
    });
    // mpv's own numbers look like a movie's end.
    let pos = player.get_property::<f64>("time-pos").unwrap();
    let duration = player.get_property::<f64>("duration").unwrap();
    assert!(!ended_early(Some(pos), Some(duration)), "{pos} {duration}");
    (server, player)
}

#[test]
fn a_live_channel_that_played_out_its_buffer_was_lost() {
    for ranges in [false, true] {
        // With ranges, FFmpeg asks for the rest several times by itself.
        let (_server, player) = lost_live_stream(ranges, 50);
        assert!(dropped(&player, true), "ranges {ranges}");
        assert!(!dropped(&player, false), "ranges {ranges}");
    }
}

#[test]
fn reloads_a_live_channel_that_played_out_its_buffer() {
    let (server, player) = lost_live_stream(false, 1);
    let app = TestApp::new();
    let events = app.record(&[EVENT_RECONNECTING, EVENT_RECONNECTED]);
    let watcher = watcher(&app, &player, &server.url());
    watcher.live.store(true, Ordering::Release);
    let running = Running::start(watcher);

    events.wait_for(EVENT_RECONNECTED);

    player.command("quit", &[]).unwrap();
    running.wait_for_exit();
}

#[test]
fn a_movie_listed_as_a_live_channel_still_ends() {
    let server = Server::start(wav(10), vec![]);
    let player = player(&[SPEED]);
    loadfile(&player, &server.url(), Some("start=9")).unwrap();
    wait_until("the end of the movie", || {
        player.get_property::<bool>("eof-reached").unwrap_or(false)
    });
    assert!(!dropped(&player, true));
}
