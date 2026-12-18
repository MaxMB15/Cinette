// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! The API keys that go along with "Send providers": reading them on this
//! device, and saving them where Settings does on the other.
//!
//! A key is only read for sending once the other device has allowed it, and
//! never reaches a log, an error or the webview. Before that, only the names
//! of the services that have one do.

use crate::commands::{
    save_key, saved_key, GEMINI_KEY, GEMINI_STORE_FILE, OMDB_API_KEY, OMDB_STORE_FILE,
    OPENSUBTITLES_API_KEY,
};
use mvp_core::remote::transfer::flow::{KeyOutcome, KeyResult, KeyService, ServiceKey};
use tauri::{AppHandle, Runtime};

/// The store file a service's key is in, and its name there. `None` for a
/// service this version doesn't know.
fn place(service: KeyService) -> Option<(&'static str, &'static str)> {
    match service {
        KeyService::Omdb => Some((OMDB_STORE_FILE, OMDB_API_KEY)),
        KeyService::OpenSubtitles => Some((OMDB_STORE_FILE, OPENSUBTITLES_API_KEY)),
        KeyService::Gemini => Some((GEMINI_STORE_FILE, GEMINI_KEY)),
        KeyService::Unknown => None,
    }
}

/// The key saved here for `service`. The error stays here, so it can't end
/// up on either screen.
fn saved<R: Runtime>(app: &AppHandle<R>, service: KeyService) -> Result<Option<ServiceKey>, ()> {
    let (file, name) = place(service).ok_or(())?;
    let key = saved_key(app, file, name).map_err(|_| ())?;
    Ok(key.map(|key| ServiceKey { service, key }))
}

/// The services that have a key saved on this device.
pub fn services<R: Runtime>(app: &AppHandle<R>) -> Vec<KeyService> {
    KeyService::ALL
        .into_iter()
        .filter(|&service| matches!(saved(app, service), Ok(Some(_))))
        .collect()
}

/// The keys of these services, to send. One that's gone since it was picked
/// is blank, which the other device answers with "failed".
pub fn read<R: Runtime>(app: &AppHandle<R>, services: &[KeyService]) -> Vec<ServiceKey> {
    let blank = |service| ServiceKey {
        service,
        key: String::new(),
    };
    services
        .iter()
        .map(|&service| {
            saved(app, service)
                .ok()
                .flatten()
                .unwrap_or_else(|| blank(service))
        })
        .collect()
}

/// Saves keys another device sent as this device's own, and says what became
/// of each. One that fails doesn't stop the rest.
pub fn save<R: Runtime>(app: &AppHandle<R>, keys: &[ServiceKey]) -> Vec<KeyResult> {
    keys.iter()
        .map(|key| KeyResult {
            service: key.service,
            outcome: save_one(app, key).unwrap_or_else(|()| {
                tracing::warn!("[remote] couldn't save an API key sent from another device");
                KeyOutcome::Failed
            }),
        })
        .collect()
}

fn save_one<R: Runtime>(app: &AppHandle<R>, key: &ServiceKey) -> Result<KeyOutcome, ()> {
    if !key.fits() {
        return Err(());
    }
    let outcome = match saved(app, key.service)? {
        Some(old) if old == *key => KeyOutcome::Same,
        Some(_) => KeyOutcome::Replaced,
        None => KeyOutcome::Added,
    };
    let (file, name) = place(key.service).ok_or(())?;
    save_key(app, file, name, &key.key).map_err(|_| ())?;
    tracing::info!("[remote] saved an API key sent from another device");
    Ok(outcome)
}

#[cfg(test)]
#[path = "keys_tests.rs"]
mod tests;
