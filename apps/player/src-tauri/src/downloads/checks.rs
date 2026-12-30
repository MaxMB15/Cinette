// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Checks which tracks a stream has: when the user downloads it, to ask which
//! audio to keep, and just before each episode, whose tracks can differ.

use crate::streams::{probe, probe_unless};
use mvp_core::streams::format::Container;
use mvp_core::streams::probe::{ProbeError, Probed};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tauri::{AppHandle, Runtime};
use tokio::sync::oneshot;

/// How long to wait after a check before the next connection to the provider.
/// Many accounts allow one, and a panel can count a closed one a little longer.
const LET_GO: Duration = Duration::from_secs(1);

/// An audio track, for the user to choose from.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadTrack {
    pub language: Option<String>,
    pub title: Option<String>,
    pub codec: String,
    pub layout: Option<String>,
    pub default: bool,
}

/// The checks before downloads that run now, and what the ones for the user's
/// question found.
#[derive(Default)]
pub(crate) struct Checks {
    /// By download id. Dropping the sender ends the check.
    running: Mutex<HashMap<String, (u64, oneshot::Sender<()>)>>,
    count: AtomicU64,
    /// By URL, so a movie the user was just asked about isn't checked twice.
    found: Mutex<HashMap<String, Probed>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One check before a download. Another for the same download, or a stop,
/// takes its place.
pub(crate) struct Check {
    id: String,
    number: u64,
    ended: oneshot::Receiver<()>,
}

impl Checks {
    pub(crate) fn begin(&self, id: &str) -> Check {
        let number = self.count.fetch_add(1, Ordering::Relaxed);
        let (keep, ended) = oneshot::channel();
        lock(&self.running).insert(id.to_string(), (number, keep));
        Check {
            id: id.to_string(),
            number,
            ended,
        }
    }

    /// End the check for `id`, if one runs.
    pub(crate) fn cancel(&self, id: &str) {
        lock(&self.running).remove(id);
    }

    pub(crate) fn cancel_all(&self) {
        lock(&self.running).clear();
    }

    /// Takes `check` off the list. False when it was ended before.
    pub(crate) fn finish(&self, check: &Check) -> bool {
        let mut running = lock(&self.running);
        let ours = running
            .get(&check.id)
            .is_some_and(|(number, _)| *number == check.number);
        if ours {
            running.remove(&check.id);
        }
        ours
    }

