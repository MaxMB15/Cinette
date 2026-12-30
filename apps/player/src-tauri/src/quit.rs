// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Asks before quitting while that would end a recording or a download.
//!
//! Closing the window quits the app. On macOS so does Quit in the menu, which
//! ends the app without closing the window first, so that item is the app's
//! own. Quit in the Dock's menu and shutting the computer down don't ask.

use crate::commands::AppState;
use crate::downloads::manager::now_secs;
use mvp_core::downloads::model::{DownloadRecord, DownloadStatus};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

/// How far ahead a scheduled recording is worth a warning, in seconds. One
/// that's days away shouldn't stop every quit until then.
const SOON_SECS: i64 = 12 * 60 * 60;

/// What closing Cinette at `now` would end or miss, or None when nothing.
fn risk(records: &[DownloadRecord], now: i64) -> Option<String> {
    let with = |status| records.iter().filter(move |r| r.status == status);
    let recording: Vec<_> = with(DownloadStatus::Recording).collect();
    let mut soon: Vec<_> = with(DownloadStatus::Scheduled)
        .filter_map(|r| Some((r.start_at?, r)))
        .filter(|(start, _)| start - now <= SOON_SECS)
        .collect();
    soon.sort_by_key(|(start, _)| *start);
    let downloading = with(DownloadStatus::Downloading).count();

    let mut lines = Vec::new();
    match recording[..] {
        [] => {}
        [one] => lines.push(format!(
            "“{}” is being recorded. The recording stops, and misses everything until you open Cinette again.",
            name(one)
        )),
        _ => lines.push(format!(
            "{} programs are being recorded. The recordings stop, and miss everything until you open Cinette again.",
            recording.len()
        )),
    }
    match soon[..] {
        [] => {}
        [(start, one)] => lines.push(format!(
            "“{}” is set to record {}, which only works while Cinette is open.",
            name(one),
            starts_in(start - now)
        )),
        [(start, _), ..] => lines.push(format!(
            "{} recordings are set for the next 12 hours, the first {}. They only work while Cinette is open.",
            soon.len(),
            starts_in(start - now)
        )),
    }
    match downloading {
        0 => {}
        1 => lines.push("A download is running. It starts over next time.".into()),
        n => lines.push(format!(
            "{n} downloads are running. They start over next time."
        )),
    }
    (!lines.is_empty()).then(|| lines.join("\n\n"))
}

/// The program's name, or the channel's for a time range.
fn name(record: &DownloadRecord) -> &str {
    record.program_title.as_deref().unwrap_or(&record.title)
}

/// "in 5 minutes", "in an hour" or "in 3 hours", rounded down.
fn starts_in(secs: i64) -> String {
    match (secs / 60, secs / 3600) {
        (..=1, _) => "in a minute".into(),
        (minutes, 0) => format!("in {minutes} minutes"),
        (_, 1) => "in an hour".into(),
        (_, hours) => format!("in {hours} hours"),
    }
}

/// `risk` for the downloads and recordings the app has now. None too when
/// they can't be read, since the user must always be able to quit.
pub(crate) fn risk_now<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let state = app.try_state::<AppState>()?;
    let records = state.cache.lock().ok()?.list_downloads().ok()?;
    risk(&records, now_secs())
}

/// The dialog is open, so another try to close the window doesn't open more.
static ASKING: AtomicBool = AtomicBool::new(false);

/// Whether the app can quit right away. If not, a dialog asks, and quits when
/// the user chooses to.
pub(crate) fn can_quit<R: Runtime>(app: &AppHandle<R>) -> bool {
    let Some(risk) = risk_now(app) else {
        return true;
    };
    if ASKING.swap(true, Ordering::SeqCst) {
        return false;
    }
    crate::show_main_window(app);
    let handle = app.clone();
    let mut dialog = app
        .dialog()
        .message(risk)
        .title("Quit Cinette?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Quit".into(),
            "Keep Cinette open".into(),
        ));
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.parent(&window);
    }
    dialog.show(move |quit| {
        ASKING.store(false, Ordering::SeqCst);
        if quit {
            handle.exit(0);
        }
    });
    false
}

#[cfg(target_os = "macos")]
pub(crate) mod menu {
    use tauri::menu::{Menu, MenuEvent, MenuItem};
    use tauri::{AppHandle, Runtime};

    const QUIT: &str = "quit";

