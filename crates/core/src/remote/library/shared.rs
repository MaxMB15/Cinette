// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! The answer to [`LibraryCall::Channels`](super::LibraryCall::Channels),
//! which is kept for the next controller.
//!
//! A library can have hundreds of thousands of channels, and a TV stick has
//! little memory and a slow processor. So the rows are read without their
//! stream URLs, into one allocation each. They're packed in parts, on every
//! core. A new favorite packs only the part it's in again.

use super::{pack, unpack, Packed, MAX_UNPACKED};
use crate::models::channel::Channel;
use crate::remote::catalog::{server, ProviderSites};
use rayon::prelude::*;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::sync::Arc;

/// The start of an Xtream series' URL, which is all of it that goes out.
/// The channel list opens such a series by loading its episodes.
pub const SERIES_URL: &str = "xtream://series/";

/// How many channels are packed together.
const PART_ROWS: usize = 1_000;

/// The length that says a row has no such text.
const NO_TEXT: u32 = u32::MAX;

/// A channel with its texts in one allocation and no stream URL.
pub(crate) struct Row {
    text: Box<str>,
    /// How long each text is, in the order [`Row::new`] takes them.
    lens: [u32; 8],
    favorite: bool,
    /// Whether it only shows because it's a favorite. See [`Channel::group_hidden`].
    group_hidden: bool,
    /// Whether it's an Xtream series, which the URL says.
    series: bool,
    /// How many sources it has besides the first.
    other_sources: usize,
    season: Option<u32>,
    episode: Option<u32>,
}

impl Row {
    /// The row for a channel with this URL and these other sources. `texts`
    /// are its name, id, group, content type, logo, guide id, guide name and
    /// show.
    pub(crate) fn new(
        texts: [Option<&str>; 8],
        (favorite, group_hidden): (bool, bool),
        (season, episode): (Option<u32>, Option<u32>),
        (url, sources): (&str, &[String]),
    ) -> Self {
        Self {
            text: texts.map(Option::unwrap_or_default).concat().into(),
            lens: texts.map(|text| text.map_or(NO_TEXT, |text| text.len() as u32)),
            favorite,
            group_hidden,
            series: url.starts_with(SERIES_URL),
            other_sources: other_sources(url, sources),
            season,
            episode,
        }
    }

    fn texts(&self) -> [Option<&str>; 8] {
        let mut rest = &*self.text;
        self.lens.map(|len| {
            let (text, after) = (len != NO_TEXT).then(|| rest.split_at(len as usize))?;
            rest = after;
            Some(text)
        })
    }

    /// Its name, which is the first text and never missing.
    fn name(&self) -> &str {
        &self.text[..self.lens[0] as usize]
    }
}

impl From<&Channel> for Row {
    fn from(channel: &Channel) -> Self {
        Self::new(
            [
                Some(&channel.name),
                Some(&channel.id),
                Some(&channel.group_title),
                Some(&channel.content_type),
                channel.logo_url.as_deref(),
                channel.tvg_id.as_deref(),
                channel.tvg_name.as_deref(),
                channel.series_title.as_deref(),
            ],
            (channel.is_favorite, channel.group_hidden),
            (channel.season, channel.episode),
            (&channel.url, &channel.sources),
        )
    }
}

/// How many different URLs `sources` adds to `url`. The webview lists each
/// URL once, so a source a controller picks by its place in that list is the
/// same one here.
fn other_sources(url: &str, sources: &[String]) -> usize {
    if sources.is_empty() {
        return 0;
    }
    let others: HashSet<&str> = sources.iter().map(String::as_str).collect();
    others.len() - usize::from(others.contains(url))
}

/// A channel as a controller gets it: no stream URL but the start of an
/// Xtream series', an empty text for each other source, and a logo only if
/// it's [`ProviderSites::shareable`]. What it doesn't have is left out,
/// which any Cinette reads the same.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Shared<'a> {
    id: &'a str,
    // Right after the id, where `SharedLibrary::mark` looks for it.
    is_favorite: bool,
    name: &'a str,
    url: &'a str,
    group_title: &'a str,
    content_type: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    logo_url: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tvg_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tvg_name: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    series_title: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    season: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    episode: Option<u32>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    group_hidden: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    sources: Vec<&'a str>,
}

