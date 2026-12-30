// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

use crate::downloads::checks::{self, DownloadTrack};
use crate::downloads::manager::{self, DownloadManager, Series};
use crate::downloads::recordings;
use crate::downloads::retention;
use mvp_core::cache::store::{
    CacheStore, GroupChoice, GroupHierarchyEntry, PinnedGroup, PlaybackPosition, ProviderGroup,
    WatchHistoryEntry,
};
use mvp_core::downloads::model::{DownloadKind, DownloadRecord};
use mvp_core::downloads::recording::GuideProgram;
use mvp_core::downloads::tracks::AudioChoice;
use mvp_core::iptv::m3u::{fetch_and_parse_m3u_with_epg, parse_m3u_file};
use mvp_core::iptv::mdblist::MdbListData;
use mvp_core::iptv::omdb::{fetch_omdb, OmdbData, OmdbError};
use mvp_core::iptv::opensubtitles::SEARCH_CACHE_TTL_SECS;
use mvp_core::iptv::skip_segments::{
    fetch_source, resolve, SegmentSource, SkipQuery, SkipSegment, SourceTimes,
};
use mvp_core::iptv::whatson::WhatsonData;
use mvp_core::iptv::xtream::{fetch_xtream_channels, fetch_xtream_groups, fetch_xtream_series_episodes, get_xtream_epg_url};
use mvp_core::models::channel::Channel;
use mvp_core::models::playlist::{ContentCounts, Provider, ProviderType};
use mvp_core::remote::library::LibraryChange;
use std::sync::Mutex;
use serde::Serialize;
use tauri::{command, AppHandle, Manager, Runtime, State};
use tauri_plugin_store::StoreExt;

pub struct AppState {
    pub cache: Mutex<CacheStore>,
    /// The library as controllers get it, once one asked for it.
    #[cfg(remote)]
    pub shared: crate::remote::library::Kept,
}

fn prefix_channel_ids(provider_id: &str, channels: &mut [Channel]) {
    for ch in channels.iter_mut() {
        ch.id = format!("{provider_id}-{}", ch.id);
    }
}

#[command]
pub async fn load_m3u_playlist<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    name: String,
    url: String,
) -> Result<Vec<Channel>, String> {
    let channels = add_m3u_url(&state.cache, name, url).await?;
    crate::remote::providers_changed(&app);
    Ok(channels)
}

/// Loads an M3U playlist from `url` and saves it as a new provider with its
/// channels. Nothing is saved when the list doesn't load.
pub(crate) async fn add_m3u_url(
    cache: &Mutex<CacheStore>,
    name: String,
    url: String,
) -> Result<Vec<Channel>, String> {
    tracing::info!(
        "[IPTV] loading M3U playlist name={:?} from {}",
        name,
        mvp_core::http::origin_for_log(&url)
    );
    let playlist = fetch_and_parse_m3u_with_epg(&url)
        .await
        .map_err(|e| {
            tracing::error!("[IPTV] M3U fetch/parse failed: {e}");
            format!("Failed to load playlist: {e}")
        })?;
    let mut channels = playlist.channels;
    let epg_url = playlist.epg_url;
    tracing::info!("[IPTV] parsed {} channels from M3U URL", channels.len());

    let provider_id = format!("m3u-{}", uuid_simple());
    prefix_channel_ids(&provider_id, &mut channels);

    let provider = Provider {
        id: provider_id.clone(),
        name,
        provider_type: ProviderType::M3u,
        url,
        username: None,
        password: None,
        last_updated: Some(now_rfc3339()),
        channel_count: channels.len(),
        epg_url,
    };

    let cache = cache.lock().map_err(|e| e.to_string())?;
    cache.upsert_provider(&provider).map_err(|e| {
        tracing::error!("[IPTV] failed to save provider: {e}");
        e.to_string()
    })?;
    if let Err(e) = cache.save_channels(&provider_id, &channels) {
        tracing::error!("[IPTV] failed to save channels: {e}");
        // A provider without its channels would look added.
        let _ = cache.remove_provider(&provider_id);
        return Err(e.to_string());
    }
    tracing::info!("[IPTV] saved provider={} with {} channels", provider_id, channels.len());

    Ok(channels)
}

/// Load an M3U file from a local filesystem path (streaming, low memory).
#[command]
pub async fn load_m3u_file<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    name: String,
    path: String,
) -> Result<Vec<Channel>, String> {
    tracing::info!("[IPTV] loading M3U from file path={:?} name={:?}", path, name);

    let file_path = std::path::PathBuf::from(&path);
    let mut channels = tokio::task::spawn_blocking(move || parse_m3u_file(&file_path))
        .await
        .map_err(|e| format!("task error: {e}"))?
        .map_err(|e| {
            tracing::error!("[IPTV] M3U file parse failed: {e}");
            format!("Failed to parse playlist: {e}")
        })?;
    tracing::info!("[IPTV] parsed {} channels from file", channels.len());

    let provider_id = format!("m3u-{}", uuid_simple());
    prefix_channel_ids(&provider_id, &mut channels);

    let provider = Provider {
        id: provider_id.clone(),
        name,
        provider_type: ProviderType::M3u,
        url: format!("file://{path}"),
        username: None,
        password: None,
        last_updated: Some(now_rfc3339()),
        channel_count: channels.len(),
        epg_url: None,
    };

    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.upsert_provider(&provider).map_err(|e| {
        tracing::error!("[IPTV] failed to save provider: {e}");
        e.to_string()
    })?;
    cache.save_channels(&provider_id, &channels).map_err(|e| {
        tracing::error!("[IPTV] failed to save channels: {e}");
        e.to_string()
    })?;
    tracing::info!("[IPTV] saved file provider={} with {} channels", provider_id, channels.len());
    drop(cache);
    crate::remote::providers_changed(&app);

    Ok(channels)
}

#[command]
pub async fn load_xtream_provider<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    name: String,
    url: String,
    username: String,
    password: String,
) -> Result<Vec<Channel>, String> {
    let channels = add_xtream(&state.cache, name, url, username, password).await?;
    crate::remote::providers_changed(&app);
    Ok(channels)
}

/// Loads an Xtream account's lists and saves it as a new provider with its
/// channels. Nothing is saved when they don't load.
pub(crate) async fn add_xtream(
    cache: &Mutex<CacheStore>,
    name: String,
    url: String,
    username: String,
    password: String,
) -> Result<Vec<Channel>, String> {
    tracing::info!(
        "[IPTV] loading Xtream provider name={:?} from {}",
        name,
        mvp_core::http::origin_for_log(&url)
    );
    let fetched = fetch_xtream_channels(&url, &username, &password)
        .await
        .map_err(|e| {
            tracing::error!("[IPTV] Xtream connect failed: {e}");
            format!("Failed to connect: {e}")
        })?;
    let mut channels = fetched.channels;
    tracing::info!("[IPTV] fetched {} channels from Xtream", channels.len());

    let provider_id = format!("xt-{}", uuid_simple());
    prefix_channel_ids(&provider_id, &mut channels);

    let epg_url = Some(get_xtream_epg_url(&url, &username, &password));
    let provider = Provider {
        id: provider_id.clone(),
        name,
        provider_type: ProviderType::Xtream,
        url,
        username: Some(username),
        password: Some(password),
        last_updated: Some(now_rfc3339()),
        channel_count: channels.len(),
        epg_url,
    };

    let cache = cache.lock().map_err(|e| e.to_string())?;
    cache.upsert_provider(&provider).map_err(|e| e.to_string())?;
    if let Err(e) = cache.save_channels_keeping(&provider_id, &channels, &[], &fetched.groups) {
        // A provider without its channels would look added.
        let _ = cache.remove_provider(&provider_id);
        return Err(e.to_string());
    }
    tracing::info!("[IPTV] saved Xtream provider={} with {} channels", provider_id, channels.len());

    Ok(channels)
}

#[command]
pub async fn get_providers(state: State<'_, AppState>) -> Result<Vec<Provider>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    let providers = cache.get_providers().map_err(|e| e.to_string())?;
    tracing::debug!("[IPTV] get_providers -> {} providers", providers.len());
    Ok(providers)
}

/// How many live channels, movies and shows a provider has.
#[command]
pub async fn get_content_counts(
    state: State<'_, AppState>,
    provider_id: String,
) -> Result<ContentCounts, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.content_counts(&provider_id).map_err(|e| e.to_string())
}

#[command]
pub async fn remove_provider<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    tracing::info!("[IPTV] removing provider id={}", id);
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.remove_provider(&id).map_err(|e| e.to_string())?;
    drop(cache);
    crate::remote::providers_changed(&app);
    Ok(())
}

/// How many channels [`get_all_channels`] sends at once. A TV stick takes
/// about 50 ms to read these, so its remote keeps working meanwhile.
const CHANNELS_PER_PART: usize = 5_000;

/// Sends every channel, by name, to `parts`, and says how many there are. A
/// big library in one answer is over 50 MB, and the page stands still while
/// it reads that.
#[command]
pub async fn get_all_channels(
    state: State<'_, AppState>,
    parts: tauri::ipc::Channel<Vec<Channel>>,
) -> Result<usize, String> {
    // This holds the database only while it reads.
    let channels = state
        .cache
        .lock()
        .map_err(|e| e.to_string())?
        .get_all_channels()
        .map_err(|e| e.to_string())?;
    tracing::debug!("[IPTV] get_all_channels -> {} channels", channels.len());
    let count = channels.len();
    let mut rest = channels.into_iter().peekable();
    while rest.peek().is_some() {
        let part = rest.by_ref().take(CHANNELS_PER_PART).collect();
        parts.send(part).map_err(|e| e.to_string())?;
    }
    Ok(count)
}

