// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! The library calls of `mvp_core::remote::library` on both sides.
//!
//! As a target, [`answer`] runs a controller's call through the same
//! command this device's own screens use, and takes out what may not leave
//! it: stream URLs, logins, provider servers, and logos on a provider's
//! site. As a controller, [`checked`] goes over an answer before the
//! webview sees it, since the other device is trusted with nothing.

use super::catalog::read;
use super::logos::fetchable;
use crate::commands::{self, AppState, EpgSearchResultDto, WatchHistoryEntryDto};
use mvp_core::cache::store::CacheStore;
use mvp_core::iptv::omdb::OmdbData;
use mvp_core::iptv::whatson::WhatsonData;
use mvp_core::models::channel::Channel;
use mvp_core::models::playlist::Provider;
use mvp_core::remote::catalog::ProviderSites;
use mvp_core::remote::library::{
    pack, pack_channels, LibraryCall, Packed, SharedLibrary, SERIES_URL,
};
use mvp_core::remote::message::ErrorCode;
use serde::de::DeserializeOwned;
use serde::Serialize;
use std::future::Future;
use std::sync::{Mutex, PoisonError};
use tauri::{AppHandle, Manager, Runtime};

/// What a controller puts in place of the URL of something on the other
/// device, followed by its id, so a play can name it.
pub const REMOTE_URL: &str = "cinette-remote:";

/// This device's library as controllers get it, kept from one call to the
/// next. Reading a big one takes a while, most of all on a TV stick.
#[derive(Default)]
pub struct Kept(Mutex<Option<SharedLibrary>>);

impl Kept {
    #[cfg(test)]
    pub(crate) fn is_kept(&self) -> bool {
        self.0.lock().unwrap().is_some()
    }

    /// Runs `with` on the library as it is in `cache` now. It's read again
    /// only if a provider or a channel changed since the last time.
    pub fn now<T>(
        &self,
        cache: &Mutex<CacheStore>,
        with: impl FnOnce(&SharedLibrary) -> T,
    ) -> Result<T, ErrorCode> {
        // Held while it's read, so a second call waits for that copy rather
        // than reading its own.
        let mut kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let (version, favorites) = read(cache, |c| Ok((c.library_version(), c.favorites()?)))?;
        // An outdated copy goes before the next one is made.
        let current = kept
            .take()
            .and_then(|mut library| library.update(version, favorites).then_some(library));
        let library = match current {
            Some(library) => library,
            None => read(cache, |c| c.library_rows())?.pack(),
        };
        Ok(with(kept.insert(library)))
    }
}

/// The packed answer to `call`, from this device's library. `episodes` loads
/// a series' episodes, the way the catalog does, so they can be played.
/// This blocks, so it runs on a blocking thread.
pub fn answer<R: Runtime>(
    app: &AppHandle<R>,
    call: LibraryCall,
    episodes: impl FnOnce(&str) -> Result<Vec<Channel>, ErrorCode>,
) -> Result<Packed, ErrorCode> {
    let state = || app.state::<AppState>();
    match call {
        LibraryCall::Channels => state().shared.now(&state().cache, SharedLibrary::packed),
        LibraryCall::Providers => {
            let providers = run(commands::get_providers(state()))?;
            json(&providers.into_iter().map(shared_provider).collect::<Vec<_>>())
        }
        LibraryCall::GroupHierarchy {
            provider_id,
            content_type,
        } => json(&run(commands::get_group_hierarchy(
            state(),
            provider_id,
            content_type,
        ))?),
        LibraryCall::PinnedGroups {
            provider_id,
            content_type,
        } => json(&run(commands::get_pinned_groups(
            state(),
            provider_id,
            content_type,
        ))?),
        LibraryCall::GroupOrder { content_type } => {
            json(&run(commands::get_group_order(state(), content_type))?)
        }
        LibraryCall::Guide { from, to, ids } => json(&run(commands::get_epg_for_live_channels(
            state(),
            from,
            to,
            ids,
        ))?),
        LibraryCall::Schedule { epg_id, from, to } => {
            json(&run(commands::get_epg_programmes(state(), epg_id, from, to))?)
        }
        LibraryCall::GuideSearch { query, from } => {
            let mut results = run(commands::search_epg_programmes(state(), query, from))?;
            keep_shareable(app, results.iter_mut().map(|r| &mut r.channel_logo_url))?;
            json(&results)
        }
        LibraryCall::History {
            limit,
            content_type,
        } => {
            let mut entries = run(commands::get_watch_history(
                state(),
                i64::from(limit),
                content_type,
            ))?;
            keep_shareable(app, entries.iter_mut().map(|e| &mut e.channel_logo))?;
            json(&entries)
        }
        LibraryCall::PlaybackPosition { key } => {
            json(&run(commands::get_playback_position(state(), key))?)
        }
        LibraryCall::PlaybackPositions => json(&run(commands::get_playback_positions(state()))?),
        LibraryCall::SeriesEpisodes { series_id } => shared_channels(app, episodes(&series_id)?),
        LibraryCall::HistoryChannels {
            content_type,
            channel_id,
            title,
        } => shared_channels(
            app,
            run(commands::get_history_channels(state(), content_type, channel_id, title))?,
        ),
        LibraryCall::Omdb { id, title, kind } => json(&run(commands::fetch_omdb_data(
            app.clone(),
            state(),
            id,
            title,
            kind,
        ))?),
        LibraryCall::Whatson { imdb_id, kind } => json(&run(commands::fetch_whatson_data(
            app.clone(),
            state(),
            imdb_id,
            kind,
        ))?),
        LibraryCall::ToggleFavorite { id } => {
            json(&run(commands::toggle_favorite(app.clone(), state(), id))?)
        }
        LibraryCall::PinGroup {
            provider_id,
            content_type,
            group,
            order,
        } => json(&run(commands::pin_group(
            app.clone(),
            state(),
            provider_id,
            content_type,
            group,
            order,
        ))?),
        LibraryCall::UnpinGroup {
            provider_id,
            content_type,
            group,
        } => json(&run(commands::unpin_group(
            app.clone(),
            state(),
            provider_id,
            content_type,
            group,
        ))?),
        LibraryCall::DeleteHistory { channel_id } => {
            json(&run(commands::delete_history_entry(app.clone(), state(), channel_id))?)
        }
        LibraryCall::DeleteHistorySeries { series_title } => {
            json(&run(commands::delete_history_series(app.clone(), state(), series_title))?)
        }
        LibraryCall::ClearHistory {
            content_type: Some(content_type),
        } => json(&run(commands::clear_watch_history_of_type(
            app.clone(),
            state(),
            content_type,
        ))?),
        LibraryCall::ClearHistory { content_type: None } => {
            json(&run(commands::clear_watch_history(app.clone(), state()))?)
        }
    }
}