impl<'a> Shared<'a> {
    fn new(row: &'a Row, shareable: impl FnOnce(&'a str) -> bool) -> Self {
        let [name, id, group, kind, logo, tvg_id, tvg_name, series_title] = row.texts();
        Self {
            id: id.unwrap_or_default(),
            is_favorite: row.favorite,
            name: name.unwrap_or_default(),
            url: if row.series { SERIES_URL } else { "" },
            group_title: group.unwrap_or_default(),
            content_type: kind.unwrap_or_default(),
            logo_url: logo.filter(|logo| shareable(logo)),
            tvg_id,
            tvg_name,
            series_title,
            season: row.season,
            episode: row.episode,
            group_hidden: row.group_hidden,
            sources: vec![""; row.other_sources],
        }
    }
}

/// Every channel of a library, read from the store.
pub struct Rows {
    /// The store's library version they're from.
    pub(crate) version: u64,
    pub(crate) rows: Vec<Row>,
    pub(crate) sites: ProviderSites,
}

impl Rows {
    /// Sorts the rows as the channel list shows them and packs them.
    pub fn pack(mut self) -> SharedLibrary {
        self.rows.sort_by(|a, b| a.name().cmp(b.name()));
        let (rows, sites) = (&self.rows, &self.sites);
        let packed: Vec<Vec<u8>> = rows
            .par_chunks(PART_ROWS)
            .enumerate()
            .map(|(part, rows)| pack_rows(rows, part == 0, sites))
            .collect();
        let mut whole = part_of(b"[");
        let parts = rows
            .chunks(PART_ROWS)
            .zip(packed)
            .map(|(rows, packed)| {
                let start = whole.len();
                whole.extend(packed);
                Part {
                    first: rows[0].name().into(),
                    start,
                }
            })
            .collect();
        let end = whole.len();
        whole.extend(pack(b"]"));
        // It's kept, so without the room it grew into.
        whole.shrink_to_fit();
        let favorites = rows.iter().filter(|row| row.favorite);
        SharedLibrary {
            version: self.version,
            favorites: favorites
                .map(|row| (Shared::new(row, |_| false).id.into(), row.name().into()))
                .collect(),
            sites: self.sites,
            packed: whole.into(),
            parts,
            end,
        }
    }
}

/// Packs a few channels, such as a series' episodes, in the order they're in.
pub fn pack_channels(channels: &[Channel], sites: &ProviderSites) -> Packed {
    let rows: Vec<Row> = channels.iter().map(Row::from).collect();
    [part_of(b"["), pack_rows(&rows, true, sites), pack(b"]")]
        .concat()
        .into()
}

/// Packs some rows, each after a comma but the library's `first`.
fn pack_rows(rows: &[Row], first: bool, sites: &ProviderSites) -> Vec<u8> {
    // Whether logos on a server may go out. They're on a few servers, and
    // reading a URL takes longer than looking here.
    let mut servers: HashMap<&str, bool> = HashMap::new();
    let mut json = Vec::new();
    for (i, row) in rows.iter().enumerate() {
        if !(first && i == 0) {
            json.push(b',');
        }
        let shared = Shared::new(row, |logo| match server(logo) {
            // Without a query or a fragment, the server decides.
            Some(server) => {
                !logo.contains(['?', '#'])
                    && *servers
                        .entry(server)
                        .or_insert_with(|| sites.shareable(server))
            }
            None => sites.shareable(logo),
        });
        // Text and numbers always serialize, and writing to a Vec can't fail.
        serde_json::to_writer(&mut json, &shared).expect("writing to memory");
    }
    part_of(&json)
}