/// The live channels, which a TV shows while the rest loads.
#[command]
pub async fn get_live_channels(state: State<'_, AppState>) -> Result<Vec<Channel>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.get_live_channels().map_err(|e| e.to_string())
}

#[command]
pub async fn toggle_favorite<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    channel_id: String,
) -> Result<bool, String> {
    tracing::info!("[IPTV] toggle_favorite channel_id={}", channel_id);
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    let favorite = cache
        .toggle_favorite(&channel_id)
        .map_err(|e| e.to_string())?;
    crate::remote::library_changed(
        &app,
        LibraryChange::Favorite {
            id: channel_id,
            favorite,
        },
    );
    Ok(favorite)
}

#[command]
pub async fn refresh_provider<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    tracing::info!("[IPTV] refreshing provider id={}", id);

    let provider = {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        cache.get_provider(&id).map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Provider not found: {id}"))?
    };

    // `kept` names the content types whose list didn't load, so the channels
    // saved for them stay until a later refresh loads the list again.
    let (mut channels, refreshed_epg_url, kept, groups) = match provider.provider_type {
        ProviderType::M3u => {
            if provider.url.starts_with("file://") {
                let path = provider.url.trim_start_matches("file://").to_string();
                let pb = std::path::PathBuf::from(path);
                let ch = tokio::task::spawn_blocking(move || parse_m3u_file(&pb))
                    .await
                    .map_err(|e| format!("task error: {e}"))?
                    .map_err(|e| format!("Failed to parse file: {e}"))?;
                (ch, None, Vec::new(), Vec::new())
            } else {
                let playlist = fetch_and_parse_m3u_with_epg(&provider.url)
                    .await
                    .map_err(|e| format!("Failed to fetch: {e}"))?;
                (playlist.channels, playlist.epg_url, Vec::new(), Vec::new())
            }
        }
        ProviderType::Xtream => {
            let username = provider.username.clone().unwrap_or_default();
            let password = provider.password.clone().unwrap_or_default();
            let fetched = fetch_xtream_channels(&provider.url, &username, &password)
                .await
                .map_err(|e| format!("Failed to connect: {e}"))?;
            let epg = Some(get_xtream_epg_url(&provider.url, &username, &password));
            (fetched.channels, epg, fetched.failed_content_types, fetched.groups)
        }
    };

    // A panel or a playlist address can answer without any channels for a while,
    // such as during maintenance. Saving that would delete the library.
    if channels.is_empty() {
        return Err("Your provider sent no channels, so the ones you have stay as they are".into());
    }
    prefix_channel_ids(&id, &mut channels);

    if !kept.is_empty() {
        tracing::warn!(
            "[IPTV] provider={} keeps its saved {} channels because those lists didn't load",
            id,
            kept.join(", ")
        );
    }

    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    // The user can change the provider while its lists load, which can take
    // minutes, so only what the refresh found out is saved.
    let mut updated = cache.get_provider(&id).map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Provider not found: {id}"))?;
    let source = |p: &Provider| (p.url.clone(), p.username.clone(), p.password.clone());
    if source(&updated) != source(&provider) {
        tracing::info!("[IPTV] provider={id} changed during its refresh, which is dropped");
        return Ok(());
    }
    let channel_count = cache
        .save_channels_keeping(&id, &channels, &kept, &groups)
        .map_err(|e| e.to_string())?;
    updated.last_updated = Some(now_rfc3339());
    updated.channel_count = channel_count;
    if refreshed_epg_url.is_some() {
        updated.epg_url = refreshed_epg_url;
    }
    cache.upsert_provider(&updated).map_err(|e| e.to_string())?;
    tracing::info!(
        "[IPTV] refreshed provider={} with {} channels",
        id,
        channel_count
    );
    drop(cache);
    crate::remote::providers_changed(&app);

    Ok(())
}

/// Fetches the order of the groups of each Xtream provider that has none yet,
/// without its channels. Says whether it got any. One that doesn't answer is
/// asked again the next time the app starts.
#[command]
pub async fn learn_group_order(state: State<'_, AppState>) -> Result<bool, String> {
    let panels = {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        cache.panels_without_group_order().map_err(|e| e.to_string())?
    };
    let mut learned = false;
    for panel in panels {
        let username = panel.username.as_deref().unwrap_or_default();
        let password = panel.password.as_deref().unwrap_or_default();
        let groups = match fetch_xtream_groups(&panel.url, username, password).await {
            Ok(groups) if !groups.is_empty() => groups,
            Ok(_) => continue,
            Err(e) => {
                tracing::warn!("[IPTV] provider={} didn't give its groups: {e}", panel.id);
                continue;
            }
        };
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        // A refresh meanwhile saved a fuller order.
        let missing = cache.panels_without_group_order().map_err(|e| e.to_string())?;
        if missing.iter().any(|p| p.id == panel.id) {
            cache.set_group_order(&panel.id, &groups).map_err(|e| e.to_string())?;
            learned = true;
        }
    }
    Ok(learned)
}

#[command]
pub async fn update_provider<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    id: String,
    name: String,
    url: String,
    username: Option<String>,
    password: Option<String>,
) -> Result<(), String> {
    tracing::info!("[IPTV] updating provider id={} name={:?}", id, name);
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .update_provider_credentials(&id, &name, &url, username.as_deref(), password.as_deref())
        .map_err(|e| e.to_string())?;
    drop(cache);
    // Only the provider's own fields change, not its channels.
    crate::remote::library_changed(&app, LibraryChange::Providers);
    Ok(())
}

/// Lazy-fetch episodes for an Xtream series when the user opens its drawer.
/// The channel URL encodes the series_id as "xtream://series/{series_id}".
#[command]
pub async fn get_xtream_series_episodes(
    state: State<'_, AppState>,
    channel_id: String,
) -> Result<Vec<Channel>, String> {
    fetch_series_episodes(&state.cache, &channel_id).await
}

