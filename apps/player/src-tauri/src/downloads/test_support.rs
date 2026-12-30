// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Records, channels, a loopback video server and event waiting for the
//! download tests.
//!
//! The tests run the real bundled ffmpeg. The build copies it into the
//! profile's folder, such as `target/debug`, and `TestApp::new` copies it
//! next to the test binary when the shell plugin wouldn't look there. So the
//! tests need `scripts/fetch-ffmpeg.sh` to have run, as every build does.

use super::FFMPEG_SIDECAR;
use crate::test_support::TestApp;
use mvp_core::downloads::model::{DownloadKind, DownloadRecord, DownloadStatus};
use mvp_core::http::test_server::{route, serve_routes};
use mvp_core::models::channel::Channel;
use std::cell::RefCell;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::process::Command;
use std::sync::mpsc::{self, Receiver};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tauri::Listener;

/// A source that never sends anything, so a download of it runs until the
/// app kills its ffmpeg, or until ffmpeg gives up after 15 seconds. ffmpeg
/// connects to a loopback port that takes the connection and keeps it open
/// without a word. Closing ffmpeg's standard input doesn't end it, so a test
/// can tell an ffmpeg the app killed from one it only let go of. The size
/// probe turns the URL down at once.
pub(crate) fn stalls() -> &'static str {
    static URL: OnceLock<String> = OnceLock::new();
    URL.get_or_init(|| {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind a loopback port");
        let addr = listener.local_addr().expect("read the bound address");
        std::thread::spawn(move || {
            // Every connection stays open until the test process ends.
            let mut open = Vec::new();
            for stream in listener.incoming().flatten() {
                open.push(stream);
            }
        });
        format!("tcp://{addr}")
    })
}

/// Audio samples in the video `video_url` serves.
const SAMPLES: usize = 1_000_000;

/// The length of the video `video_url` serves. The size probe ignores a
/// video length under a megabyte, set by the private `MIN_VIDEO_BYTES` in
/// `mvp_core::downloads::size`, so this has to stay above it by hand.
pub(crate) const VIDEO_BYTES: i64 = 44 + SAMPLES as i64;

/// The longest a test waits for a download to get somewhere. ffmpeg takes a
/// few hundredths of a second with the video here, so this only matters on a
/// badly overloaded machine.
const WAIT_LIMIT: Duration = Duration::from_secs(30);

/// A download of `dest_path` with the title the channel fixtures use.
pub(crate) fn record(id: &str, status: DownloadStatus, dest_path: &str) -> DownloadRecord {
    DownloadRecord {
        id: id.into(),
        channel_id: format!("c-{id}"),
        title: "Dune (2021)".into(),
        kind: DownloadKind::Movie,
        series_channel_id: None,
        status,
        dest_path: dest_path.into(),
        total_bytes: None,
        downloaded_bytes: 0,
        avg_rate_bps: None,
        error: None,
        created_at: 0,
        finished_at: None,
        keep: false,
        last_played_at: None,
        source_channel_id: None,
        start_at: None,
        end_at: None,
        program_title: None,
        program_start: None,
        program_end: None,
        audio: None,
        missing_audio: None,
    }
}

/// A download that finished at the start of 1970, so any retention setting
/// finds it due.
pub(crate) fn finished(id: &str, dest_path: &Path) -> DownloadRecord {
    DownloadRecord {
        finished_at: Some(0),
        ..record(id, DownloadStatus::Completed, &dest_path.to_string_lossy())
    }
}

/// A movie channel that plays `url`.
pub(crate) fn movie(id: &str, name: &str, url: &str) -> Channel {
    Channel {
        id: id.into(),
        name: name.into(),
        url: url.into(),
        group_title: "Movies".into(),
        content_type: "movie".into(),
        ..Channel::default()
    }
}

/// Save `channel` in the app's cache, as a playlist load would.
pub(crate) fn add_channel(app: &TestApp, channel: &Channel) {
    let state = app.state();
    let cache = state.cache.lock().unwrap();
    cache.upsert_channel("p1", channel).unwrap();
}

/// Save `rec` in the app's cache.
pub(crate) fn add_download(app: &TestApp, rec: &DownloadRecord) {
    let state = app.state();
    let cache = state.cache.lock().unwrap();
    cache.upsert_download(rec).unwrap();
}

/// The app's record of download `id`.
pub(crate) fn download(app: &TestApp, id: &str) -> Option<DownloadRecord> {
    let state = app.state();
    let cache = state.cache.lock().unwrap();
    cache.get_download(id).unwrap()
}