/// A few channels as a controller gets them.
fn shared_channels<R: Runtime>(
    app: &AppHandle<R>,
    channels: Vec<Channel>,
) -> Result<Packed, ErrorCode> {
    let providers = read(&app.state::<AppState>().cache, |c| c.get_providers())?;
    Ok(pack_channels(&channels, &ProviderSites::of(&providers, &channels)))
}

/// Runs a command to its end on this blocking thread.
fn run<T>(command: impl Future<Output = Result<T, String>>) -> Result<T, ErrorCode> {
    tokio::runtime::Handle::current()
        .block_on(command)
        .map_err(|e| {
            tracing::warn!("[remote] a library call failed: {e}");
            ErrorCode::Failed
        })
}

fn json(value: &impl Serialize) -> Result<Packed, ErrorCode> {
    let json = serde_json::to_vec(value).map_err(|_| ErrorCode::Failed)?;
    Ok(pack(&json).into())
}

/// Drops each of `logos` that may not go to another device.
fn keep_shareable<'a, R: Runtime>(
    app: &AppHandle<R>,
    logos: impl Iterator<Item = &'a mut Option<String>>,
) -> Result<(), ErrorCode> {
    let state = app.state::<AppState>();
    state.shared.now(&state.cache, |library| {
        for logo in logos {
            logo.take_if(|logo| !library.sites().shareable(logo));
        }
    })
}

/// A provider as a controller gets it: its name and counts, with no server,
/// login or guide address.
fn shared_provider(provider: Provider) -> Provider {
    Provider {
        url: String::new(),
        username: None,
        password: None,
        epg_url: None,
        ..provider
    }
}

/// The answer to `call`, which the other device sent, made safe for this
/// device's webview. Every channel gets a URL that names it on that device,
/// each of its other sources one that adds the source's place, as in
/// `cinette-remote:<id>#2`, and an image is kept only if [`fetchable`].
pub fn checked(call: &LibraryCall, json: Vec<u8>) -> Result<Vec<u8>, ErrorCode> {
    match call {
        LibraryCall::Channels
        | LibraryCall::SeriesEpisodes { .. }
        | LibraryCall::HistoryChannels { .. } => {
            recheck::<Vec<Channel>, _>(&json, |channel| {
                if channel.url == SERIES_URL {
                    channel.sources.clear();
                } else {
                    let url = format!("{REMOTE_URL}{}", channel.id);
                    channel.sources = (1..=channel.sources.len())
                        .map(|source| format!("{url}#{source}"))
                        .collect();
                    channel.url = url;
                }
                keep_fetchable(&mut channel.logo_url);
            })
        }
        LibraryCall::History { .. } => {
            recheck::<Vec<WatchHistoryEntryDto>, _>(&json, |e| keep_fetchable(&mut e.channel_logo))
        }
        LibraryCall::GuideSearch { .. } => recheck::<Vec<EpgSearchResultDto>, _>(&json, |r| {
            keep_fetchable(&mut r.channel_logo_url)
        }),
        LibraryCall::Omdb { .. } => {
            recheck::<Option<OmdbData>, _>(&json, |d| keep_fetchable(&mut d.poster_url))
        }
        LibraryCall::Whatson { .. } => {
            recheck::<Option<WhatsonData>, _>(&json, |d| keep_fetchable(&mut d.image))
        }
        // Nothing else holds anything the webview would load.
        _ => Ok(json),
    }
}

/// `json` read as a `C`, with `check` run on each of its items.
fn recheck<C, T>(json: &[u8], check: impl FnMut(&mut T)) -> Result<Vec<u8>, ErrorCode>
where
    C: DeserializeOwned + Serialize,
    for<'a> &'a mut C: IntoIterator<Item = &'a mut T>,
{
    let mut answer: C = serde_json::from_slice(json).map_err(|_| ErrorCode::Invalid)?;
    (&mut answer).into_iter().for_each(check);
    serde_json::to_vec(&answer).map_err(|_| ErrorCode::Failed)
}

fn keep_fetchable(image: &mut Option<String>) {
    image.take_if(|image| !fetchable(image));
}

#[cfg(test)]
#[path = "library_tests.rs"]
mod tests;
