// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! The groups the viewer hides. A hidden group's channels stay saved, so
//! recordings, downloads and the watch history still find them. Only the
//! lists of channels leave them out.

use super::{channel_from_row, enrich_stale_series, CacheError, CacheStore, CHANNEL_COLUMNS};
use crate::models::channel::Channel;
use crate::remote::transfer::matching::DOWNLOADS_PROVIDER;
use rusqlite::{params, Result as SqlResult};
use serde::{Deserialize, Serialize};

/// One provider's group of one content type, and whether it's hidden.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderGroup {
    pub provider_id: String,
    pub content_type: String,
    pub name: String,
    /// Its channels, movies or shows. A show counts once.
    pub channel_count: usize,
    pub hidden: bool,
}

/// Whether to hide one provider's group of one content type.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupChoice {
    pub provider_id: String,
    pub content_type: String,
    pub name: String,
    pub hidden: bool,
}

/// SQL about a row of `channels`: what to leave out of a list.
pub(super) struct Hiding {
    /// Whether the row shows. A favorite does, whatever its group.
    pub shown: String,
    /// Whether the row only shows because it's a favorite.
    pub only_favorite: String,
}

impl CacheStore {
    /// How to leave out the hidden groups of the table called `channels` in
    /// the query. Without any, it costs the query nothing.
    pub(super) fn hiding(&self, channels: &str) -> Result<Hiding, CacheError> {
        let any: bool = self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM group_choices WHERE hidden = 1)",
            [],
            |row| row.get(0),
        )?;
        if !any {
            return Ok(Hiding {
                shown: "1".into(),
                only_favorite: "0".into(),
            });
        }
        // SQLite reads the hidden groups once for the whole query this way. A
        // correlated EXISTS takes six times as long on a big library.
        let group =
            format!("({channels}.group_title, {channels}.content_type, {channels}.provider_id)");
        let hidden = "(SELECT group_name, content_type, provider_id
                       FROM group_choices WHERE hidden = 1)";
        Ok(Hiding {
            shown: format!("({channels}.is_favorite = 1 OR {group} NOT IN {hidden})"),
            only_favorite: format!("({channels}.is_favorite = 1 AND {group} IN {hidden})"),
        })
    }

    /// Every provider's groups, the hidden ones too. Only a show's episodes
    /// are told apart by title, since counting every row that way is slow.
    pub fn provider_groups(&self) -> Result<Vec<ProviderGroup>, CacheError> {
        let mut stmt = self.conn.prepare(
            "SELECT c.provider_id, c.content_type, c.group_title, c.found, COALESCE(g.hidden, 0)
             FROM (SELECT provider_id, content_type, group_title,
                          CASE content_type
                            WHEN 'series' THEN COUNT(DISTINCT CASE content_type
                              WHEN 'series' THEN COALESCE(series_title, name) END)
                            ELSE COUNT(*) END AS found
                   FROM channels WHERE provider_id <> ?1
                   GROUP BY provider_id, content_type, group_title) c
             LEFT JOIN group_choices g ON g.provider_id = c.provider_id
                   AND g.content_type = c.content_type AND g.group_name = c.group_title
             ORDER BY c.provider_id, c.content_type, c.group_title",
        )?;
        let groups = stmt
            .query_map(params![DOWNLOADS_PROVIDER], |row| {
                Ok(ProviderGroup {
                    provider_id: row.get(0)?,
                    content_type: row.get(1)?,
                    name: row.get(2)?,
                    channel_count: row.get(3)?,
                    hidden: row.get(4)?,
                })
            })?
            .collect::<SqlResult<Vec<_>>>()?;
        Ok(groups)
    }

    /// Hides or shows groups, all of them or none.
    pub fn choose_groups(&self, choices: &[GroupChoice]) -> Result<(), CacheError> {
        let tx = self.conn.unchecked_transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO group_choices (provider_id, content_type, group_name, hidden)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT DO UPDATE SET hidden = excluded.hidden
                       WHERE hidden <> excluded.hidden",
            )?;
            for choice in choices {
                stmt.execute(params![
                    choice.provider_id,
                    choice.content_type,
                    choice.name,
                    choice.hidden
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// The providers whose new groups are hidden as they come.
    pub fn providers_hiding_new_groups(&self) -> Result<Vec<String>, CacheError> {
        let mut stmt = self
            .conn
            .prepare("SELECT id FROM providers WHERE hide_new_groups = 1")?;
        let ids = stmt
            .query_map([], |row| row.get(0))?
            .collect::<SqlResult<Vec<_>>>()?;
        Ok(ids)
    }

    /// Sets whether the groups a provider adds from now on are hidden. The
    /// ones it has now stay as they are.
    pub fn set_hide_new_groups(&self, provider_id: &str, hide: bool) -> Result<(), CacheError> {
        let tx = self.conn.unchecked_transaction()?;
        // A group with a choice isn't new. A provider can list one that has
        // no channels yet.
        tx.execute(
            "INSERT INTO group_choices (provider_id, content_type, group_name, hidden)
             SELECT provider_id, content_type, group_title, 0 FROM channels WHERE provider_id = ?1
             UNION
             SELECT provider_id, content_type, group_name, 0 FROM group_order WHERE provider_id = ?1
             ON CONFLICT DO NOTHING",
            params![provider_id],
        )?;
        tx.execute(
            "UPDATE providers SET hide_new_groups = ?2 WHERE id = ?1",
            params![provider_id, hide],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Hides the groups a refresh added, if the provider's new ones are
    /// hidden. It runs once the refresh has saved the order of its groups.
    pub(super) fn hide_added_groups(&self, provider_id: &str) -> Result<(), CacheError> {
        self.conn.execute(
            "INSERT INTO group_choices (provider_id, content_type, group_name, hidden)
             SELECT o.provider_id, o.content_type, o.group_name, 1
             FROM group_order o JOIN providers p ON p.id = o.provider_id
             WHERE o.provider_id = ?1 AND p.hide_new_groups = 1
             ON CONFLICT DO NOTHING",
            params![provider_id],
        )?;
        Ok(())
    }

    /// The channels a watch history entry can open, whatever their group: the
    /// channel with this id, the ones called `title`, or what the playlists
    /// have of the show called `title`. A hand-off from another device, which
    /// has other ids, goes by the title.
    pub fn history_channels(
        &self,
        content_type: &str,
        channel_id: &str,
        title: &str,
    ) -> Result<Vec<Channel>, CacheError> {
        let matches = match content_type {
            "live" => "(id = ?2 OR name = ?3 COLLATE NOCASE)",
            "movie" => "name = ?3 COLLATE NOCASE",
            // An episode saved before episodes had a show has it in its name.
            _ => {
                "(COALESCE(series_title, name) = ?3 COLLATE NOCASE
                  OR (series_title IS NULL
                      AND substr(name, 1, length(?3) + 2) = ?3 || ' S' COLLATE NOCASE))"
            }
        };
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {CHANNEL_COLUMNS} FROM channels WHERE content_type = ?1 AND {matches}
             ORDER BY name"
        ))?;
        let mut channels = stmt
            .query_map(params![content_type, channel_id, title], channel_from_row)?
            .collect::<SqlResult<Vec<_>>>()?;
        enrich_stale_series(&mut channels);
        Ok(channels)
    }
}

#[cfg(test)]
mod tests;