/// The episodes of the Xtream series `channel_id`, from its provider. The
/// cache is only locked while the series and its provider are read.
pub(crate) async fn fetch_series_episodes(
    cache: &Mutex<CacheStore>,
    channel_id: &str,
) -> Result<Vec<Channel>, String> {
    let (channel, provider) = {
        let cache = cache.lock().map_err(|e| e.to_string())?;
        let ch = cache
            .get_channel_by_id(channel_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Channel not found: {channel_id}"))?;
        let p = cache
            .get_provider_for_channel(channel_id)
            .map_err(|e| e.to_string())?
            .ok_or("Provider not found for channel")?;
        (ch, p)
    };

    if !matches!(provider.provider_type, ProviderType::Xtream) {
        return Err("Not an Xtream provider".to_string());
    }

    let series_id: u64 = channel
        .url
        .strip_prefix("xtream://series/")
        .ok_or("Invalid Xtream series URL")?
        .parse()
        .map_err(|e| format!("Invalid series ID: {e}"))?;

    let username = provider.username.as_deref().unwrap_or("");
    let password = provider.password.as_deref().unwrap_or("");

    let mut episodes = fetch_xtream_series_episodes(
        &provider.url,
        username,
        password,
        series_id,
        &channel.name,
        channel.logo_url.as_deref(),
        &channel.group_title,
    )
    .await
    .map_err(|e| e.to_string())?;

    // Prefix episode IDs with the provider ID to match the app-wide convention.
    let provider_id = &provider.id;
    for ep in &mut episodes {
        ep.id = format!("{provider_id}-{}", ep.id);
    }

    tracing::info!(
        "[Xtream] fetched {} episodes for series_id={} (channel={})",
        episodes.len(),
        series_id,
        channel_id
    );

    Ok(episodes)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpgProgramDto {
    pub channel_id: String,
    pub title: String,
    pub description: Option<String>,
    pub start_time: i64,
    pub end_time: i64,
    pub category: Option<String>,
}

/// What a guide refresh saved.
#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpgRefresh {
    /// How many programs it saved.
    pub saved: usize,
    /// When the saved guide runs out, in seconds since the epoch, as
    /// `CacheStore::epg_runs_out` works it out. None when it has no programs.
    pub runs_out: Option<i64>,
}

/// Fetch and store EPG programs for a provider from its configured EPG URL,
/// and return how many were saved and when the saved guide runs out.
///
/// A guide that comes back without any programs leaves the saved guide alone
/// and saves 0. It still counts as a refresh, because many Xtream servers
/// have no guide and asking again soon wouldn't help. A refresh by hand tells
/// the user.
#[command]
pub async fn refresh_epg<R: Runtime>(app: AppHandle<R>, provider_id: String) -> Result<EpgRefresh, String> {
    use mvp_core::iptv::epg::{epg_data_to_stored, fetch_and_parse_epg, EpgError};

    let epg_url = {
        let state = app.state::<AppState>();
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        let providers = cache.get_providers().map_err(|e| e.to_string())?;
        providers
            .into_iter()
            .find(|p| p.id == provider_id)
            .and_then(|p| p.epg_url)
    };

    let Some(url) = epg_url else {
        return Err("No EPG URL configured for this provider".into());
    };

    tracing::info!("[EPG] fetching EPG from {}", mvp_core::http::origin_for_log(&url));
    let epg_data = match fetch_and_parse_epg(&url).await {
        Ok(data) => {
            tracing::info!("[EPG] parsed {} programs", data.programs.len());
            Some(data)
        }
        Err(EpgError::Empty) => {
            tracing::warn!("[EPG] the guide for {provider_id} has no programs, keeping the saved one");
            None
        }
        Err(e) => return Err(format!("Failed to fetch EPG: {e}")),
    };

    // A large guide takes seconds to convert and save, so it runs off the
    // async workers.
    tokio::task::spawn_blocking(move || {
        let stored = epg_data.map(|data| epg_data_to_stored(&data, &provider_id));
        let state = app.state::<AppState>();
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        if let Some(stored) = &stored {
            cache
                .save_epg_programmes(&provider_id, stored)
                .map_err(|e| e.to_string())?;
        }
        // Kept or new, the saved guide is the one that runs out.
        let runs_out = cache.epg_runs_out(&provider_id).map_err(|e| e.to_string())?;
        Ok(EpgRefresh {
            saved: stored.map_or(0, |s| s.len()),
            runs_out,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Get EPG programmes for a channel within a Unix timestamp time range.
#[command]
pub async fn get_epg_programmes(
    state: State<'_, AppState>,
    channel_id: String,
    range_start: i64,
    range_end: i64,
) -> Result<Vec<EpgProgramDto>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    let progs = cache
        .get_epg_programmes(&channel_id, range_start, range_end)
        .map_err(|e| e.to_string())?;
    Ok(progs
        .into_iter()
        .map(|p| EpgProgramDto {
            channel_id: p.channel_id,
            title: p.title,
            description: p.description,
            start_time: p.start_time,
            end_time: p.end_time,
            category: p.category,
        })
        .collect())
}

/// Detect and return the EPG URL for a provider.
/// For Xtream providers, derives the URL from server/username/password.
/// For M3U/File providers, returns the stored epg_url (detected during load).
#[command]
pub async fn detect_epg_url(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<String>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    let provider = cache.get_provider(&id).map_err(|e| e.to_string())?;
    let Some(provider) = provider else { return Ok(None); };

    match provider.provider_type {
        ProviderType::Xtream => {
            let server = provider.url.clone();
            let username = provider.username.unwrap_or_default();
            let password = provider.password.unwrap_or_default();
            Ok(Some(get_xtream_epg_url(&server, &username, &password)))
        }
        ProviderType::M3u => {
            Ok(provider.epg_url)
        }
    }
}

/// Set EPG URL for a provider (manual override). Pass null/None to clear.
#[command]
pub async fn set_epg_url(
    state: State<'_, AppState>,
    provider_id: String,
    epg_url: Option<String>,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .set_provider_epg_url(&provider_id, epg_url.as_deref())
        .map_err(|e| e.to_string())
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpgSearchResultDto {
    pub channel_id: String,
    pub title: String,
    pub description: Option<String>,
    pub start_time: i64,
    pub end_time: i64,
    pub channel_name: String,
    pub channel_logo_url: Option<String>,
}

/// Fetch the EPG programmes in a time range for the channels with these guide
/// ids, or for every channel when `channel_ids` is left out.
/// Returns a flat list; the frontend groups by channelId to build per-channel strips.
#[command]
pub async fn get_epg_for_live_channels(
    state: State<'_, AppState>,
    range_start: i64,
    range_end: i64,
    channel_ids: Option<Vec<String>>,
) -> Result<Vec<EpgProgramDto>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    let progs = match channel_ids {
        Some(ids) => cache.get_epg_for_channels(&ids, range_start, range_end),
        None => cache.get_epg_all_channels(range_start, range_end),
    }
    .map_err(|e| e.to_string())?;
    Ok(progs
        .into_iter()
        .map(|p| EpgProgramDto {
            channel_id: p.channel_id,
            title: p.title,
            description: p.description,
            start_time: p.start_time,
            end_time: p.end_time,
            category: p.category,
        })
        .collect())
}

/// Search EPG programme titles/descriptions, joining channel info for display.
/// Only returns current and future programmes. Limited to 50 results.
#[command]
pub async fn search_epg_programmes(
    state: State<'_, AppState>,
    query: String,
    range_start: i64,
) -> Result<Vec<EpgSearchResultDto>, String> {
    if query.trim().is_empty() {
        return Ok(vec![]);
    }
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    let progs = cache
        .search_epg_programmes(&query, range_start)
        .map_err(|e| e.to_string())?;
    Ok(progs
        .into_iter()
        .map(|p| EpgSearchResultDto {
            channel_id: p.channel_id,
            title: p.title,
            description: p.description,
            start_time: p.start_time,
            end_time: p.end_time,
            channel_name: p.channel_name,
            channel_logo_url: p.channel_logo,
        })
        .collect())
}

// --- OMDB Commands ---

pub(crate) const OMDB_STORE_FILE: &str = "settings.json";
pub(crate) const OMDB_API_KEY: &str = "omdb_api_key";
/// 30-day TTL in seconds
const OMDB_CACHE_TTL: i64 = 30 * 24 * 60 * 60;

/// The saved OMDb API key, or None when there isn't one.
#[command]
pub async fn get_omdb_api_key<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
    omdb_api_key(&app)
}

/// The OMDb API key, or None when it isn't set or is blank. Whatson calls
/// check this too, so a user who hasn't added a key sends nothing to either
/// service.
fn omdb_api_key<R: Runtime>(app: &AppHandle<R>) -> Result<Option<String>, String> {
    saved_key(app, OMDB_STORE_FILE, OMDB_API_KEY)
}

/// A stored key as a string, or None when it's missing, blank or not a string.
fn non_empty_key(value: Option<serde_json::Value>) -> Option<String> {
    value
        .and_then(|v| v.as_str().map(str::trim).map(str::to_string))
        .filter(|k| !k.is_empty())
}

/// The saved key under `name` in the store file `file`, or None when there
/// isn't one.
pub(crate) fn saved_key<R: Runtime>(
    app: &AppHandle<R>,
    file: &str,
    name: &str,
) -> Result<Option<String>, String> {
    let store = app.store(file).map_err(|e| e.to_string())?;
    Ok(non_empty_key(store.get(name)))
}

/// A key as typed, without the spaces or line break a paste can bring along,
/// or None when nothing is left.
fn trimmed_key(key: &str) -> Option<&str> {
    Some(key.trim()).filter(|k| !k.is_empty())
}

/// Saves an API key under `name` in the store file `file`. A blank key
/// removes the saved one.
pub(crate) fn save_key<R: Runtime>(
    app: &AppHandle<R>,
    file: &str,
    name: &str,
    key: &str,
) -> Result<(), String> {
    let store = app.store(file).map_err(|e| e.to_string())?;
    match trimmed_key(key) {
        Some(key) => store.set(name, serde_json::Value::String(key.to_string())),
        None => {
            store.delete(name);
        }
    }
    store.save().map_err(|e| e.to_string())
}

/// Persist the OMDB API key in the Tauri Store.
#[command]
pub async fn set_omdb_api_key<R: Runtime>(app: AppHandle<R>, key: String) -> Result<(), String> {
    save_key(&app, OMDB_STORE_FILE, OMDB_API_KEY, &key)
}

/// Checks an OMDb API key by looking up a well-known movie with it. The key
/// doesn't have to be saved, and the lookup skips the cache.
#[command]
pub async fn test_omdb_api_key(key: String) -> Result<bool, String> {
    omdb_key_accepted(fetch_omdb("The Matrix", "movie", &key).await)
}

/// Whether OMDb took the key, from the answer to a lookup made with it. OMDb
/// answers a bad key with "Invalid API key!". Any other error it reports,
/// such as its daily limit, means it knew the key.
fn omdb_key_accepted(result: Result<OmdbData, OmdbError>) -> Result<bool, String> {
    match result {
        Ok(_) => Ok(true),
        Err(OmdbError::Api(message)) => Ok(!message.contains("API key")),
        Err(e) => Err(e.to_string()),
    }
}

/// Fetch OMDB data for a channel. Checks the DB cache first; fetches from
/// the OMDB API on cache miss or stale entry. Returns `None` if no API key
/// is configured.
#[command]
pub async fn fetch_omdb_data<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    channel_id: String,
    title: String,
    content_type: String,
) -> Result<Option<OmdbData>, String> {
    // 1. Check for a valid cached entry.
    {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        match cache.get_omdb_cache(&channel_id, OMDB_CACHE_TTL) {
            Ok(Some(data)) => {
                tracing::debug!("[OMDB] cache hit for channel_id={}", channel_id);
                return Ok(Some(data));
            }
            Ok(None) => {} // cache miss or stale — proceed to fetch
            Err(e) => return Err(e.to_string()),
        }
    }

    // 2. Retrieve API key — bail out silently if not set.
    let Some(api_key) = omdb_api_key(&app)? else {
        tracing::debug!("[OMDB] no API key configured, skipping fetch");
        return Ok(None);
    };

    // 3. Fetch from OMDB.
    tracing::info!("[OMDB] fetching data for title={:?} type={}", title, content_type);
    let fetched = fetch_omdb(&title, &content_type, &api_key).await;
    keep_omdb_data(&state, &channel_id, &title, fetched)
}

/// Caches what OMDb sent back for a channel and returns it. A failed lookup
/// is passed on and not cached, so the next one asks OMDb again.
fn keep_omdb_data(
    state: &AppState,
    channel_id: &str,
    title: &str,
    fetched: Result<OmdbData, OmdbError>,
) -> Result<Option<OmdbData>, String> {
    let data = fetched.map_err(|e| {
        tracing::warn!("[OMDB] fetch failed for title={:?}: {e}", title);
        e.to_string()
    })?;

    // 4. Store in cache.
    {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        if let Err(e) = cache.save_omdb_cache(channel_id, &data) {
            tracing::warn!("[OMDB] failed to save cache for channel_id={}: {e}", channel_id);
        }
    }

    Ok(Some(data))
}

// --- MDBList Commands ---

const MDBLIST_API_KEY: &str = "mdblist_api_key";
/// 7-day TTL in seconds
const MDBLIST_CACHE_TTL: i64 = 7 * 24 * 60 * 60;

#[command]
pub async fn get_mdblist_api_key<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
    saved_key(&app, OMDB_STORE_FILE, MDBLIST_API_KEY)
}

#[command]
pub async fn set_mdblist_api_key<R: Runtime>(app: AppHandle<R>, key: String) -> Result<(), String> {
    save_key(&app, OMDB_STORE_FILE, MDBLIST_API_KEY, &key)
}

/// Test an MDBList API key directly (does not use/update cache or stored key).
/// Used by the Settings UI to validate a key before saving.
#[command]
pub async fn test_mdblist_api_key(key: String) -> Result<bool, String> {
    // Use a known IMDB ID (The Dark Knight) to validate the key
    let result = mvp_core::iptv::mdblist::fetch_mdblist("tt0468569", "movie", &key).await;
    match result {
        Ok(_) => Ok(true),
        Err(mvp_core::iptv::mdblist::MdbListError::Api(_)) => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

/// Fetch MDBList data for an IMDB ID. Checks cache first; fetches on miss.
/// Returns None if no MDBList API key is configured.
#[command]
pub async fn fetch_mdblist_data<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    imdb_id: String,
    media_type: String,
) -> Result<Option<MdbListData>, String> {
    // 1. Check cache
    {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        match cache.get_mdblist_cache(&imdb_id, MDBLIST_CACHE_TTL) {
            Ok(Some(data)) => {
                tracing::debug!("[MDBList] cache hit for imdb_id={}", imdb_id);
                return Ok(Some(data));
            }
            Ok(None) => {}
            Err(e) => return Err(e.to_string()),
        }
    }

    // 2. Get API key
    let Some(api_key) = saved_key(&app, OMDB_STORE_FILE, MDBLIST_API_KEY)? else {
        tracing::debug!("[MDBList] no API key configured, skipping fetch");
        return Ok(None);
    };

    // 3. Fetch
    tracing::info!("[MDBList] fetching data for imdb_id={} type={}", imdb_id, media_type);
    let fetched = mvp_core::iptv::mdblist::fetch_mdblist(&imdb_id, &media_type, &api_key).await;
    keep_mdblist_data(&state, &imdb_id, fetched)
}

/// Caches what MDBList sent back for a title and returns it. A failed lookup
/// is passed on and not cached, so the next one asks MDBList again.
fn keep_mdblist_data(
    state: &AppState,
    imdb_id: &str,
    fetched: Result<MdbListData, mvp_core::iptv::mdblist::MdbListError>,
) -> Result<Option<MdbListData>, String> {
    let data = fetched.map_err(|e| {
        tracing::warn!("[MDBList] fetch failed for imdb_id={}: {}", imdb_id, e);
        e.to_string()
    })?;

    // 4. Cache
    {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        if let Err(e) = cache.save_mdblist_cache(imdb_id, &data) {
            tracing::warn!("[MDBList] failed to save cache for imdb_id={}: {}", imdb_id, e);
        }
    }

    Ok(Some(data))
}

// --- Whatson Commands ---

/// 7-day TTL in seconds
const WHATSON_CACHE_TTL: i64 = 7 * 24 * 60 * 60;

/// Fetch whatson-api enriched ratings for an IMDB ID. Checks cache first; fetches on miss.
/// whatson-api needs no key of its own, but it only runs once the user has
/// added an OMDb key, so nothing leaves the device for metadata until then.
#[command]
pub async fn fetch_whatson_data<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    imdb_id: String,
    media_type: String,
) -> Result<Option<WhatsonData>, String> {
    // 1. Check cache
    {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        match cache.get_whatson_cache(&imdb_id, WHATSON_CACHE_TTL) {
            Ok(Some(data)) => return Ok(Some(data)),
            Ok(None) => {}
            Err(e) => return Err(e.to_string()),
        }
    }

    // 2. Fetch from whatson-api, if the user has turned on metadata lookups.
    if omdb_api_key(&app)?.is_none() {
        tracing::debug!("[Whatson] no OMDb API key configured, skipping fetch");
        return Ok(None);
    }
    let item_type = whatson_item_type(&media_type);
    tracing::info!("[Whatson] fetching data for imdb_id={} type={}", imdb_id, item_type);
    let fetched = mvp_core::iptv::whatson::fetch_whatson(&imdb_id, item_type).await;
    keep_whatson_data(&state, &imdb_id, fetched)
}

/// What whatson calls the page's `media_type`. The page sends "show" for a
/// series, and anything that isn't a series is looked up as a movie. Kept
/// apart from the lookup so tests can check it without asking whatson.
fn whatson_item_type(media_type: &str) -> &'static str {
    if media_type == "show" || media_type == "series" {
        "tvshow"
    } else {
        "movie"
    }
}

/// Caches the ratings whatson sent back for a title and returns them. A title
/// whatson doesn't know comes back as `None`. Neither that nor a failed lookup
/// is cached, so the next one asks whatson again.
fn keep_whatson_data(
    state: &AppState,
    imdb_id: &str,
    fetched: Result<WhatsonData, mvp_core::iptv::whatson::WhatsonError>,
) -> Result<Option<WhatsonData>, String> {
    let data = match fetched {
        Ok(data) => data,
        Err(mvp_core::iptv::whatson::WhatsonError::NotFound) => {
            tracing::info!("[Whatson] no data found for imdb_id={}", imdb_id);
            return Ok(None);
        }
        Err(e) => {
            tracing::warn!("[Whatson] fetch failed for imdb_id={}: {}", imdb_id, e);
            return Err(e.to_string());
        }
    };

    // 3. Cache
    {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        if let Err(e) = cache.save_whatson_cache(imdb_id, &data) {
            tracing::warn!("[Whatson] failed to save cache for imdb_id={}: {}", imdb_id, e);
        }
    }

    Ok(Some(data))
}

// --- Skip Segments ---

/// One day, so times added to the databases show up by the next day.
const SKIP_SEGMENTS_CACHE_TTL: i64 = 24 * 60 * 60;

/// Times to skip the intro, recap, credits and next-episode preview of a movie,
/// or of an episode when `season` and `episode` are given, checked against the
/// `duration` in seconds of the video being played.
///
/// The IMDb ID comes from OMDb, so this only goes online once the user has
/// added an OMDb key, and nothing leaves the device for metadata until then.
/// Both databases are asked at once. One that fails leaves the other's times,
/// and is asked again the next time the video plays.
#[command]
pub async fn get_skip_segments<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    imdb_id: String,
    season: Option<u32>,
    episode: Option<u32>,
    duration: f64,
) -> Result<Vec<SkipSegment>, String> {
    let query = SkipQuery::new(imdb_id, season, episode, duration).map_err(|e| e.to_string())?;
    let online = omdb_api_key(&app)?.is_some();
    if !online {
        tracing::debug!("[Skip] no OMDb API key configured, using cached times only");
    }
    let (skipdb, introdb) = tokio::join!(
        skip_times(&state, &query, SegmentSource::SkipDb, online),
        skip_times(&state, &query, SegmentSource::IntroDb, online),
    );
    if let (Err(e), Err(_)) = (&skipdb, &introdb) {
        return Err(e.clone());
    }
    Ok(resolve(skipdb.ok().flatten().as_ref(), introdb.ok().flatten().as_ref(), query.duration()))
}