    // mutants: skip FnValue: It only builds for macOS, and mutation runs build on Linux.
    /// Tauri's usual menu, with a Quit item that asks first.
    pub(crate) fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
        let menu = Menu::default(app)?;
        // The first menu is the app's own, and Quit is its last item.
        if let Some(app_menu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
            if let Some(last) = app_menu.items()?.len().checked_sub(1) {
                app_menu.remove_at(last)?;
            }
            let quit = MenuItem::with_id(app, QUIT, "Quit Cinette", true, Some("Cmd+Q"))?;
            app_menu.append(&quit)?;
        }
        Ok(menu)
    }

    // mutants: skip FnValue: It quits the app, which a test run wouldn't survive.
    pub(crate) fn on_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
        // mutants: skip BinaryOperator: It quits the app, which a test run wouldn't survive.
        if event.id() == QUIT && super::can_quit(app) {
            app.exit(0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::downloads::test_support::{add_download, record};
    use crate::test_support::TestApp;

    const NOW: i64 = 1_000_000;

    fn recording(id: &str, program: Option<&str>) -> DownloadRecord {
        DownloadRecord {
            title: "News 24".into(),
            program_title: program.map(Into::into),
            ..record(id, DownloadStatus::Recording, "")
        }
    }

    fn scheduled(id: &str, start_in: i64) -> DownloadRecord {
        DownloadRecord {
            title: "Match".into(),
            start_at: Some(NOW + start_in),
            ..record(id, DownloadStatus::Scheduled, "")
        }
    }

    #[test]
    fn nothing_is_at_risk_without_running_or_near_work() {
        let idle = [
            record("done", DownloadStatus::Completed, ""),
            record("waiting", DownloadStatus::Queued, ""),
            record("failed", DownloadStatus::Failed, ""),
            scheduled("tomorrow", SOON_SECS + 1),
        ];
        assert_eq!(risk(&idle, NOW), None);
        assert_eq!(risk(&[], NOW), None);
    }

    #[test]
    fn a_recording_is_named_after_its_program_or_channel() {
        let named = risk(&[recording("a", Some("The Final"))], NOW).unwrap();
        assert!(
            named.starts_with("“The Final” is being recorded."),
            "{named}"
        );
        let range = risk(&[recording("a", None)], NOW).unwrap();
        assert!(range.starts_with("“News 24” is being recorded."), "{range}");
        let two = risk(&[recording("a", None), recording("b", None)], NOW).unwrap();
        assert!(two.starts_with("2 programs are being recorded."), "{two}");
    }

    #[test]
    fn a_recording_in_the_next_twelve_hours_counts() {
        let one = risk(&[scheduled("a", SOON_SECS)], NOW).unwrap();
        assert!(
            one.starts_with("“Match” is set to record in 12 hours,"),
            "{one}"
        );
        // The list isn't in order of start.
        let two = risk(&[scheduled("a", 7200), scheduled("b", 600)], NOW).unwrap();
        assert!(
            two.starts_with("2 recordings are set for the next 12 hours, the first in 10 minutes."),
            "{two}"
        );
    }

    #[test]
    fn the_time_until_a_recording_is_in_whole_minutes_or_hours() {
        for (secs, text) in [
            (-30, "in a minute"),
            (119, "in a minute"),
            (120, "in 2 minutes"),
            (3599, "in 59 minutes"),
            (3600, "in an hour"),
            (7199, "in an hour"),
            (7200, "in 2 hours"),
        ] {
            assert_eq!(starts_in(secs), text, "{secs}");
        }
    }

    #[test]
    fn everything_at_risk_is_listed() {
        let download = |id| record(id, DownloadStatus::Downloading, "");
        let one = risk(&[download("a")], NOW).unwrap();
        assert_eq!(one, "A download is running. It starts over next time.");
        let all = risk(
            &[
                download("a"),
                download("b"),
                recording("c", None),
                scheduled("d", 60),
            ],
            NOW,
        )
        .unwrap();
        let parts: Vec<&str> = all.split("\n\n").collect();
        assert_eq!(parts.len(), 3, "{all}");
        assert_eq!(
            parts[2],
            "2 downloads are running. They start over next time."
        );
    }

    #[tokio::test]
    async fn an_update_asks_about_the_same_risk() {
        let app = TestApp::new();
        assert_eq!(crate::commands::quit_risk(app.handle()).await, None);
        add_download(&app, &recording("a", Some("The Final")));
        let risk = crate::commands::quit_risk(app.handle()).await.unwrap();
        assert!(risk.contains("The Final"), "{risk}");
    }

    #[test]
    fn a_second_try_to_quit_waits_for_the_open_question() {
        let app = TestApp::new();
        add_download(&app, &recording("a", None));
        // As if the dialog were open, which a test can't show.
        ASKING.store(true, Ordering::SeqCst);
        assert!(!can_quit(&app.handle()));
    }

    #[test]
    fn the_app_can_quit_when_nothing_is_at_risk() {
        let app = TestApp::new();
        assert!(can_quit(&app.handle()));
        add_download(&app, &recording("a", Some("The Final")));
        assert!(risk_now(&app.handle()).unwrap().contains("The Final"));
    }
}
