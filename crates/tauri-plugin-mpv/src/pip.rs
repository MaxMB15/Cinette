// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Picture in picture: the video in a small window over other apps.
//!
//! `MpvState` decides when it starts and ends, and tells the frontend with
//! [`EVENT`]. Each platform shows it its own way, through its `host`:
//!
//! - macOS: a floating panel of the app's own (`pip/macos.rs`), which the
//!   renderer moves its view into. AVKit's picture in picture crops the video
//!   there when it doesn't come from AVPlayer.
//! - iOS: AVKit's, which only takes frames as sample buffers, so mpv draws
//!   them on the CPU for as long as it lasts. iOS stops an app that uses the
//!   GPU in the background. See `ios.rs` and `sw_render.rs`.
//! - Android: the system's, which shrinks the whole activity.
//!
//! Linux has none: Wayland gives an app no way to keep a window on top.

use crate::mpv::MpvState;
use serde::Serialize;
use tauri::{command, AppHandle, Emitter, Runtime, State};

#[cfg(target_os = "macos")]
#[path = "pip/macos.rs"]
pub(crate) mod host;
#[cfg(target_os = "ios")]
pub(crate) use crate::ios::pip as host;
#[cfg(target_os = "android")]
pub(crate) use crate::android::pip as host;
#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
#[path = "pip/unavailable.rs"]
pub(crate) mod host;

/// Tells the frontend that it started or ended, with a [`PipChange`].
const EVENT: &str = "mpv://pip";

/// Whether this device has picture in picture, and whether it's on.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PipState {
    pub available: bool,
    pub active: bool,
}

/// What [`EVENT`] says.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct PipChange {
    pub active: bool,
    /// The viewer went back to the app with it, so the player should show.
    pub show: bool,
}

/// What a viewer does in the small window.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(any(target_os = "macos", target_os = "ios", target_os = "android")), allow(dead_code))]
pub(crate) enum PipAction {
    /// Plays or pauses. The windows of iOS and Android do that themselves.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    TogglePlay,
    /// Goes back to the player.
    Return,
    /// Closes the window, which pauses the stream.
    Close,
}

/// The widest and tallest shapes a window gets, as width over height.
/// Android turns down anything past these.
const SHAPES: (f64, f64) = (1.0 / 2.39, 2.39);
const DEFAULT_SHAPE: f64 = 16.0 / 9.0;

/// The window's shape for a video with `aspect`, or 16:9 while mpv doesn't
/// know the video's yet.
pub(crate) fn shape(aspect: Option<f64>) -> f64 {
    match aspect {
        Some(aspect) if aspect.is_finite() && aspect > 0.0 => aspect.clamp(SHAPES.0, SHAPES.1),
        _ => DEFAULT_SHAPE,
    }
}

/// Called once from plugin setup.
pub(crate) fn install<R: Runtime>(app: &AppHandle<R>, state: &MpvState) {
    let events = app.clone();
    state.on_pip_change(move |change| {
        let _ = events.emit(EVENT, change);
    });
    host::install(app);
}

#[command]
pub async fn pip_get_state(state: State<'_, MpvState>) -> Result<PipState, String> {
    Ok(PipState {
        available: host::available(),
        active: state.pip_active(),
    })
}

/// Moves what plays into the small window.
#[command]
pub async fn pip_start(state: State<'_, MpvState>) -> Result<(), String> {
    tracing::info!("[MPV cmd] pip_start");
    state.start_pip()
}

/// Brings the video back to the player.
#[command]
pub async fn pip_stop(state: State<'_, MpvState>) -> Result<(), String> {
    tracing::info!("[MPV cmd] pip_stop");
    state.pip_action(PipAction::Return)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TestApp;
    use tauri::async_runtime::block_on;

    #[test]
    fn the_commands_have_nothing_to_move_before_a_stream() {
        let app = TestApp::new();
        assert!(!block_on(pip_get_state(app.state())).unwrap().active);
        assert!(block_on(pip_start(app.state())).is_err());
        assert_eq!(block_on(pip_stop(app.state())), Ok(()));
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn the_frontend_hears_it_start_and_end() {
        use crate::test_support::{load_headless, wav, FakeRenderer, MediaDir};
        use serde_json::json;
        let app = TestApp::new();
        let events = app.record(&[EVENT]);
        let media = MediaDir::new();
        let path = media.file("tone.wav", &wav(5));
        let (renderer, _log) = FakeRenderer::working();
        load_headless(&app.state(), &app.handle(), &path, None, Ok(renderer)).unwrap();
        app.state().start_pip_with(|_, _| Ok(())).unwrap();
        assert_eq!(
            block_on(pip_get_state(app.state())),
            Ok(PipState { available: host::available(), active: true })
        );
        block_on(pip_stop(app.state())).unwrap();
        assert!(!app.state().pip_active());
        assert_eq!(
            events.payloads(EVENT),
            [
                json!({ "active": true, "show": false }),
                json!({ "active": false, "show": true }),
            ]
        );
    }

    #[test]
    fn a_window_takes_the_videos_shape() {
        assert_eq!(shape(Some(4.0 / 3.0)), 4.0 / 3.0);
        assert_eq!(shape(Some(0.5)), 0.5);
    }

    #[test]
    fn a_window_is_never_too_wide_or_too_tall() {
        assert_eq!(shape(Some(5.0)), 2.39);
        assert_eq!(shape(Some(0.1)), 1.0 / 2.39);
    }

    #[test]
    fn a_window_is_16_by_9_while_the_shape_is_unknown() {
        for unknown in [None, Some(0.0), Some(-1.0), Some(f64::NAN), Some(f64::INFINITY)] {
            assert_eq!(shape(unknown), 16.0 / 9.0);
        }
    }
}