/// One database's times for a video, from the cache, or else looked up and
/// cached when `online`. `None` means it wasn't cached and wasn't asked.
async fn skip_times(
    state: &AppState,
    query: &SkipQuery,
    source: SegmentSource,
    online: bool,
) -> Result<Option<SourceTimes>, String> {
    let key = query.cache_key(source);

    // 1. Check cache. A bad entry is only logged, and looked up again.
    {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        match cache.get_skip_segments_cache(&key, SKIP_SEGMENTS_CACHE_TTL) {
            Ok(Some(times)) => return Ok(Some(times)),
            Ok(None) => {}
            Err(e) => tracing::warn!("[Skip] unreadable cache entry for {}: {}", key, e),
        }
    }
    if !online {
        return Ok(None);
    }

    // 2. Fetch, and cache what came back, even nothing.
    tracing::info!("[Skip] fetching skip times for {}", key);
    let fetched = fetch_source(query, source).await;
    keep_skip_times(state, &key, fetched)
}

/// Caches what one database had for a video under `key` and returns it. A
/// failed lookup is passed on and not cached, so the next one asks again.
fn keep_skip_times(
    state: &AppState,
    key: &str,
    fetched: Result<SourceTimes, mvp_core::iptv::skip_segments::SkipError>,
) -> Result<Option<SourceTimes>, String> {
    let times = fetched.map_err(|e| {
        tracing::warn!("[Skip] fetch failed for {}: {}", key, e);
        e.to_string()
    })?;
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    if let Err(e) = cache.save_skip_segments_cache(key, &times) {
        tracing::warn!("[Skip] failed to save cache for {}: {}", key, e);
    }
    Ok(Some(times))
}

// --- OpenSubtitles Commands ---

pub(crate) const OPENSUBTITLES_API_KEY: &str = "opensubtitles_api_key";

#[command]
pub async fn get_opensubtitles_api_key<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
    saved_key(&app, OMDB_STORE_FILE, OPENSUBTITLES_API_KEY)
}

#[command]
pub async fn set_opensubtitles_api_key<R: Runtime>(app: AppHandle<R>, key: String) -> Result<(), String> {
    save_key(&app, OMDB_STORE_FILE, OPENSUBTITLES_API_KEY, &key)
}