    /// What the user's question found out about `url`. A download made later
    /// checks again.
    pub(crate) fn take_found(&self, url: &str) -> Option<Probed> {
        lock(&self.found).remove(url)
    }
}

/// What `url` has, for the download `check` is for. It tries twice, since a
/// panel can still count the connection that just closed. None when neither
/// try worked, or the check was ended.
pub(crate) async fn before_download<R: Runtime>(
    app: &AppHandle<R>,
    url: &str,
    check: &mut Check,
) -> Option<Probed> {
    for _ in 0..2 {
        // Set once the check is ended, whose receiver can't be asked again.
        let mut over = false;
        let found = probe_unless(app, url, async {
            let _ = (&mut check.ended).await;
            over = true;
        })
        .await;
        if over {
            return None;
        }
        if tokio::time::timeout(LET_GO, &mut check.ended).await.is_ok() {
            return None;
        }
        if let Ok(found) = found {
            return Some(found);
        }
    }
    None
}

/// The audio tracks of `url` to choose from. Empty for HLS, where ffmpeg
/// picks, since the same audio can be there once for each quality.
pub(crate) async fn audio_tracks<R: Runtime>(
    app: &AppHandle<R>,
    checks: &Checks,
    url: &str,
) -> Result<Vec<DownloadTrack>, ProbeError> {
    let probed = probe(app, url).await?;
    if matches!(probed.container, Container::HlsTs | Container::HlsFmp4) {
        return Ok(Vec::new());
    }
    let tracks = probed.audio_tracks.iter().map(|track| DownloadTrack {
        language: track.language.clone(),
        title: track.title.clone(),
        codec: track.codec.clone(),
        layout: track.layout.clone(),
        default: track.default,
    });
    let tracks = tracks.collect();
    lock(&checks.found).insert(url.to_string(), probed);
    Ok(tracks)
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;
    use crate::downloads::manager::{enqueue_record, pump, stop_one, DownloadManager};
    use crate::downloads::test_support::{
        add_channel, download, missing_url, movie, stalls, wav, Events,
    };
    use crate::test_support::TestApp;
    use mvp_core::downloads::model::{DownloadKind, DownloadRecord, DownloadStatus};
    use mvp_core::downloads::tracks::{AudioChoice, MissingAudio};
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::sync::Arc;
    use tauri::Manager;
    use tauri_plugin_shell::ShellExt;

    /// A film with audio in these languages, the second of three a commentary,
    /// as the bundled ffmpeg makes it.
    async fn film(app: &TestApp, languages: &[&str]) -> Vec<u8> {
        let dir = tempfile::tempdir().unwrap();
        let sound = dir.path().join("sound.wav");
        std::fs::write(&sound, wav(10_000)).unwrap();
        let film = dir.path().join("film.mkv");
        let mut args: Vec<String> = Vec::new();
        for _ in languages {
            args.extend(["-i".into(), sound.to_string_lossy().into_owned()]);
        }
        for (i, language) in languages.iter().enumerate() {
            args.extend(["-map".into(), i.to_string()]);
            args.extend([format!("-metadata:s:a:{i}"), format!("language={language}")]);
        }
        args.extend(["-metadata:s:a:1", "title=Commentary", "-c", "copy"].map(String::from));
        args.push(film.to_string_lossy().into_owned());
        let ffmpeg = app
            .handle()
            .shell()
            .sidecar(crate::downloads::FFMPEG_SIDECAR);
        let made = ffmpeg.unwrap().args(args).output().await.unwrap();
        assert!(
            made.status.success(),
            "{}",
            String::from_utf8_lossy(&made.stderr)
        );
        std::fs::read(film).unwrap()
    }

    /// Serves `body`, and counts how often it's fetched.
    fn serve(body: Vec<u8>) -> (String, Arc<AtomicU64>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind a loopback port");
        let url = format!("http://{}/film.mkv", listener.local_addr().unwrap());
        let fetched = Arc::new(AtomicU64::new(0));
        let count = fetched.clone();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut lines = BufReader::new(stream.try_clone().unwrap()).lines();
                let request = lines.next().and_then(Result::ok).unwrap_or_default();
                while lines.next().is_some_and(|l| l.is_ok_and(|l| !l.is_empty())) {}
                let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", body.len());
                // A client that hangs up early is fine.
                let _ = stream.write_all(head.as_bytes());
                if request.starts_with("GET") {
                    count.fetch_add(1, Ordering::SeqCst);
                    let _ = stream.write_all(&body);
                }
            }
        });
        (url, fetched)
    }

    fn add(app: &TestApp, id: &str, url: &str, language: &str) -> String {
        add_channel(app, &movie(id, id, url));
        let audio = AudioChoice {
            language: Some(language.into()),
            track: 0,
            of: 0,
        };
        let kind = DownloadKind::Movie;
        enqueue_record(&app.handle(), id, id, url, kind, None, Some(audio)).unwrap()
    }

    /// The languages of the audio in a finished download.
    async fn languages(app: &TestApp, done: &DownloadRecord) -> Vec<Option<String>> {
        let probed = probe(&app.handle(), &done.dest_path).await.unwrap();
        probed
            .audio_tracks
            .into_iter()
            .map(|t| t.language)
            .collect()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_download_keeps_only_the_audio_the_user_chose() {
        let app = TestApp::new();
        let events = Events::watch(&app);
        let (url, _) = serve(film(&app, &["eng", "eng", "dut"]).await);
        let id = add(&app, "Dune", &url, "nld");
        pump(&app.handle()).unwrap();
        let done = events.wait_for(&id, DownloadStatus::Completed);
        assert_eq!(languages(&app, &done).await, [Some("dut".to_string())]);
        assert_eq!(done.missing_audio, None);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_download_without_that_audio_says_what_it_kept() {
        let app = TestApp::new();
        let events = Events::watch(&app);
        let (url, _) = serve(film(&app, &["eng", "fra"]).await);
        let id = add(&app, "Dune", &url, "nld");
        pump(&app.handle()).unwrap();
        let done = events.wait_for(&id, DownloadStatus::Completed);
        assert_eq!(languages(&app, &done).await, [Some("eng".to_string())]);
        let missing = MissingAudio {
            wanted: Some("nld".into()),
            kept: Some("eng".into()),
        };
        assert_eq!(done.missing_audio, Some(missing));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_question_lists_the_tracks_and_spares_the_download_a_check() {
        let app = TestApp::new();
        let events = Events::watch(&app);
        let (url, fetched) = serve(film(&app, &["eng", "eng", "dut"]).await);
        let handle = app.handle();
        let manager = handle.state::<DownloadManager>();
        let tracks = audio_tracks(&handle, &manager.checks, &url).await.unwrap();
        let named: Vec<_> = tracks
            .iter()
            .map(|t| (t.language.as_deref(), t.title.as_deref()))
            .collect();
        assert_eq!(
            named,
            [
                (Some("eng"), None),
                (Some("eng"), Some("Commentary")),
                (Some("dut"), None)
            ]
        );
        assert_eq!(fetched.load(Ordering::SeqCst), 1);

        let id = add(&app, "Dune", &url, "dut");
        pump(&handle).unwrap();
        events.wait_for(&id, DownloadStatus::Completed);
        assert_eq!(fetched.load(Ordering::SeqCst), 2);
        // Used up, so a download made later checks again.
        assert_eq!(manager.checks.take_found(&url), None);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn stopping_a_check_frees_its_slot() {
        let app = TestApp::new();
        let events = Events::watch(&app);
        app.handle().state::<DownloadManager>().set_concurrency(1);
        let waiting = add(&app, "Stuck", stalls(), "nld");
        let (url, _) = serve(film(&app, &["eng", "dut"]).await);
        let next = add(&app, "Dune", &url, "nld");
        pump(&app.handle()).unwrap();
        assert_eq!(
            download(&app, &next).unwrap().status,
            DownloadStatus::Queued
        );

        stop_one(&app.handle(), &waiting).unwrap();
        events.wait_for(&next, DownloadStatus::Completed);
        assert_eq!(
            download(&app, &waiting).unwrap().status,
            DownloadStatus::Cancelled
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_source_that_cant_be_checked_fails_with_the_downloads_own_reason() {
        let app = TestApp::new();
        let events = Events::watch(&app);
        let id = add(&app, "Gone", &missing_url("gone"), "nld");
        pump(&app.handle()).unwrap();
        let failed = events.wait_for(&id, DownloadStatus::Failed);
        // In plain words, with ffmpeg's own after them.
        let error = failed.error.unwrap();
        assert!(error.starts_with("The provider couldn't find the "), "{error}");
        assert!(error.contains("404"), "{error}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_file_that_cant_get_its_name_fails_the_download() {
        let app = TestApp::new();
        let events = Events::watch(&app);
        let (url, _) = serve(film(&app, &["eng", "dut"]).await);
        let id = add(&app, "Dune", &url, "dut");
        let part = download(&app, &id).unwrap().dest_path;
        // A folder with something in it can't be replaced by a file.
        std::fs::create_dir_all(format!("{}/x", part.trim_end_matches(".part"))).unwrap();
        pump(&app.handle()).unwrap();
        let failed = events.wait_for(&id, DownloadStatus::Failed);
        assert!(failed.error.unwrap().starts_with("The download stopped"));
        assert!(!std::path::Path::new(&part).exists());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_user_can_choose_from_the_tracks_of_the_source() {
        let app = TestApp::new();
        let (url, _) = serve(film(&app, &["eng", "dut"]).await);
        let tracks = crate::commands::get_download_audio(app.handle(), url)
            .await
            .unwrap();
        let languages: Vec<_> = tracks.iter().map(|t| t.language.as_deref()).collect();
        assert_eq!(languages, [Some("eng"), Some("dut")]);
    }

    #[test]
    fn quitting_ends_every_check() {
        let checks = Checks::default();
        let (a, b) = (checks.begin("a"), checks.begin("b"));
        checks.cancel_all();
        assert!(!checks.finish(&a));
        assert!(!checks.finish(&b));
    }

    #[test]
    fn a_newer_check_takes_the_place_of_an_older_one() {
        let checks = Checks::default();
        let old = checks.begin("a");
        let new = checks.begin("a");
        assert!(!checks.finish(&old));
        assert!(checks.finish(&new));
        assert!(!checks.finish(&new));
        let stopped = checks.begin("b");
        checks.cancel("b");
        assert!(!checks.finish(&stopped));
    }
}