/// The URL of a video the loopback server sends whole, with a
/// `Content-Length`.
pub(crate) fn video_url(name: &str) -> String {
    format!("{}/video/{name}.mkv", server())
}

/// A URL on the loopback server that answers 404 Not Found.
pub(crate) fn missing_url(name: &str) -> String {
    format!("{}/missing/{name}.mkv", server())
}

/// The URL of a video with no samples in it.
pub(crate) fn empty_url(name: &str) -> String {
    format!("{}/empty/{name}.mkv", server())
}

/// The URL of an HLS playlist whose only segment is missing.
pub(crate) fn no_segments_url() -> String {
    format!("{}/list/video.m3u8", server())
}

/// What the server of [`dropping_url`] does about the second half.
#[derive(Clone, Copy)]
pub(crate) enum Rest {
    Sends,
    /// Answers 403, as a provider that still counts the first connection.
    Refuses,
    /// Never offers it, since it takes no byte ranges.
    CantResume,
}

/// The URL of a video whose connection drops halfway.
pub(crate) fn dropping_url(rest: Rest) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind a loopback port");
    let addr = listener.local_addr().expect("read the bound address");
    std::thread::spawn(move || {
        let mut dropped = false;
        for mut stream in listener.incoming().flatten() {
            // A client that hangs up early is fine.
            let _ = answer_halfway(&mut stream, rest, &mut dropped);
        }
    });
    format!("http://{addr}/video.mkv")
}

/// The address of a server that sends one video at a time, as a provider does
/// for an account with one connection. It answers 403 to anyone else, and
/// takes a moment over each video. Any path is a video.
pub(crate) fn one_connection_server() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind a loopback port");
    let addr = listener.local_addr().expect("read the bound address");
    let busy = Arc::new(AtomicBool::new(false));
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let busy = Arc::clone(&busy);
            std::thread::spawn(move || {
                let mine = !busy.swap(true, Ordering::SeqCst);
                let _ = answer_slowly(&mut stream, mine);
                if mine {
                    busy.store(false, Ordering::SeqCst);
                }
            });
        }
    });
    format!("http://{addr}")
}

fn answer_slowly(stream: &mut TcpStream, sends: bool) -> std::io::Result<()> {
    let request = read_request(stream)?;
    if request.starts_with("HEAD") || !sends {
        return stream.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
    }
    let video = wav(SAMPLES);
    let (first, second) = video.as_bytes().split_at(video.len() / 2);
    write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        video.len()
    )?;
    stream.write_all(first)?;
    std::thread::sleep(Duration::from_millis(700));
    stream.write_all(second)
}

/// Reads a request up to the end of its headers and returns its first line.
fn read_request(stream: &TcpStream) -> std::io::Result<String> {
    let mut lines = BufReader::new(stream.try_clone()?).lines();
    let request = lines.next().transpose()?.unwrap_or_default();
    while lines
        .next()
        .transpose()?
        .is_some_and(|line| !line.is_empty())
    {}
    Ok(request)
}

fn answer_halfway(stream: &mut TcpStream, rest: Rest, dropped: &mut bool) -> std::io::Result<()> {
    let request = read_request(stream)?;
    // The size probe gets no answer it can use.
    if request.starts_with("HEAD") || *dropped && matches!(rest, Rest::Refuses) {
        return stream.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
    }
    let video = wav(SAMPLES);
    let (first, second) = video.as_bytes().split_at(video.len() / 2);
    let (status, offer) = match rest {
        Rest::CantResume => ("200 OK", String::new()),
        _ => {
            let start = if *dropped { first.len() } else { 0 };
            let (end, total) = (video.len() - 1, video.len());
            (
                "206 Partial Content",
                format!("Content-Range: bytes {start}-{end}/{total}\r\n"),
            )
        }
    };
    let length = if *dropped { second.len() } else { video.len() };
    write!(
        stream,
        "HTTP/1.1 {status}\r\n{offer}Content-Length: {length}\r\n\r\n"
    )?;
    stream.write_all(if *dropped { second } else { first })?;
    *dropped = true;
    Ok(())
}

/// One server for every test, since each video is a megabyte. It answers
/// one request at a time, so downloads that run at once take turns.
fn server() -> &'static str {
    static URL: OnceLock<String> = OnceLock::new();
    URL.get_or_init(|| {
        serve_routes(vec![
            route("/video/", "200 OK", wav(SAMPLES)),
            route("/empty/", "200 OK", wav(0)),
            route(
                "/list/",
                "200 OK",
                "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n/missing/1.ts\n#EXT-X-ENDLIST\n",
            ),
        ])
        .0
    })
}

