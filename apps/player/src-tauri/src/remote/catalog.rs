// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Answers a controller's catalog queries from this device's cache, and
//! loads a series' episodes from its provider.
//!
//! Every answer is made of [`CatalogItem`]s, which have no field for a URL and
//! no logo that could point at a provider.

use super::target::CatalogPage;
use mvp_core::cache::store::{CacheError, CacheStore};
use mvp_core::models::channel::Channel;
use mvp_core::models::playlist::Provider;
use mvp_core::remote::catalog::{group_page, CatalogItem, CatalogQuery, ProviderSites, MAX_PAGE};
use mvp_core::remote::message::ErrorCode;
use std::sync::Mutex;

/// Answers `query` from the cache: what this device can play right now.
/// Episodes come from what [`episodes`] loaded, through [`episode_page`];
/// here they're only the ones already cached. The cache is locked only
/// while the rows are read, so a big catalog doesn't hold up the app's own
/// use of it while the rows are searched and sorted.
pub fn answer(cache: &Mutex<CacheStore>, query: CatalogQuery) -> CatalogPage {
    if let CatalogQuery::Episodes {
        series_id,
        cursor,
        limit,
    } = query
    {
        let (episodes, providers) = read(cache, |c| {
            Ok((c.get_series_episodes(&series_id)?, c.get_providers()?))
        })?;
        return episode_page(&providers, &series_id, &episodes, cursor, limit);
    }
    let (channels, providers) = read(cache, |c| Ok((c.get_all_channels()?, c.get_providers()?)))?;
    let sites = match query {
        // mutants: skip MatchArm: groups carry no logo, so the sites would only make them slower.
        CatalogQuery::Groups { .. } => ProviderSites::default(),
        _ => ProviderSites::of(&providers, &channels),
    };
    answer_from(&channels, &sites, query)
}

/// What `read` gets from the cache, with the lock held only for that.
pub(crate) fn read<T>(
    cache: &Mutex<CacheStore>,
    read: impl FnOnce(&CacheStore) -> Result<T, CacheError>,
) -> Result<T, ErrorCode> {
    let cache = cache.lock().map_err(|_| ErrorCode::Failed)?;
    read(&cache).map_err(failed)
}

/// The page of `series_id`'s `episodes` from `cursor`, the id of its first
/// episode. `providers` are this device's, for [`ProviderSites`]. Each episode names
/// its series, so a controller can find the ones around it.
pub fn episode_page(
    providers: &[Provider],
    series_id: &str,
    episodes: &[Channel],
    cursor: Option<String>,
    limit: u32,
) -> CatalogPage {
    let sites = ProviderSites::of(providers, episodes);
    let start = match cursor {
        None => 0,
        Some(id) => episodes
            .iter()
            .position(|e| e.id == id)
            .ok_or(ErrorCode::NotFound)?,
    };
    let end = (start + page_size(limit)).min(episodes.len());
    let page = episodes[start..end]
        .iter()
        .map(|c| CatalogItem {
            series_id: Some(series_id.to_owned()),
            ..CatalogItem::from_channel(c, &sites)
        })
        .collect();
    let next = episodes.get(end).map(|e| e.id.clone());
    Ok((page, next))
}

/// The episodes of `series_id`, loaded the way the series list loads them
/// when the series is opened: an Xtream series from its provider, with the
/// cached ones when that fails or finds none, anything else from the cache.
/// The provider is asked only if `may_ask` says so; otherwise the answer is
/// [`ErrorCode::RateLimited`].
pub async fn episodes(
    cache: &Mutex<CacheStore>,
    series_id: &str,
    may_ask: impl FnOnce() -> bool,
) -> Result<Vec<Channel>, ErrorCode> {
    let (series, cached) = {
        let cache = cache.lock().map_err(|_| ErrorCode::Failed)?;
        let series = cache.get_channel_by_id(series_id).map_err(failed)?;
        (
            series,
            cache.get_series_episodes(series_id).map_err(failed)?,
        )
    };
    // A downloaded series can keep its episodes after its channel went.
    let Some(series) = series else {
        return if cached.is_empty() {
            Err(ErrorCode::NotFound)
        } else {
            Ok(cached)
        };
    };
    if !series.url.starts_with("xtream://series/") {
        return Ok(cached);
    }
    if !may_ask() {
        return Err(ErrorCode::RateLimited);
    }
    match crate::commands::fetch_series_episodes(cache, series_id).await {
        Ok(loaded) if !loaded.is_empty() => Ok(loaded),
        Ok(_) => Ok(cached),
        Err(e) => {
            // The id came from the controller, so it's quoted.
            tracing::warn!("[remote] couldn't load the episodes of {series_id:?}: {e}");
            if cached.is_empty() {
                Err(ErrorCode::Failed)
            } else {
                Ok(cached)
            }
        }
    }
}

fn failed(e: CacheError) -> ErrorCode {
    tracing::warn!("[remote] catalog query failed: {e}");
    ErrorCode::Failed
}

/// A limit kept between one and a page.
fn page_size(limit: u32) -> usize {
    (limit as usize).clamp(1, MAX_PAGE)
}

/// The answer from a list of channels, in the order the cache gives them.
pub(crate) fn answer_from(
    channels: &[Channel],
    sites: &ProviderSites,
    query: CatalogQuery,
) -> CatalogPage {
    let limit = page_size;
    match query {
        CatalogQuery::Groups {
            content_type,
            cursor,
            limit: wanted,
        } => {
            let names = channels
                .iter()
                .filter(|c| c.content_type == content_type)
                .map(|c| c.group_title.as_str());
            Ok(group_page(
                names,
                &content_type,
                cursor.as_deref(),
                limit(wanted),
            ))
        }
        CatalogQuery::Items {
            content_type,
            group,
            cursor,
            limit: wanted,
        } => {
            let in_group: Vec<&Channel> = channels
                .iter()
                .filter(|c| c.content_type == content_type && c.group_title == group)
                .collect();
            let start = match cursor {
                None => 0,
                Some(id) => in_group
                    .iter()
                    .position(|c| c.id == id)
                    .ok_or(ErrorCode::NotFound)?,
            };
            let end = (start + limit(wanted)).min(in_group.len());
            let page = in_group[start..end]
                .iter()
                .map(|c| CatalogItem::from_channel(c, sites))
                .collect();
            let next = in_group.get(end).map(|c| c.id.clone());
            Ok((page, next))
        }
        CatalogQuery::Search {
            query,
            content_type,
            limit: wanted,
        } => {
            // The same match as the channel list's search box.
            let query = query.to_lowercase();
            let page = channels
                .iter()
                .filter(|c| content_type.as_ref().is_none_or(|t| c.content_type == *t))
                .filter(|c| c.name.to_lowercase().contains(&query))
                .take(limit(wanted))
                .map(|c| CatalogItem::from_channel(c, sites))
                .collect();
            Ok((page, None))
        }
        CatalogQuery::Episodes { .. } => Err(ErrorCode::Unsupported),
    }
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;