/// Test an OpenSubtitles API key directly (does not use/update cache or stored key).
/// Used by the Settings UI to validate a key before saving.
#[command]
pub async fn test_opensubtitles_api_key(key: String) -> Result<bool, String> {
    // Use a known IMDB ID (The Dark Knight) to validate the key
    let result = mvp_core::iptv::opensubtitles::search_subtitles("tt0468569", None, None, &key).await;
    match result {
        Ok(_) => Ok(true),
        Err(mvp_core::iptv::opensubtitles::OpenSubtitlesError::Api(_)) => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

/// Search subtitles for a channel. Resolves IMDB ID from OMDB cache first.
/// Returns None if no OpenSubtitles API key is configured or no OMDB data.
#[command]
pub async fn search_subtitles<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    imdb_id: String,
    season: Option<u32>,
    episode: Option<u32>,
) -> Result<Option<mvp_core::iptv::opensubtitles::SubtitleSearchResult>, String> {
    // 1. Check search cache
    {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        match cache.get_opensubtitles_search_cache(&imdb_id, season, episode, SEARCH_CACHE_TTL_SECS) {
            Ok(Some(data)) => {
                tracing::debug!("[OpenSubtitles] search cache hit for imdb_id={}", imdb_id);
                return Ok(Some(data));
            }
            Ok(None) => {}
            Err(e) => return Err(e.to_string()),
        }
    }

    // 2. Get API key
    let Some(api_key) = saved_key(&app, OMDB_STORE_FILE, OPENSUBTITLES_API_KEY)? else {
        tracing::debug!("[OpenSubtitles] no API key configured");
        return Ok(None);
    };

    // 3. Search
    tracing::info!("[OpenSubtitles] searching for imdb_id={} season={:?} episode={:?}", imdb_id, season, episode);
    let fetched =
        mvp_core::iptv::opensubtitles::search_subtitles(&imdb_id, season, episode, &api_key)
            .await;
    keep_subtitle_search(&state, &imdb_id, season, episode, fetched)
}

/// Caches the subtitles OpenSubtitles found for a title and returns them. A
/// failed search is passed on and not cached, so the next one searches again.
fn keep_subtitle_search(
    state: &AppState,
    imdb_id: &str,
    season: Option<u32>,
    episode: Option<u32>,
    fetched: Result<
        mvp_core::iptv::opensubtitles::SubtitleSearchResult,
        mvp_core::iptv::opensubtitles::OpenSubtitlesError,
    >,
) -> Result<Option<mvp_core::iptv::opensubtitles::SubtitleSearchResult>, String> {
    let result = fetched.map_err(|e| {
        tracing::warn!("[OpenSubtitles] search failed: {}", e);
        e.to_string()
    })?;

    // 4. Cache
    {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        if let Err(e) = cache.save_opensubtitles_search_cache(imdb_id, season, episode, &result) {
            tracing::warn!("[OpenSubtitles] failed to save search cache: {}", e);
        }
    }

    Ok(Some(result))
}

/// Where downloaded subtitle files go.
fn subtitles_dir<R: Runtime>(app: &AppHandle<R>) -> Result<std::path::PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e: tauri::Error| e.to_string())?
        .join("subtitles"))
}

/// Download a subtitle file by file_id. Returns the local file path.
#[command]
pub async fn download_subtitle<R: Runtime>(
    app: AppHandle<R>,
    file_id: i64,
) -> Result<String, String> {
    // Get API key
    let api_key = saved_key(&app, OMDB_STORE_FILE, OPENSUBTITLES_API_KEY)?
        .ok_or("No OpenSubtitles API key configured")?;

    let subtitles_dir = subtitles_dir(&app)?;

    tracing::info!("[OpenSubtitles] downloading subtitle file_id={}", file_id);
    let path = mvp_core::iptv::opensubtitles::download_subtitle(file_id, &api_key, &subtitles_dir)
        .await
        .map_err(|e| {
            tracing::warn!("[OpenSubtitles] download failed: {}", e);
            e.to_string()
        })?;

    Ok(path.to_string_lossy().into_owned())
}

// --- Watch History Commands ---

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchHistoryEntryDto {
    pub channel_id: String,
    pub channel_name: String,
    pub channel_logo: Option<String>,
    pub content_type: String,
    pub first_watched_at: i64,
    pub last_watched_at: i64,
    pub total_duration_seconds: i64,
    pub play_count: i64,
    pub series_title: Option<String>,
}

impl From<WatchHistoryEntry> for WatchHistoryEntryDto {
    fn from(e: WatchHistoryEntry) -> Self {
        Self {
            channel_id: e.channel_id,
            channel_name: e.channel_name,
            channel_logo: e.channel_logo,
            content_type: e.content_type,
            first_watched_at: e.first_watched_at,
            last_watched_at: e.last_watched_at,
            total_duration_seconds: e.total_duration_seconds,
            play_count: e.play_count,
            series_title: e.series_title,
        }
    }
}

#[command]
pub async fn record_play_start<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    channel_id: String,
    channel_name: String,
    channel_logo: Option<String>,
    content_type: String,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .record_play_start(&channel_id, &channel_name, channel_logo.as_deref(), &content_type)
        .map_err(|e| e.to_string())?;
    crate::remote::library_changed(&app, LibraryChange::History);
    Ok(())
}

#[command]
pub async fn record_play_end<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    channel_id: String,
    duration_seconds: i64,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .record_play_end(&channel_id, duration_seconds)
        .map_err(|e| e.to_string())?;
    crate::remote::library_changed(&app, LibraryChange::History);
    Ok(())
}

/// The newest `limit` history entries, of one content type when `content_type` is given.
#[command]
pub async fn get_watch_history(
    state: State<'_, AppState>,
    limit: i64,
    content_type: Option<String>,
) -> Result<Vec<WatchHistoryEntryDto>, String> {
    let limit = limit.max(0) as usize;
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    let entries = match content_type.as_deref() {
        Some(content_type) => cache.get_watch_history_of_type(content_type, limit),
        None => cache.get_watch_history(limit),
    };
    Ok(entries
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(WatchHistoryEntryDto::from)
        .collect())
}

#[command]
pub async fn delete_history_entry<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    channel_id: String,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .delete_history_entry(&channel_id)
        .map_err(|e| e.to_string())?;
    crate::remote::library_changed(&app, LibraryChange::History);
    Ok(())
}

/// Delete the history of every episode of one show.
#[command]
pub async fn delete_history_series<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    series_title: String,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .delete_history_series(&series_title)
        .map_err(|e| e.to_string())?;
    crate::remote::library_changed(&app, LibraryChange::History);
    Ok(())
}

#[command]
pub async fn clear_watch_history<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.clear_watch_history().map_err(|e| e.to_string())?;
    crate::remote::library_changed(&app, LibraryChange::History);
    Ok(())
}

/// Delete the history of one content type, leaving the others and resume positions.
#[command]
pub async fn clear_watch_history_of_type<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    content_type: String,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .clear_watch_history_of_type(&content_type)
        .map_err(|e| e.to_string())?;
    crate::remote::library_changed(&app, LibraryChange::History);
    Ok(())
}

#[command]
pub async fn save_playback_position(
    state: State<'_, AppState>,
    content_key: String,
    position_seconds: f64,
    duration_seconds: f64,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .save_playback_position(&content_key, position_seconds, duration_seconds)
        .map_err(|e| e.to_string())
}

/// Saves that `content_key` was watched to the end, so it counts as watched
/// and isn't offered to resume.
#[command]
pub async fn mark_position_finished(
    state: State<'_, AppState>,
    content_key: String,
    duration_seconds: f64,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .mark_position_finished(&content_key, duration_seconds)
        .map_err(|e| e.to_string())
}

#[command]
pub async fn get_playback_position(
    state: State<'_, AppState>,
    content_key: String,
) -> Result<Option<PlaybackPosition>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .get_playback_position(&content_key)
        .map_err(|e| e.to_string())
}

/// Every saved position, for marking what's watched in the lists.
#[command]
pub async fn get_playback_positions(
    state: State<'_, AppState>,
) -> Result<Vec<PlaybackPosition>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.get_playback_positions().map_err(|e| e.to_string())
}

/// Marks movies and episodes as watched, or as not watched.
#[command]
pub async fn set_watched<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    content_keys: Vec<String>,
    watched: bool,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .set_watched(&content_keys, watched)
        .map_err(|e| e.to_string())?;
    crate::remote::library_changed(&app, LibraryChange::History);
    Ok(())
}

#[command]
pub async fn delete_playback_position(
    state: State<'_, AppState>,
    content_key: String,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .delete_playback_position(&content_key)
        .map_err(|e| e.to_string())
}

/// Clear cached metadata, guide data and episode lists, and delete
/// downloaded subtitle files.
#[command]
pub async fn clear_all_caches<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
) -> Result<(), String> {
    {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        cache.clear_all_caches().map_err(|e| e.to_string())?;
    }
    match std::fs::remove_dir_all(subtitles_dir(&app)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

#[command]
pub async fn read_subtitle_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

fn uuid_simple() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{nanos:x}")
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339()
}

// --- Group Hierarchy Commands ---

#[command]
pub async fn get_group_hierarchy(
    state: State<'_, AppState>,
    provider_id: String,
    content_type: String,
) -> Result<Vec<GroupHierarchyEntry>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.get_group_hierarchy(&provider_id, &content_type).map_err(|e| e.to_string())
}

#[command]
pub async fn reorder_group_hierarchy_entry(
    state: State<'_, AppState>,
    provider_id: String,
    content_type: String,
    group_name: String,
    new_sort_order: i64,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.update_group_sort_order(&provider_id, &content_type, &group_name, new_sort_order)
        .map_err(|e| e.to_string())
}