/// A WAV file of 8-bit mono samples at 8 kHz, all the same value. The test
/// server sends text, and every byte of this one is ASCII.
pub(crate) fn wav(samples: usize) -> String {
    let mut bytes = b"RIFF".to_vec();
    bytes.extend_from_slice(&(36 + samples as u32).to_le_bytes());
    bytes.extend_from_slice(b"WAVEfmt ");
    // The format chunk's length, then PCM, one channel, the sample rate, the
    // byte rate, the bytes per sample and the bits per sample.
    bytes.extend_from_slice(&16u32.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&8000u32.to_le_bytes());
    bytes.extend_from_slice(&8000u32.to_le_bytes());
    bytes.extend_from_slice(&1u16.to_le_bytes());
    bytes.extend_from_slice(&8u16.to_le_bytes());
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&(samples as u32).to_le_bytes());
    bytes.resize(bytes.len() + samples, b'@');
    String::from_utf8(bytes).expect("every byte is ASCII")
}

/// An event the app sent the frontend about a download. Tests hold only a
/// handful, so the record isn't boxed to shrink the enum.
#[allow(clippy::large_enum_variant)]
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum DownloadEvent {
    Progress(DownloadRecord),
    Removed(String),
}

/// The download events one app sends, kept from when the test starts
/// watching.
pub(crate) struct Events {
    incoming: Receiver<DownloadEvent>,
    seen: RefCell<Vec<DownloadEvent>>,
}

impl Events {
    pub(crate) fn watch(app: &TestApp) -> Self {
        let (progress, incoming) = mpsc::channel();
        let removed = progress.clone();
        let handle = app.handle();
        handle.listen_any("download://progress", move |event| {
            let rec = serde_json::from_str(event.payload()).expect("a download record");
            let _ = progress.send(DownloadEvent::Progress(rec));
        });
        handle.listen_any("download://removed", move |event| {
            let id = serde_json::from_str(event.payload()).expect("a download id");
            let _ = removed.send(DownloadEvent::Removed(id));
        });
        Self {
            incoming,
            seen: RefCell::default(),
        }
    }

    /// Every event sent so far, oldest first.
    pub(crate) fn sent(&self) -> Vec<DownloadEvent> {
        let mut seen = self.seen.borrow_mut();
        seen.extend(self.incoming.try_iter());
        seen.clone()
    }

    /// The records sent so far for download `id`, oldest first.
    pub(crate) fn progress(&self, id: &str) -> Vec<DownloadRecord> {
        self.sent()
            .into_iter()
            .filter_map(|event| match event {
                DownloadEvent::Progress(rec) if rec.id == id => Some(rec),
                _ => None,
            })
            .collect()
    }

    /// Waits for a record of download `id` with `status` and returns it. A
    /// download's last record goes out once ffmpeg has stopped and its files
    /// are dealt with, so a test can check them right after.
    #[track_caller]
    pub(crate) fn wait_for(&self, id: &str, status: DownloadStatus) -> DownloadRecord {
        let mut found = None;
        // The id stays out of the panic message, since CodeQL takes the ids
        // `uuid_like` makes for secrets. The panic points at the test's
        // call, which names the status.
        wait_until("the download gets the status the test waits for", || {
            found = self.progress(id).into_iter().find(|r| r.status == status);
            found.is_some()
        });
        found.expect("checked by wait_until")
    }
}

/// Waits until `done` holds, checking it every few milliseconds. Panics when
/// it takes too long, at the line of the test that waited, with `what` in
/// the message.
#[track_caller]
pub(crate) fn wait_until(what: &'static str, done: impl FnMut() -> bool) {
    wait_within(WAIT_LIMIT, what, done);
}

/// Like `wait_until`, but gives up after `limit`.
#[track_caller]
pub(crate) fn wait_within(limit: Duration, what: &'static str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + limit;
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting until {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Whether process `pid` is still there.
pub(crate) fn process_runs(pid: u32) -> bool {
    let out = Command::new("ps")
        .args(["-o", "pid=", "-p", &pid.to_string()])
        .output()
        .expect("run ps");
    !String::from_utf8_lossy(&out.stdout).trim().is_empty()
}

/// Whether an ffmpeg is writing into `dir`. This reads every process's
/// arguments, since an ffmpeg the app killed rather than tracked leaves no
/// handle behind to ask.
pub(crate) fn ffmpeg_writes_into(dir: &Path) -> bool {
    let out = Command::new("ps")
        .args(["-A", "-ww", "-o", "args="])
        .output()
        .expect("run ps");
    let dir = dir.to_string_lossy();
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .any(|line| line.contains(FFMPEG_SIDECAR) && line.contains(dir.as_ref()))
}
