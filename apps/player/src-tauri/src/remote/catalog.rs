// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Answers a controller's catalog queries from this device's cache, and
//! loads a series' episodes from its provider.
//!
//! Every item goes through [`item`], which has no field for a URL and drops
//! logos that could point at a provider.

use super::logos::{on_a_site, sites};
use super::target::CatalogPage;
use mvp_core::cache::store::{CacheError, CacheStore};
use mvp_core::models::channel::Channel;
use mvp_core::models::playlist::Provider;
use mvp_core::remote::catalog::{
    group_page, provider_host, shareable_logo, CatalogItem, CatalogQuery, MAX_PAGE,
};
use mvp_core::remote::message::ErrorCode;
use std::collections::HashSet;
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
    let hosts = match query {
        // mutants: skip MatchArm: groups carry no logo, so hosts would only make them slower.
        CatalogQuery::Groups { .. } => Vec::new(),
        _ => hosts(&providers, &channels),
    };
    answer_from(&channels, &hosts, query)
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
/// episode. `providers` are this device's, for [`hosts`]. Each episode names
/// its series, so a controller can find the ones around it.
pub fn episode_page(
    providers: &[Provider],
    series_id: &str,
    episodes: &[Channel],
    cursor: Option<String>,
    limit: u32,
) -> CatalogPage {
    let list = hosts(providers, episodes);
    let hosts = Hosts::new(&list);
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
            ..item(c, &hosts)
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

/// The hosts no logo may be on: those of this device's providers, their
/// guides, and every stream in `channels`. A provider often keeps its logos
/// next to its streams, on a host its playlist's address doesn't name.
pub(crate) fn hosts(providers: &[Provider], channels: &[Channel]) -> Vec<String> {
    let servers = providers
        .iter()
        .flat_map(|p| [Some(p.url.as_str()), p.epg_url.as_deref()])
        .flatten();
    let streams = channels
        .iter()
        .flat_map(|c| std::iter::once(c.url.as_str()).chain(c.sources.iter().map(String::as_str)));
    let mut hosts: Vec<String> = servers.chain(streams).filter_map(provider_host).collect();
    hosts.sort_unstable();
    hosts.dedup();
    hosts
}

/// The [`hosts`] no logo may be on, with their sites, which are worked out
/// once for a whole answer rather than for each logo.
pub(crate) struct Hosts<'a> {
    list: &'a [String],
    sites: HashSet<&'a str>,
}

impl<'a> Hosts<'a> {
    pub(crate) fn new(list: &'a [String]) -> Self {
        Self {
            list,
            sites: sites(list),
        }
    }

    /// Whether a logo may go to a controller. The core refuses one on one
    /// of the hosts; this also refuses one elsewhere on the same site, such
    /// as `logos.panel.example` next to `panel.example`.
    pub(crate) fn shareable(&self, logo: &str) -> bool {
        shareable_logo(logo, self.list) && !on_a_site(logo, &self.sites)
    }
}

/// `channel` as a controller sees it, with its logo only if
/// [`Hosts::shareable`].
pub(crate) fn item(channel: &Channel, hosts: &Hosts) -> CatalogItem {
    let mut item = CatalogItem::from_channel(channel, hosts.list);
    item.logo = item.logo.filter(|logo| hosts.shareable(logo));
    item
}

/// The answer from a list of channels, in the order the cache gives them.
pub(crate) fn answer_from(
    channels: &[Channel],
    hosts: &[String],
    query: CatalogQuery,
) -> CatalogPage {
    let hosts = Hosts::new(hosts);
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
                .map(|c| item(c, &hosts))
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
                .map(|c| item(c, &hosts))
                .collect();
            Ok((page, None))
        }
        CatalogQuery::Episodes { .. } => Err(ErrorCode::Unsupported),
    }
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;