#[command]
pub async fn update_group_hierarchy_entry(
    state: State<'_, AppState>,
    provider_id: String,
    content_type: String,
    group_name: String,
    new_super_category: Option<String>,
    new_sort_order: i64,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.save_group_hierarchy(
        &provider_id, &content_type, &group_name,
        new_super_category.as_deref(), new_sort_order, true,
    ).map_err(|e| e.to_string())
}

#[command]
pub async fn delete_group_hierarchy(
    state: State<'_, AppState>,
    provider_id: String,
    content_type: String,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.replace_group_hierarchy(&provider_id, &content_type, &[]).map_err(|e| e.to_string())
}

#[command]
pub async fn pin_group<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    provider_id: String,
    content_type: String,
    group_name: String,
    sort_order: i64,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.pin_group(&provider_id, &content_type, &group_name, sort_order).map_err(|e| e.to_string())?;
    crate::remote::library_changed(&app, LibraryChange::PinnedGroups);
    Ok(())
}

#[command]
pub async fn unpin_group<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    provider_id: String,
    content_type: String,
    group_name: String,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.unpin_group(&provider_id, &content_type, &group_name).map_err(|e| e.to_string())?;
    crate::remote::library_changed(&app, LibraryChange::PinnedGroups);
    Ok(())
}

#[command]
pub async fn get_pinned_groups(
    state: State<'_, AppState>,
    provider_id: String,
    content_type: String,
) -> Result<Vec<PinnedGroup>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.get_pinned_groups(&provider_id, &content_type).map_err(|e| e.to_string())
}

/// The names of the groups of one content type, in the providers' own order.
#[command]
pub async fn get_group_order(
    state: State<'_, AppState>,
    content_type: String,
) -> Result<Vec<String>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.get_group_order(&content_type).map_err(|e| e.to_string())
}

/// Every provider's groups, and which of them the viewer hides.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupChoices {
    pub groups: Vec<ProviderGroup>,
    /// The providers whose new groups are hidden as they come.
    pub hiding_new: Vec<String>,
}

#[command]
pub async fn get_group_choices(state: State<'_, AppState>) -> Result<GroupChoices, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    Ok(GroupChoices {
        groups: cache.provider_groups().map_err(|e| e.to_string())?,
        hiding_new: cache.providers_hiding_new_groups().map_err(|e| e.to_string())?,
    })
}

/// Hides or shows any number of groups at once.
#[command]
pub async fn choose_groups<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    choices: Vec<GroupChoice>,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.choose_groups(&choices).map_err(|e| e.to_string())?;
    crate::remote::library_changed(&app, LibraryChange::Channels);
    Ok(())
}

/// Sets whether the groups a provider adds from now on are hidden.
#[command]
pub async fn set_hide_new_groups(
    state: State<'_, AppState>,
    provider_id: String,
    hide: bool,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.set_hide_new_groups(&provider_id, hide).map_err(|e| e.to_string())
}

/// The channels a watch history entry opens, for one the lists leave out
/// because its group is hidden. `title` is the movie's name or the show's.
#[command]
pub async fn get_history_channels(
    state: State<'_, AppState>,
    content_type: String,
    channel_id: String,
    title: String,
) -> Result<Vec<Channel>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.history_channels(&content_type, &channel_id, &title).map_err(|e| e.to_string())
}

// --- Gemini API Commands ---

pub(crate) const GEMINI_STORE_FILE: &str = "gemini.json";
pub(crate) const GEMINI_KEY: &str = "apiKey";

#[command]
pub async fn get_gemini_api_key<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
    saved_key(&app, GEMINI_STORE_FILE, GEMINI_KEY)
}

#[command]
pub async fn set_gemini_api_key<R: Runtime>(app: AppHandle<R>, key: String) -> Result<(), String> {
    save_key(&app, GEMINI_STORE_FILE, GEMINI_KEY, &key)
}

#[command]
pub async fn test_gemini_api_key(key: String) -> Result<bool, String> {
    mvp_core::ai::gemini::test_gemini_key(&key).await.map_err(|e| e.to_string())
}

#[command]
pub async fn categorize_provider(
    state: State<'_, AppState>,
    provider_id: String,
    content_type: String,
    api_key: String,
    groups_with_samples: Vec<(String, Vec<String>)>,
) -> Result<Vec<GroupHierarchyEntry>, String> {
    let groups_ref: Vec<(&str, Vec<&str>)> = groups_with_samples.iter()
        .map(|(g, s)| (g.as_str(), s.iter().map(|x| x.as_str()).collect()))
        .collect();
    let prompt = mvp_core::ai::gemini::build_categorization_prompt(&content_type, &groups_ref);

    let known_groups: Vec<&str> = groups_with_samples.iter().map(|(g, _)| g.as_str()).collect();
    let mut last_err = String::new();
    for _ in 0..2 {
        match mvp_core::ai::gemini::call_gemini(&api_key, &prompt).await {
            Ok(json) => {
                match mvp_core::ai::gemini::parse_categorization_response(&json, &known_groups) {
                    Ok(result) => {
                        return save_categorization(&state, &provider_id, &content_type, &result);
                    }
                    Err(e) => { last_err = e.to_string(); continue; }
                }
            }
            Err(e) => { last_err = e.to_string(); continue; }
        }
    }
    Err(format!("Categorization failed: {}", last_err))
}

/// Replaces a provider's group order with Gemini's sorting, with the groups it
/// left out after the rest, and returns the groups as saved.
fn save_categorization(
    state: &AppState,
    provider_id: &str,
    content_type: &str,
    result: &mvp_core::ai::gemini::CategorizationResult,
) -> Result<Vec<GroupHierarchyEntry>, String> {
    let mut entries: Vec<(&str, Option<&str>, i64)> = result.hierarchy.iter()
        .map(|h| (h.group_name.as_str(), h.super_category.as_deref(), h.sort_order))
        .collect();
    let mut ungrouped_order = entries.last().map(|e| e.2 + 100).unwrap_or(0);
    for name in &result.ungrouped {
        entries.push((name.as_str(), None, ungrouped_order));
        ungrouped_order += 100;
    }

    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.replace_group_hierarchy(provider_id, content_type, &entries)
        .map_err(|e| e.to_string())?;

    cache.get_group_hierarchy(provider_id, content_type)
        .map_err(|e| e.to_string())
}

#[command]
pub async fn fix_uncategorized_groups(
    state: State<'_, AppState>,
    provider_id: String,
    content_type: String,
    api_key: String,
    uncategorized_groups: Vec<(String, Vec<String>)>,
    existing_categories: Vec<String>,
) -> Result<Vec<GroupHierarchyEntry>, String> {
    let groups_ref: Vec<(&str, Vec<&str>)> = uncategorized_groups.iter()
        .map(|(g, s)| (g.as_str(), s.iter().map(|x| x.as_str()).collect()))
        .collect();
    let cats_ref: Vec<&str> = existing_categories.iter().map(|s| s.as_str()).collect();
    let prompt = mvp_core::ai::gemini::build_fix_uncategorized_prompt(&groups_ref, &cats_ref);

    let known: Vec<&str> = uncategorized_groups.iter().map(|(g, _)| g.as_str()).collect();
    let mut last_err = String::new();
    for _ in 0..2 {
        match mvp_core::ai::gemini::call_gemini(&api_key, &prompt).await {
            Ok(json) => {
                match mvp_core::ai::gemini::parse_assignment_response(&json, &known, &cats_ref) {
                    Ok(assignments) => {
                        return save_assignments(&state, &provider_id, &content_type, &assignments);
                    }
                    Err(e) => { last_err = e.to_string(); continue; }
                }
            }
            Err(e) => { last_err = e.to_string(); continue; }
        }
    }
    Err(format!("Fix uncategorized failed: {}", last_err))
}

/// Puts each leftover group in the category Gemini picked for it and returns
/// the provider's groups as saved.
fn save_assignments(
    state: &AppState,
    provider_id: &str,
    content_type: &str,
    assignments: &[mvp_core::ai::gemini::GroupAssignment],
) -> Result<Vec<GroupHierarchyEntry>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    for a in assignments {
        cache.save_group_hierarchy(
            provider_id, content_type, &a.group_name,
            Some(&a.category), 0, false,
        ).map_err(|e| e.to_string())?;
    }
    cache.get_group_hierarchy(provider_id, content_type)
        .map_err(|e| e.to_string())
}

#[command]
pub async fn rename_super_category(
    state: State<'_, AppState>,
    provider_id: String,
    content_type: String,
    old_name: String,
    new_name: String,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.rename_super_category(&provider_id, &content_type, &old_name, &new_name)
        .map_err(|e| e.to_string())
}

#[command]
pub async fn delete_super_category(
    state: State<'_, AppState>,
    provider_id: String,
    content_type: String,
    category_name: String,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.delete_super_category(&provider_id, &content_type, &category_name)
        .map_err(|e| e.to_string())
}

/// Returns the installation type so the frontend knows which update path to use.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallInfo {
    /// "appimage" | "deb" | "rpm" | "native" | "apk" | "store"
    pub install_type: String,
    /// The release download URL for manual updates.
    pub release_url: String,
}

