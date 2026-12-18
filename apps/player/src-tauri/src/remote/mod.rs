// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Remote control between Cinette devices on the same network: the
//! platform layer around `mvp_core::remote`, on macOS, Linux, iOS and Android.
//!
//! [`target`] runs this device as a target: it listens on TCP, advertises
//! `_cinette._tcp`, and drives the core's `Target`. Commands for the player
//! go to the webview as `remote://command` events, so a remote play goes
//! through the same code as a local one and is recorded in this device's
//! history. The `remote_*` commands in [`commands`] are how the webview
//! answers and changes settings.
//!
//! Android runs the same code as Linux, and iOS the same as macOS, with the
//! device key in the Keychain. On Windows the commands say remote control
//! isn't available.

#[cfg(remote)]
pub mod catalog;
#[cfg(remote)]
pub mod clock;
pub mod commands;
#[cfg(remote)]
mod conn;
#[cfg(remote)]
pub mod device;
#[cfg(any(target_os = "android", test))]
pub mod held;
#[cfg(remote)]
pub mod devices;
#[cfg(remote)]
pub mod history;
#[cfg(remote)]
pub mod identity;
#[cfg(any(target_os = "ios", test))]
mod keychain;
#[cfg(remote)]
pub mod keys;
#[cfg(remote)]
pub mod library;
#[cfg(remote)]
mod local;
#[cfg(remote)]
pub mod logos;
#[cfg(remote)]
pub mod providers;
#[cfg(remote)]
pub mod link;
#[cfg(remote)]
mod running;
#[cfg(remote)]
mod service;
#[cfg(remote)]
pub mod target;
#[cfg(all(test, remote))]
mod test_client;

#[cfg(mobile)]
pub use service::{set_foreground, Lifecycle};
#[cfg(remote)]
pub use service::{open, start_at_launch, stop_for_exit, RemoteService};

/// Tells the devices controlling this one that its library changed, so the
/// screens they show for it show the change. Does nothing while remote
/// control isn't running.
pub fn library_changed<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    change: mvp_core::remote::library::LibraryChange,
) {
    #[cfg(remote)]
    if let Some(service) = tauri::Manager::try_state::<RemoteService>(app) {
        service.handle.library_changed(change);
    }
    #[cfg(not(remote))]
    let _ = (app, change);
}

/// Tells the controlling devices that a provider was added, refreshed or
/// removed, which also changes the channels and the watch history.
pub fn providers_changed<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use mvp_core::remote::library::LibraryChange;
    for change in [
        LibraryChange::Providers,
        LibraryChange::Channels,
        LibraryChange::History,
    ] {
        library_changed(app, change);
    }
}

/// Where remote-control settings are kept, beside the app's other settings.
#[cfg(remote)]
pub const SETTINGS_STORE_FILE: &str = "settings.json";
/// Their key in the store.
#[cfg(remote)]
pub const SETTINGS_KEY: &str = "remote";
/// The key of the devices the user denied, kept apart from the settings so
/// saving those never touches the list.
#[cfg(remote)]
pub const BLOCKED_KEY: &str = "remoteBlocked";