/// Deflates a part of an answer, so the parts one after another, with
/// [`pack`]'s at the end, unpack to the whole. A part never refers to the
/// ones before it, so any of them can be replaced.
fn part_of(json: &[u8]) -> Vec<u8> {
    let mut encoder = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::fast());
    encoder.write_all(json).expect("writing to memory");
    // Ends on a whole byte, with more to come.
    encoder.flush().expect("writing to memory");
    std::mem::take(encoder.get_mut())
}

/// A part of a packed library.
#[derive(Debug)]
struct Part {
    /// The name of its first channel.
    first: Box<str>,
    /// Where it starts in the packed answer. It goes on to the next one.
    start: usize,
}

/// This device's library as controllers get it.
#[derive(Debug)]
pub struct SharedLibrary {
    version: u64,
    /// The names of the favorites, by id.
    favorites: HashMap<String, String>,
    sites: ProviderSites,
    packed: Packed,
    parts: Vec<Part>,
    /// Where the last part ends.
    end: usize,
}

impl SharedLibrary {
    /// The answer to a controller's call for every channel.
    pub fn packed(&self) -> Packed {
        self.packed.clone()
    }

    /// The sites no logo may be on.
    pub fn sites(&self) -> &ProviderSites {
        &self.sites
    }

    /// Brings it up to date with the store's library `version` and its
    /// `favorites`, names by id. `false` when it has to be read again, as
    /// after anything but a favorite changed.
    pub fn update(&mut self, version: u64, favorites: HashMap<String, String>) -> bool {
        if version != self.version {
            return false;
        }
        let before = std::mem::replace(&mut self.favorites, favorites);
        let only_in = |a: &HashMap<String, String>, b: &HashMap<String, String>| {
            a.iter()
                .filter(|(id, _)| !b.contains_key(*id))
                .map(|(id, name)| (id.clone(), name.clone()))
                .collect::<Vec<_>>()
        };
        let added = only_in(&self.favorites, &before);
        let removed = only_in(&before, &self.favorites);
        // Past one for each part, reading it all again is quicker.
        added.len() + removed.len() <= self.parts.len()
            && added.iter().all(|(id, name)| self.mark(id, name, true))
            && removed.iter().all(|(id, name)| self.mark(id, name, false))
    }

    /// Packs the part with the channel `id`, called `name`, again with its
    /// new favorite mark. `false` when no part has it.
    fn mark(&mut self, id: &str, name: &str, favorite: bool) -> bool {
        // Channels can share a name, so it may be in any part from the last
        // one that starts before the name to the last one that starts at it.
        let from = self.parts.partition_point(|part| &*part.first < name);
        let to = self.parts.partition_point(|part| &*part.first <= name);
        (from.saturating_sub(1)..to).any(|part| self.mark_in(part, id, favorite))
    }

    fn mark_in(&mut self, part: usize, id: &str, favorite: bool) -> bool {
        let start = self.parts[part].start;
        let end = self.parts.get(part + 1).map_or(self.end, |next| next.start);
        let closed = [&self.packed[start..end], &pack(b"")].concat();
        let Some(json) = unpack(&closed, MAX_UNPACKED)
            .ok()
            .and_then(|json| String::from_utf8(json).ok())
        else {
            return false;
        };
        // A quote in a text is escaped, so only a channel's own id matches.
        let id = serde_json::json!(id);
        let mark = |favorite: bool| format!("{{\"id\":{id},\"isFavorite\":{favorite},");
        if !json.contains(&mark(!favorite)) {
            return false;
        }
        let marked = part_of(
            json.replacen(&mark(!favorite), &mark(favorite), 1)
                .as_bytes(),
        );
        let moved = |at: usize| at - (end - start) + marked.len();
        for next in &mut self.parts[part + 1..] {
            next.start = moved(next.start);
        }
        self.end = moved(self.end);
        let packed = Arc::make_mut(&mut self.packed);
        // It's kept, so without room to grow.
        packed.reserve_exact(marked.len().saturating_sub(end - start));
        packed.splice(start..end, marked);
        true
    }
}

#[cfg(test)]
mod tests;