#[command]
pub fn get_install_info() -> InstallInfo {
    let install_type = if sideloaded_apk() {
        // The GitHub build for Android updates itself.
        "apk"
    } else if cfg!(mobile) {
        // The App Store, Google Play or the Amazon Appstore updates the app.
        "store"
    } else if cfg!(target_os = "linux") {
        if std::env::var("APPIMAGE").is_ok() {
            "appimage"
        } else if std::path::Path::new("/usr/bin/dpkg").exists() {
            "deb"
        } else if std::path::Path::new("/usr/bin/rpm").exists() {
            "rpm"
        } else {
            // Unknown layout (e.g. Nix, Arch without dpkg): use Tauri updater path, not deb/rpm package install
            "native"
        }
    } else {
        // macOS and Windows updaters work natively
        "native"
    };
    InstallInfo {
        install_type: install_type.to_string(),
        release_url: "https://github.com/MaxMB15/Cinette/releases/latest".to_string(),
    }
}

/// Whether this is the GitHub build for Android, which installs its own
/// updates. The stores' builds can't.
#[cfg(target_os = "android")]
fn sideloaded_apk() -> bool {
    crate::android_device::store() == "github"
}

#[cfg(not(target_os = "android"))]
fn sideloaded_apk() -> bool {
    false
}

/// The newest release's latest.json, which lists the Linux packages and the
/// Android APKs.
const LATEST_RELEASE_JSON: &str =
    "https://github.com/MaxMB15/Cinette/releases/latest/download/latest.json";

/// The key latest.json lists this build's APK under, by the ABI it was
/// built for.
const ANDROID_PACKAGE: &str = if cfg!(target_arch = "aarch64") {
    "android-arm64-v8a"
} else {
    "android-armeabi-v7a"
};

/// Fetches the latest.json at `url`.
async fn latest_release(url: &str) -> Result<serde_json::Value, String> {
    mvp_core::http::client().get(url)
        .send().await.map_err(|e| format!("Failed to fetch latest.json: {e}"))?
        .json().await.map_err(|e| format!("Failed to parse latest.json: {e}"))
}

/// A release newer than the app, with the fields the update banner shows.
#[derive(Serialize, Debug, PartialEq)]
pub struct NewerRelease {
    pub version: String,
    pub body: Option<String>,
}

/// The newest release, when it's newer than the app and has an APK for this
/// device. Only the GitHub build for Android asks, since Tauri's updater
/// doesn't run there.
#[command]
pub async fn check_android_update<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Option<NewerRelease>, String> {
    newer_release(&app.package_info().version, LATEST_RELEASE_JSON, ANDROID_PACKAGE).await
}

/// The release in the latest.json at `latest_url`, when it's newer than
/// `current` and lists a `pkg_key` package.
async fn newer_release(
    current: &semver::Version,
    latest_url: &str,
    pkg_key: &str,
) -> Result<Option<NewerRelease>, String> {
    let latest = latest_release(latest_url).await?;
    let version = latest.get("version")
        .and_then(|v| v.as_str())
        .ok_or("latest.json has no version")?;
    let newer = semver::Version::parse(version)
        .map_err(|e| format!("latest.json's version {version} isn't valid: {e}"))?
        > *current;
    let listed = latest.get("packages").and_then(|p| p.get(pkg_key)).is_some();
    Ok((newer && listed).then(|| NewerRelease {
        version: version.to_string(),
        body: latest.get("notes").and_then(|n| n.as_str()).map(str::to_string),
    }))
}

/// Downloads the `pkg_key` package listed in the latest.json at `latest_url` to
/// a temp file ending in `.extension`, which is deleted when the returned path
/// drops. Emits "package-update://progress" events with { percent: u8 } payloads.
async fn download_package<R: Runtime>(
    app: &AppHandle<R>,
    latest_url: &str,
    pkg_key: &str,
    extension: &str,
) -> Result<tempfile::TempPath, String> {
    use tauri::Emitter;

    // 1. Fetch latest.json to get the package URL
    let latest = latest_release(latest_url).await?;

    let pkg_url = latest.get("packages")
        .and_then(|p| p.get(pkg_key))
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("No package URL found for {pkg_key} in latest.json"))?
        .to_string();

    // 2. Download the package to a temp file
    let response = mvp_core::http::download_client().get(&pkg_url)
        .send().await.map_err(|e| format!("Download failed: {e}"))?;

    if !response.status().is_success() {
        return Err(format!("Download failed with status: {}", response.status()));
    }

    let total_size = response.content_length().unwrap_or(0);
    // into_parts() splits the temp file into the open File, for writing, and a
    // TempPath that deletes the file when it drops. The TempPath is held until
    // the install finishes, so dpkg or rpm can read the file, and it is
    // deleted on every path out.
    use tempfile::Builder;
    let temp_file = Builder::new()
        .prefix("maxvideoplayer_update.")
        .suffix(&format!(".{extension}"))
        .tempfile_in(std::env::temp_dir())
        .map_err(|e| format!("Failed to create temp file: {e}"))?;
    let (std_file, tmp_path) = temp_file.into_parts();
    let mut file = tokio::fs::File::from_std(std_file);

    let mut stream = response.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_percent: u8 = 0;

    use futures_util::StreamExt;
    use tokio::io::AsyncWriteExt;

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Download stream error: {e}"))?;
        file.write_all(&chunk).await.map_err(|e| format!("Write error: {e}"))?;
        downloaded += chunk.len() as u64;

        if total_size > 0 {
            let percent = ((downloaded as f64 / total_size as f64) * 100.0)
                .clamp(0.0, 100.0) as u8;
            if percent != last_percent {
                last_percent = percent;
                let _ = app.emit("package-update://progress", serde_json::json!({ "percent": percent }));
            }
        }
    }
    file.flush().await.map_err(|e| format!("Flush error: {e}"))?;
    drop(file);
    Ok(tmp_path)
}

/// What restarting the app now would end, such as a recording, in words for
/// the user. None when nothing. A phone or a TV has no downloads.
#[command]
pub async fn quit_risk<R: Runtime>(app: AppHandle<R>) -> Option<String> {
    #[cfg(desktop)]
    return crate::quit::risk_now(&app);
    #[cfg(mobile)]
    {
        let _ = app;
        None
    }
}

/// Fetch latest.json, download the appropriate package, and install it via
/// pkexec, or on Android with Android's installer.
/// Emits "package-update://progress" events with { percent: u8 } payloads.
#[command]
pub async fn package_update<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let info = get_install_info();
    #[cfg(target_os = "android")]
    if info.install_type == "apk" {
        return install_android_update(&app).await;
    }
    let pkexec = || tokio::process::Command::new("pkexec");
    update_package(&app, &info.install_type, LATEST_RELEASE_JSON, pkexec).await
}

/// The name the downloaded APK keeps in the temp folder, the app's cache,
/// while Android's installer reads it. The next start deletes it.
#[cfg(target_os = "android")]
pub const UPDATE_APK: &str = "cinette-update.apk";

/// Downloads the newest APK for this device and opens Android's installer on
/// it. Android asks before it installs, then restarts the app.
#[cfg(target_os = "android")]
async fn install_android_update<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let download = download_package(app, LATEST_RELEASE_JSON, ANDROID_PACKAGE, "apk").await?;
    // The installer reads the file after this returns, so it's kept.
    let apk = std::env::temp_dir().join(UPDATE_APK);
    download.persist(&apk).map_err(|e| format!("Failed to keep the update: {e}"))?;
    crate::android_device::install_apk(&apk)
        .map_err(|e| format!("Failed to open Android's installer: {e}"))
}

/// The work of [`package_update`] for an `install_type` install, with the
/// release list at `latest_url` and the installer run by the command
/// `elevated` starts. Tests pass a local release and a stand-in for pkexec.
async fn update_package<R: Runtime>(
    app: &AppHandle<R>,
    install_type: &str,
    latest_url: &str,
    elevated: impl Fn() -> tokio::process::Command,
) -> Result<(), String> {
    let pkg_key = match install_type {
        "deb" => "linux-deb-x86_64",
        "rpm" => "linux-rpm-x86_64",
        other => return Err(format!("package_update not supported for install type: {other}")),
    };
    let extension = if install_type == "rpm" { "rpm" } else { "deb" };
    let tmp_path = download_package(app, latest_url, pkg_key, extension).await?;

    // 3. Install via pkexec (async so we do not block the Tokio worker for the whole GUI prompt)
    // tmp_path (TempPath) auto-deletes on drop at end of function.
    install_package(elevated, install_type, &tmp_path).await
}

/// Installs the `install_type` package at `path` with the command `elevated`
/// starts, which runs what it's given with admin rights. That's pkexec in the
/// app, and tests pass a stand-in so nothing is installed.
async fn install_package(
    elevated: impl Fn() -> tokio::process::Command,
    install_type: &str,
    path: &std::path::Path,
) -> Result<(), String> {
    // For deb: prefer apt-get install which resolves dependencies automatically,
    // fall back to dpkg -i for systems without apt-get.
    let output = match install_type {
        "deb" => {
            let apt_result = elevated()
                .arg("apt-get")
                .arg("install")
                .arg("-y")
                .arg("--allow-downgrades")
                .arg(path)
                .output()
                .await;
            match apt_result {
                Ok(o) if o.status.success() => o,
                _ => {
                    // Fallback to dpkg -i (no dependency resolution)
                    elevated()
                        .arg("dpkg")
                        .arg("-i")
                        .arg(path)
                        .output()
                        .await
                        .map_err(|e| format!("Failed to run installer: {e}"))?
                }
            }
        },
        "rpm" => elevated()
            .arg("rpm")
            .arg("-U")
            .arg(path)
            .output()
            .await
            .map_err(|e| format!("Failed to run installer: {e}"))?,
        other => return Err(format!("Unsupported package type: {other}")),
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Installation failed: {stderr}"));
    }

    Ok(())
}

