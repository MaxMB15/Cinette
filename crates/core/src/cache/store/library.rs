// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Reading the whole library for a controller. See
//! [`crate::remote::library`].

use super::groups::Hiding;
use super::{stale_series, CacheError, CacheStore};
use crate::remote::catalog::ProviderSites;
use crate::remote::library::{Row, Rows};
use rusqlite::Connection;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

/// Counts the changes to the providers, the channels and which groups are
/// hidden, as SQLite reports each changed row. It doesn't report a `DELETE`
/// without a `WHERE`, a row that `REPLACE` takes out, a table `WITHOUT ROWID`,
/// or a write by another connection. Nothing does any of those to these
/// tables. One that did would have to add to the count itself.
pub(super) fn count_changes(conn: &Connection) -> Result<Arc<AtomicU64>, CacheError> {
    let version = Arc::new(AtomicU64::new(0));
    let counted = version.clone();
    conn.update_hook(Some(move |_, _: &str, table: &str, _| {
        if matches!(table, "channels" | "providers" | "group_choices") {
            counted.fetch_add(1, Ordering::Relaxed);
        }
    }))?;
    Ok(version)
}

impl CacheStore {
    /// A number that changes whenever a provider, a channel or a hidden group
    /// does, but not for a favorite, which [`Self::favorites`] has.
    pub fn library_version(&self) -> u64 {
        self.library_version.load(Ordering::Relaxed)
    }

    /// Runs a write that only changes favorites.
    pub(super) fn only_favorites<T>(&self, write: impl FnOnce() -> T) -> T {
        let version = self.library_version();
        let written = write();
        self.library_version.store(version, Ordering::Relaxed);
        written
    }

    /// The names of the favorites, by id.
    pub fn favorites(&self) -> Result<HashMap<String, String>, CacheError> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, name FROM channels WHERE is_favorite = 1")?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Every channel this device shows, for a controller. They come in the order they're saved
    /// in: sorting them here would have SQLite write them all to a temporary
    /// file, which is slow on a TV stick.
    pub fn library_rows(&self) -> Result<Rows, CacheError> {
        let mut sites = ProviderSites::of(&self.get_providers()?, &[]);
        let Hiding {
            shown,
            only_favorite,
        } = self.hiding("channels")?;
        let mut stmt = self.conn.prepare(&format!(
            "SELECT name, id, group_title, content_type, logo_url, tvg_id, tvg_name, series_title,
                    is_favorite, season, episode, url, sources, {only_favorite}
             FROM channels WHERE {shown}"
        ))?;
        let mut found = stmt.query([])?;
        let mut rows = Vec::new();
        while let Some(row) = found.next()? {
            let text = |column: usize| -> rusqlite::Result<Option<&str>> {
                Ok(row.get_ref(column)?.as_str_or_null()?)
            };
            let mut texts: [Option<&str>; 8] = [None; 8];
            for (column, place) in texts.iter_mut().enumerate() {
                *place = text(column)?;
            }
            let (mut season, mut episode): (Option<u32>, Option<u32>) = (row.get(9)?, row.get(10)?);
            let [name, _, _, kind, ..] = texts.map(Option::unwrap_or_default);
            let parsed = stale_series(kind, name, (texts[7], season, episode));
            if let Some((show, s, e)) = &parsed {
                texts[7] = Some(show);
                (season, episode) = (Some(*s), Some(*e));
            }
            let url = text(11)?.unwrap_or_default();
            sites.add(url);
            let sources: Vec<String> = match text(12)? {
                None | Some("[]") => Vec::new(),
                Some(json) => serde_json::from_str(json).unwrap_or_default(),
            };
            for source in &sources {
                sites.add(source);
            }
            rows.push(Row::new(
                texts,
                (row.get(8)?, row.get(13)?),
                (season, episode),
                (url, &sources),
            ));
        }
        Ok(Rows {
            version: self.library_version(),
            rows,
            sites,
        })
    }
}

#[cfg(test)]
mod tests;
