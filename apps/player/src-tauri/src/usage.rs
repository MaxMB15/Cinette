// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Counts how many people use Cinette, for those who said yes when it asked.
//! `crates/tally` says when a message is due and what's in it, and `counter/`
//! is the server that adds it up. The privacy policy lists all of it, under
//! "Counting how many people use Cinette".

use chrono::{NaiveDate, Utc};
use tally::Tally;
use tauri::{command, AppHandle, Runtime};
use tauri_plugin_store::StoreExt;

const STORE_FILE: &str = "settings.json";
const TALLY_KEY: &str = "tally";

/// Where messages go. A debug build sends none, so developing doesn't count.
const COUNTER_URL: Option<&str> = if cfg!(debug_assertions) {
    None
} else {
    Some("https://app-counter.max-boksem.workers.dev/count")
};

fn read<R: Runtime>(app: &AppHandle<R>) -> Result<Tally, String> {
    let store = app.store(STORE_FILE).map_err(|e| e.to_string())?;
    let saved = store.get(TALLY_KEY);
    Ok(saved
        .and_then(|value| serde_json::from_value(value).ok())
        .unwrap_or_default())
}

fn change<R: Runtime>(
    app: &AppHandle<R>,
    change: impl FnOnce(&mut Tally),
) -> Result<Tally, String> {
    let mut tally = read(app)?;
    change(&mut tally);
    let store = app.store(STORE_FILE).map_err(|e| e.to_string())?;
    let value = serde_json::to_value(&tally).map_err(|e| e.to_string())?;
    store.set(TALLY_KEY, value);
    store.save().map_err(|e| e.to_string())?;
    Ok(tally)
}

/// Whether the person allowed counting, and the last day it counted them.
#[command]
pub async fn get_tally<R: Runtime>(app: AppHandle<R>) -> Result<Tally, String> {
    read(&app)
}

#[command]
pub async fn set_tally_allowed<R: Runtime>(
    app: AppHandle<R>,
    allowed: bool,
) -> Result<Tally, String> {
    change(&app, |tally| tally.allowed = Some(allowed))
}

// mutants: skip FnValue: A test build sends nothing, so it can't tell. `count`, which sends, is tested.
/// Counts today, when it's allowed and hasn't been yet. The page calls it
/// while it's in use. When it fails, a later call tries again.
#[command]
pub async fn count_today<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let Some(url) = COUNTER_URL else {
        return Ok(());
    };
    let client = mvp_core::http::download_client();
    count(&app, client, url, Utc::now().date_naive()).await
}

/// `client` must send no user agent. The message says all there is to say.
async fn count<R: Runtime>(
    app: &AppHandle<R>,
    client: &reqwest::Client,
    url: &str,
    today: NaiveDate,
) -> Result<(), String> {
    // One call at a time, so two at once don't count the day twice.
    static COUNTING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _one = COUNTING.lock().await;

    let device = serde_json::to_value(crate::remote::device::device_type());
    let device = device.map_err(|e| e.to_string())?;
    let version = app.package_info().version.to_string();
    let tally = read(app)?;
    let Some(due) = tally.due(
        today,
        "cinette",
        device.as_str().unwrap_or("other"),
        &version,
    ) else {
        return Ok(());
    };
    client
        .post(url)
        .timeout(mvp_core::http::API_TIMEOUT)
        .json(&due)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| e.to_string())?;
    change(app, |tally| tally.sent(today)).map(drop)
}

#[cfg(test)]
mod tests;