/// Downloads run the bundled ffmpeg, which only ships with the desktop app.
fn ensure_downloads_supported() -> Result<(), String> {
    if cfg!(mobile) {
        return Err("Downloads aren't available on this device".to_string());
    }
    Ok(())
}

/// Enqueue a single movie download.
#[command]
pub async fn enqueue_movie_download<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    channel_id: String,
    audio: Option<AudioChoice>,
) -> Result<String, String> {
    ensure_downloads_supported()?;
    let (title, url) = {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        let ch = cache
            .get_channel_by_id(&channel_id)
            .map_err(|e| e.to_string())?
            .ok_or("channel not found")?;
        (ch.name, ch.url)
    };
    let id = manager::enqueue_record(
        &app, &channel_id, &title, &url, DownloadKind::Movie, None, audio,
    )?;
    manager::pump(&app)?;
    Ok(id)
}

/// Enqueue a single already-resolved episode (the frontend passes the episode
/// Channel from get_xtream_series_episodes, plus the parent series channel id).
#[command]
pub async fn enqueue_episode_download<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    episode: Channel,
    series_channel_id: String,
    series_title: String,
    audio: Option<AudioChoice>,
) -> Result<String, String> {
    ensure_downloads_supported()?;
    {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        cache.upsert_channel("__downloads__", &episode).map_err(|e| e.to_string())?;
    }
    crate::remote::library_changed(&app, LibraryChange::Channels);
    let id = manager::enqueue_record(
        &app,
        &episode.id,
        &episode.name,
        &episode.url,
        DownloadKind::Episode,
        Some(Series { channel_id: &series_channel_id, title: &series_title }),
        audio,
    )?;
    manager::pump(&app)?;
    Ok(id)
}

/// Enqueue every episode in `episodes`. Used for whole-season, whole-series,
/// and "download all missing". The frontend resolves/filters the list.
#[command]
pub async fn enqueue_episodes_batch<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    episodes: Vec<Channel>,
    series_channel_id: String,
    series_title: String,
    audio: Option<AudioChoice>,
) -> Result<Vec<String>, String> {
    ensure_downloads_supported()?;
    let mut ids = Vec::new();
    for ep in episodes {
        {
            let cache = state.cache.lock().map_err(|e| e.to_string())?;
            cache.upsert_channel("__downloads__", &ep).map_err(|e| e.to_string())?;
        }
        let id = manager::enqueue_record(
            &app,
            &ep.id,
            &ep.name,
            &ep.url,
            DownloadKind::Episode,
            Some(Series { channel_id: &series_channel_id, title: &series_title }),
            audio.clone(),
        )?;
        ids.push(id);
    }
    crate::remote::library_changed(&app, LibraryChange::Channels);
    manager::pump(&app)?;
    Ok(ids)
}

/// The audio tracks a download of `url` can keep, for the user to choose from.
/// Empty when ffmpeg picks.
#[command]
pub async fn get_download_audio<R: Runtime>(
    app: AppHandle<R>,
    url: String,
) -> Result<Vec<DownloadTrack>, String> {
    ensure_downloads_supported()?;
    let manager = app.state::<DownloadManager>();
    let tracks = checks::audio_tracks(&app, &manager.checks, &url).await;
    tracks.map_err(|e| e.to_string())
}

#[command]
pub async fn list_downloads(state: State<'_, AppState>) -> Result<Vec<DownloadRecord>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache.list_downloads().map_err(|e| e.to_string())
}

/// Persist a series' full episode list so the season/episode selector works
/// offline. Called when the user downloads any episode of the series.
#[command]
pub async fn cache_series_episodes(
    state: State<'_, AppState>,
    series_channel_id: String,
    episodes: Vec<Channel>,
) -> Result<(), String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .save_series_episodes(&series_channel_id, &episodes)
        .map_err(|e| e.to_string())
}

/// Read the cached episode list for a series (empty if nothing cached).
#[command]
pub async fn get_cached_series_episodes(
    state: State<'_, AppState>,
    series_channel_id: String,
) -> Result<Vec<Channel>, String> {
    let cache = state.cache.lock().map_err(|e| e.to_string())?;
    cache
        .get_series_episodes(&series_channel_id)
        .map_err(|e| e.to_string())
}

#[command]
pub async fn stop_download<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    manager::stop_one(&app, &id)
}

/// Stop a set of active (queued + downloading) items (series or season scope).
#[command]
pub async fn stop_downloads<R: Runtime>(app: AppHandle<R>, ids: Vec<String>) -> Result<(), String> {
    for id in ids {
        manager::stop_one(&app, &id)?;
    }
    manager::pump(&app)?;
    Ok(())
}

/// Remove a completed download: delete the file and the DB row.
#[command]
pub async fn remove_download<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    manager::remove(&app, std::slice::from_ref(&id))
}

/// Remove several downloads, carrying on past any that can't be deleted. The
/// error lists those.
#[command]
pub async fn remove_downloads<R: Runtime>(app: AppHandle<R>, ids: Vec<String>) -> Result<(), String> {
    manager::remove(&app, &ids)
}

/// Keep a download even when the retention setting would delete it, or stop
/// keeping it.
#[command]
pub async fn set_download_keep<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    manager: State<'_, DownloadManager>,
    id: String,
    keep: bool,
) -> Result<(), String> {
    manager::set_keep(&state.cache, &manager.deleting, &id, keep)?;
    manager::emit_progress(&app, &id);
    Ok(())
}

#[command]
pub async fn set_download_concurrency<R: Runtime>(
    manager: State<'_, DownloadManager>,
    app: AppHandle<R>,
    n: usize,
) -> Result<(), String> {
    // Save first, so a failed write leaves the running limit unchanged.
    let n = n.max(1);
    manager::save_concurrency(&app, n)?;
    manager.set_concurrency(n);
    manager::pump(&app)?;
    Ok(())
}

#[command]
pub async fn get_download_concurrency(manager: State<'_, DownloadManager>) -> Result<usize, String> {
    Ok(manager.concurrency())
}

#[command]
pub async fn set_download_folder<R: Runtime>(
    manager: State<'_, DownloadManager>,
    app: AppHandle<R>,
    path: String,
) -> Result<(), String> {
    manager::check_folder(&path)?;
    // Save first, so a failed write doesn't switch the folder for this session only.
    manager::save_folder(&app, &path)?;
    manager.set_root(std::path::PathBuf::from(&path));
    Ok(())
}

#[command]
pub async fn get_download_folder(manager: State<'_, DownloadManager>) -> Result<String, String> {
    Ok(manager.root().to_string_lossy().to_string())
}

#[command]
pub async fn get_download_retention(
    manager: State<'_, DownloadManager>,
) -> Result<Option<u32>, String> {
    Ok(manager.retention_days())
}

/// Save how many days finished downloads are kept, or `None` for no limit,
/// then delete what's already past it. Returns how many were deleted.
#[command]
pub async fn set_download_retention<R: Runtime>(
    manager: State<'_, DownloadManager>,
    app: AppHandle<R>,
    days: Option<u32>,
) -> Result<usize, String> {
    // 0 is "never" in the app, so it mustn't reach the sweep as "delete now".
    let days = days.filter(|&d| d > 0);
    // Save first, so a failed write doesn't delete anything.
    manager::save_retention(&app, days)?;
    manager.set_retention_days(days);
    // The setting is saved, so report success even if the sweep fails. The
    // hourly check tries again.
    match retention::sweep(&app) {
        Ok(n) => Ok(n),
        Err(e) => {
            tracing::warn!("Retention check failed: {e}");
            Ok(0)
        }
    }
}

/// How many downloads a retention of `days` would delete right now, so
/// Settings can ask before changing it.
#[command]
pub async fn count_downloads_due<R: Runtime>(app: AppHandle<R>, days: Option<u32>) -> Result<usize, String> {
    retention::count_due(&app, days.filter(|&d| d > 0))
}

/// Record the live channel `channel_id` from `start_at` to `end_at`, in Unix
/// seconds, for the guide's `program` when there is one. A start that has
/// passed records from now.
#[command]
pub async fn schedule_recording<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    channel_id: String,
    start_at: i64,
    end_at: i64,
    program: Option<GuideProgram>,
) -> Result<DownloadRecord, String> {
    ensure_downloads_supported()?;
    let rec = {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        recordings::schedule(
            &cache,
            &channel_id,
            start_at,
            end_at,
            program,
            manager::now_secs(),
        )?
    };
    manager::emit_progress(&app, &rec.id);
    recordings::check_soon(&app);
    Ok(rec)
}

/// Stop a recording and keep what it recorded, or cancel one that hasn't
/// started.
#[command]
pub async fn stop_recording<R: Runtime>(app: AppHandle<R>, id: String) -> Result<(), String> {
    ensure_downloads_supported()?;
    recordings::stop(&app, &id)
}

/// Given a channel id, return the local file path if a completed download
/// exists (and the file is present on disk), else None. The frontend calls this
/// before playback and passes the local path to mpvLoad when present, so this
/// also records the play, which restarts the retention count.
#[command]
pub async fn resolve_local_download<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    channel_id: String,
) -> Result<Option<String>, String> {
    let rec = {
        let cache = state.cache.lock().map_err(|e| e.to_string())?;
        let rec = cache
            .completed_download_for_channel(&channel_id)
            .map_err(|e| e.to_string())?
            .filter(|r| r.has_local_file());
        if let Some(r) = &rec {
            cache
                .mark_download_played(&r.id, manager::now_secs())
                .map_err(|e| e.to_string())?;
        }
        rec
    };
    Ok(rec.map(|r| {
        manager::emit_progress(&app, &r.id);
        r.dest_path
    }))
}

#[cfg(test)]
mod tests;
