// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

use crate::leveling::Leveling;
use crate::log_url::origin_for_log;
use crate::mpv::{MediaInfo, MpvState, PlayerState};
use tauri::{command, AppHandle, Runtime, State};

#[command]
pub async fn mpv_load<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, MpvState>,
    url: String,
    start_pos: Option<f64>,
    hwdec: Option<bool>,
    keep_subtitles: Option<bool>,
    back_buffer_mib: Option<u32>,
) -> Result<(), String> {
    let hwdec = hwdec.unwrap_or(true);
    let keep_subtitles = keep_subtitles.unwrap_or(false);
    tracing::info!(
        "[MPV cmd] load origin={} start_pos={:?} hwdec={} keep_subtitles={} back_buffer_mib={:?}",
        origin_for_log(&url),
        start_pos,
        hwdec,
        keep_subtitles,
        back_buffer_mib
    );
    state.load(&url, start_pos, hwdec, keep_subtitles, back_buffer_mib, &app)?;
    tracing::debug!("[MPV cmd] load complete, state={:?}", state.get_state());
    Ok(())
}

#[command]
pub async fn mpv_play<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
) -> Result<(), String> {
    tracing::info!("[MPV cmd] play");
    state.play()?;
    Ok(())
}

#[command]
pub async fn mpv_pause<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
) -> Result<(), String> {
    tracing::info!("[MPV cmd] pause");
    state.pause()?;
    Ok(())
}

#[command]
pub async fn mpv_stop<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
) -> Result<(), String> {
    tracing::info!("[MPV cmd] stop");
    state.stop();
    Ok(())
}

#[command]
pub async fn mpv_seek<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
    position: f64,
) -> Result<(), String> {
    tracing::debug!("[MPV cmd] seek position={}", position);
    state.seek(position)?;
    Ok(())
}

#[command]
pub async fn mpv_set_volume<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
    volume: f64,
) -> Result<(), String> {
    tracing::debug!("[MPV cmd] set_volume volume={}", volume);
    state.set_volume(volume)?;
    Ok(())
}

#[command]
pub async fn mpv_set_bounds<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<(), String> {
    state.set_bounds(x, y, w, h);
    Ok(())
}

#[command]
pub async fn mpv_set_visible<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
    visible: bool,
) -> Result<(), String> {
    state.set_visible(visible);
    Ok(())
}

#[command]
pub async fn mpv_set_skip_intervals<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
    back: f64,
    forward: f64,
) -> Result<(), String> {
    state.set_skip_intervals(back, forward);
    Ok(())
}

#[command]
pub async fn mpv_set_media_info<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
    title: Option<String>,
    live: bool,
    artwork: Option<String>,
) -> Result<(), String> {
    state.set_media_info(title, live, artwork);
    Ok(())
}

/// Adds a subtitle track in place of the one in use. `overlay` is whether the
/// frontend draws the subtitles itself, which it does when it can read the
/// file. `url` is the stream they're for, and the add fails once another
/// stream plays.
#[command]
pub async fn mpv_sub_add<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
    path: String,
    overlay: bool,
    url: String,
) -> Result<(), String> {
    tracing::info!("[MPV cmd] sub_add overlay={}", overlay);
    state.sub_add(&path, overlay, &url)?;
    Ok(())
}

/// Removes a subtitle track. With a `url`, it fails once another stream
/// plays.
#[command]
pub async fn mpv_sub_remove<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
    id: i64,
    url: Option<String>,
) -> Result<(), String> {
    tracing::info!("[MPV cmd] sub_remove id={}", id);
    state.sub_remove(id, url.as_deref())?;
    Ok(())
}

/// Shows subtitle track `id` of the stream `url`, or none, in place of the
/// subtitle file the frontend added. It fails once another stream plays.
#[command]
pub async fn mpv_select_subtitle<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
    id: Option<i64>,
    url: String,
) -> Result<(), String> {
    tracing::info!("[MPV cmd] select_subtitle id={:?}", id);
    state.select_subtitle(id, &url)
}

/// Plays audio track `id` of the stream `url`. It fails once another
/// stream plays.
#[command]
pub async fn mpv_select_audio<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
    id: i64,
    url: String,
) -> Result<(), String> {
    tracing::info!("[MPV cmd] select_audio id={}", id);
    state.select_audio(id, &url)
}

#[command]
pub async fn mpv_set_sub_delay(
    delay: f64,
    state: tauri::State<'_, MpvState>,
) -> Result<(), String> {
    tracing::info!("[MPV] set_sub_delay: {}", delay);
    state.set_sub_delay(delay)
}

/// Moves the subtitles mpv draws, from 100 at its own place near the bottom
/// to 0 at the top, until the next load.
#[command]
pub async fn mpv_set_sub_pos(state: State<'_, MpvState>, pos: f64) -> Result<(), String> {
    tracing::debug!("[MPV cmd] set_sub_pos pos={}", pos);
    state.set_sub_pos(pos)
}

/// Evens out the volume, until the next load.
#[command]
pub async fn mpv_set_leveling(
    state: State<'_, MpvState>,
    leveling: Leveling,
) -> Result<(), String> {
    tracing::info!("[MPV cmd] set_leveling {:?}", leveling);
    state.set_leveling(leveling)
}

#[command]
pub async fn mpv_get_state<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
) -> Result<PlayerState, String> {
    let s = state.get_state();
    tracing::trace!("[MPV cmd] get_state -> {s:?}");
    Ok(s)
}

/// What the item playing is made of. Logs nothing about it, since its
/// codecs are no one else's business.
#[command]
pub async fn mpv_get_media_info<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, MpvState>,
) -> Result<MediaInfo, String> {
    Ok(state.media_info())
}

/// Plays `speed` times as fast, until the next load.
#[command]
pub async fn mpv_set_speed(state: State<'_, MpvState>, speed: f64) -> Result<(), String> {
    tracing::info!("[MPV cmd] set_speed speed={}", speed);
    state.set_speed(speed)
}

#[cfg(test)]
mod tests;
