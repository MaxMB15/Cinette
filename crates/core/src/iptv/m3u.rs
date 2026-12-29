// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

use crate::models::channel::Channel;
use rayon::prelude::*;
use std::io::BufRead;
use std::path::Path;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum M3uError {
    #[error("invalid M3U format: missing #EXTM3U header")]
    MissingHeader,
    #[error("network error: {0}")]
    Network(#[source] reqwest::Error),
    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("parse error at line {line}: {message}")]
    Parse { line: usize, message: String },
}

// Playlist URLs often carry the login, so it is dropped before the error can
// reach a log or the UI.
impl From<reqwest::Error> for M3uError {
    fn from(e: reqwest::Error) -> Self {
        Self::Network(e.without_url())
    }
}

/// Parse an M3U playlist from an in-memory string.
/// Good for small/medium playlists. For large files use `parse_m3u_file`.
pub fn parse_m3u(content: &str) -> Result<Vec<Channel>, M3uError> {
    let content = strip_bom(content.trim_start());
    if !content.starts_with("#EXTM3U") {
        return Err(M3uError::MissingHeader);
    }
    // The lines are slices of `content`, so none of them is copied.
    Ok(channels_from_blocks(&pair_blocks(content.lines())))
}

/// Parse an M3U file from disk using a memory-mapped view of the file.
/// The OS maps the file into memory instead of copying it, and each line is a
/// slice of the map.
pub fn parse_m3u_file(path: &Path) -> Result<Vec<Channel>, M3uError> {
    let file = std::fs::File::open(path)?;
    // SAFETY: the file is read-only and not modified while the map is live.
    let mmap = unsafe { memmap2::Mmap::map(&file)? };
    parse_m3u_bytes(&mmap)
}

/// Parse M3U from a byte slice, such as a memory-mapped file.
fn parse_m3u_bytes(bytes: &[u8]) -> Result<Vec<Channel>, M3uError> {
    let content = std::str::from_utf8(bytes).map_err(|e| M3uError::Parse {
        // Line numbers in errors count from 1, as the reader's do.
        line: line_number_at(bytes, e.valid_up_to()),
        message: format!("UTF-8 decode error: {e}"),
    })?;
    parse_m3u(content)
}

/// The line, counting from 1, that holds the byte at `offset`.
fn line_number_at(bytes: &[u8], offset: usize) -> usize {
    bytes[..offset].iter().filter(|&&b| b == b'\n').count() + 1
}

/// Stream-parse M3U from any `BufRead` source. Collects EXTINF+URL pairs
/// line-by-line, then parses them in parallel with rayon.
pub fn parse_m3u_reader<R: BufRead>(reader: R) -> Result<Vec<Channel>, M3uError> {
    // Line numbers in errors count from 1.
    let read_error = |index: usize, e: std::io::Error| M3uError::Parse {
        line: index + 1,
        message: e.to_string(),
    };
    let mut lines = reader.lines().enumerate();

    let (_, first_line) = lines.next().ok_or(M3uError::MissingHeader)?;
    let first_line = first_line.map_err(|e| read_error(0, e))?;
    if !strip_bom(first_line.trim()).starts_with("#EXTM3U") {
        return Err(M3uError::MissingHeader);
    }

    // Reading stops at the first line that fails, and that line's error is
    // returned instead of the channels.
    let mut failed = None;
    let lines = lines.map_while(|(index, line)| match line {
        Ok(line) => Some(line),
        Err(e) => {
            failed = Some(read_error(index, e));
            None
        }
    });
    let blocks = pair_blocks(lines);
    match failed {
        Some(err) => Err(err),
        None => Ok(channels_from_blocks(&blocks)),
    }
}

/// Extract the EPG URL from the #EXTM3U header line.
/// Looks for `x-tvg-url="..."` or `url-tvg="..."` attributes.
pub fn extract_epg_url(content: &str) -> Option<String> {
    let header_line = content
        .lines()
        .find(|l| l.trim_start_matches('\u{feff}').starts_with("#EXTM3U"))?;
    extract_attr(header_line, "x-tvg-url")
        .or_else(|| extract_attr(header_line, "url-tvg"))
        .filter(|s| !s.is_empty())
}

/// A parsed M3U playlist containing channels and an optional EPG URL extracted from the header.
#[derive(Debug)]
pub struct M3uPlaylist {
    pub channels: Vec<Channel>,
    pub epg_url: Option<String>,
}

/// Fetch an M3U playlist from a URL, parse channels, and extract the EPG URL from the header.
///
/// The download goes to a temp file instead of memory, because playlists can be
/// over 100 MB.
pub async fn fetch_and_parse_m3u_with_epg(url: &str) -> Result<M3uPlaylist, M3uError> {
    fetch_playlist(crate::http::download_client(), url).await
}

async fn fetch_playlist(client: &reqwest::Client, url: &str) -> Result<M3uPlaylist, M3uError> {
    use tokio::io::AsyncWriteExt;

    let mut response = client.get(url).send().await?.error_for_status()?;

    let download = TempDownload::new();
    let mut file = tokio::fs::File::create(&download.0)
        .await
        .map_err(M3uError::Io)?;
    while let Some(chunk) = response.chunk().await? {
        file.write_all(&chunk).await.map_err(M3uError::Io)?;
    }
    file.flush().await.map_err(M3uError::Io)?;
    drop(file);

    let path = download.0.clone();
    tokio::task::spawn_blocking(move || {
        // The EPG URL is on the header line, so only that line is read for it.
        let mut first_line = String::new();
        std::io::BufReader::new(std::fs::File::open(&path)?).read_line(&mut first_line)?;
        let epg_url = extract_epg_url(&first_line);
        let channels = parse_m3u_file(&path)?;
        Ok(M3uPlaylist { channels, epg_url })
    })
    .await
    .map_err(|e| M3uError::Parse {
        line: 0,
        message: format!("task join error: {e}"),
    })?
}

/// A temp file for one playlist download, deleted when it goes out of scope so
/// a failed download doesn't leave it behind.
///
/// Each download gets its own name, because the app refreshes several
/// providers at once.
struct TempDownload(std::path::PathBuf);

impl TempDownload {
    fn new() -> Self {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Self(std::env::temp_dir().join(format!("mvp_m3u_{}_{n}.tmp", std::process::id())))
    }
}

impl Drop for TempDownload {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Strip UTF-8 BOM if present (common in Windows-created M3U files).
fn strip_bom(s: &str) -> &str {
    s.strip_prefix('\u{FEFF}').unwrap_or(s)
}

/// Pairs each `#EXTINF` line with the link that follows it. Lines such as
/// `#EXTVLCOPT`, `#EXTGRP` and `#KODIPROP` can sit between the two, so an
/// `#EXTINF` waits for the next line that isn't blank or a `#` line. A second
/// `#EXTINF:` before any link replaces the first, so an entry with no link is
/// dropped rather than taking the next entry's link. A link with no `#EXTINF:`
/// before it is skipped. The lines come back as given, untrimmed.
fn pair_blocks<T: AsRef<str>>(lines: impl IntoIterator<Item = T>) -> Vec<(T, T)> {
    let mut blocks = Vec::new();
    let mut extinf = None;
    for line in lines {
        let text = line.as_ref().trim();
        if text.starts_with("#EXTINF:") {
            extinf = Some(line);
        } else if !text.is_empty()
            && !text.starts_with('#')
            && let Some(extinf) = extinf.take()
        {
            blocks.push((extinf, line));
        }
    }
    blocks
}

/// Parses the `#EXTINF` and link pairs into channels in parallel. Then it
/// drops repeats and groups the links of each movie and episode.
fn channels_from_blocks<T: AsRef<str> + Sync>(blocks: &[(T, T)]) -> Vec<Channel> {
    let channels: Vec<Channel> = blocks
        .par_iter()
        .enumerate()
        .filter_map(|(idx, (extinf, url))| {
            parse_extinf_block(idx, extinf.as_ref().trim(), url.as_ref().trim())
        })
        .collect();

    // Playlists often list the same stream in more than one group, such as a
    // country's movie group and a server group. Only the first listing of each
    // name and link stays.
    let mut seen = std::collections::HashSet::<(String, String)>::new();
    let channels: Vec<Channel> = channels
        .into_iter()
        .filter(|ch| seen.insert((ch.name.clone(), ch.url.clone())))
        .collect();

    // Movies with the same title become one entry, and the other links become
    // its sources.
    let channels = group_movie_sources(channels);
    // Episodes with the same show, season and episode are grouped the same way.
    group_series_episodes(channels)
}

fn parse_extinf_block(index: usize, extinf: &str, url: &str) -> Option<Channel> {
    let after_extinf = extinf.strip_prefix("#EXTINF:")?;

    // The title follows the first comma outside a quoted value. A value runs
    // to the next quote, as in `extract_attr`, so commas in the title and in
    // values like tvg-name="A, B" stay where they are.
    let mut quoted = false;
    let comma_pos = after_extinf.bytes().position(|b| {
        if b == b'"' {
            quoted = !quoted;
        }
        b == b',' && !quoted
    })?;
    let attrs_part = &after_extinf[..comma_pos];
    let name = after_extinf[comma_pos + 1..].trim().to_string();

    let tvg_id = extract_attr(attrs_part, "tvg-id");
    let tvg_name = extract_attr(attrs_part, "tvg-name");
    let logo_url = extract_attr(attrs_part, "tvg-logo");
    let group_title = extract_attr(attrs_part, "group-title").unwrap_or_default();

    let content_type = extract_attr(attrs_part, "tvg-type")
        .and_then(|t| content_type_from_attr(&t))
        .map(str::to_string)
        .unwrap_or_else(|| classify_url(url, tvg_name.as_deref().unwrap_or(&name)));

    let (series_title, season, episode) = if content_type == "series" {
        match parse_series_name(&name) {
            Some((title, s, e)) => (Some(title), Some(s), Some(e)),
            None => (None, None, None),
        }
    } else {
        (None, None, None)
    };

    Some(Channel {
        id: format!("ch-{index}"),
        name,
        url: url.to_string(),
        logo_url,
        group_title,
        tvg_id,
        tvg_name,
        is_favorite: false,
        content_type,
        sources: Vec::new(),
        series_title,
        season,
        episode,
        group_hidden: false,
    })
}

/// Read a `tvg-type` attribute, which some playlists use to mark movies and
/// series whose URLs don't say so. It only ever marks a movie or a series.
/// `live` and unknown values fall back to the URL, so a provider export that
/// tags every entry `live` still files `/movie/` and `/series/` URLs as VOD.
fn content_type_from_attr(value: &str) -> Option<&'static str> {
    match value.to_ascii_lowercase().as_str() {
        "movie" | "movies" | "vod" => Some("movie"),
        "series" => Some("series"),
        _ => None,
    }
}

/// Classify a channel by URL path and tvg-name. URL path segments (/series/, /movie/) are
/// definitive; tvg-name SxxExx pattern is checked before .ts extension because many IPTV
/// providers serve series episodes as .ts streams.
fn classify_url(url: &str, tvg_name: &str) -> String {
    if url.contains("/series/") {
        return "series".to_string();
    }
    if url.contains("/movie/") {
        return "movie".to_string();
    }
    // Check tvg-name before .ts extension: series episodes are commonly served as .ts streams
    if has_episode_code(tvg_name) {
        return "series".to_string();
    }
    let path = url.split('?').next().unwrap_or(url);
    if path.ends_with(".ts") {
        return "live".to_string();
    }
    "live".to_string()
}

/// Returns true if `name` contains a season/episode code like S01E01.
fn has_episode_code(name: &str) -> bool {
    let b = name.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'S' || b[i] == b's' {
            let mut j = i + 1;
            while j < b.len() && b[j].is_ascii_digit() { j += 1; }
            if j > i + 1 && j < b.len() && (b[j] == b'E' || b[j] == b'e') {
                let k = j + 1;
                let mut l = k;
                while l < b.len() && b[l].is_ascii_digit() { l += 1; }
                if l > k { return true; }
            }
        }
        i += 1;
    }
    false
}

fn extract_attr(s: &str, key: &str) -> Option<String> {
    let pattern = format!("{key}=\"");
    let start = s.find(&pattern)? + pattern.len();
    let end = s[start..].find('"')? + start;
    let val = s[start..end].trim().to_string();
    if val.is_empty() {
        None
    } else {
        Some(val)
    }
}

/// Parse a series episode name into (show_title, season, episode).
/// Recognises patterns like "Breaking Bad S03E07 Say My Name".
/// Returns None if no SxxExx code is found.
pub fn parse_series_name(name: &str) -> Option<(String, u32, u32)> {
    let b = name.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'S' || b[i] == b's' {
            let s_pos = i;
            let mut j = i + 1;
            let mut season: u32 = 0;
            let mut digit_count = 0usize;
            while j < b.len() && b[j].is_ascii_digit() {
                // More than three digits isn't a season, so saturating is enough.
                season = season.saturating_mul(10).saturating_add((b[j] - b'0') as u32);
                digit_count += 1;
                j += 1;
            }
            if (1..=3).contains(&digit_count) && j < b.len() && (b[j] == b'E' || b[j] == b'e') {
                let mut k = j + 1;
                // None once the number no longer fits.
                let mut episode = Some(0u32);
                let mut ep_digits = 0usize;
                while k < b.len() && b[k].is_ascii_digit() {
                    episode = episode
                        .and_then(|e| e.checked_mul(10)?.checked_add((b[k] - b'0') as u32));
                    ep_digits += 1;
                    k += 1;
                }
                if ep_digits >= 1 && let Some(episode) = episode {
                    let title = name[..s_pos].trim().to_string();
                    if !title.is_empty() {
                        return Some((title, season, episode));
                    }
                }
            }
        }
        i += 1;
    }
    None
}

/// Group series with the same (series_title, season, episode) under a single Channel entry.
/// Duplicate episode URLs are merged into `sources`. Episodes without parsed metadata pass through.
fn group_series_episodes(channels: Vec<Channel>) -> Vec<Channel> {
    let mut result: Vec<Channel> = Vec::new();
    let mut ep_to_idx: std::collections::HashMap<(String, u32, u32), usize> =
        std::collections::HashMap::new();

    for ch in channels {
        if ch.content_type != "series" {
            result.push(ch);
            continue;
        }
        match (&ch.series_title, ch.season, ch.episode) {
            (Some(title), Some(season), Some(episode)) => {
                let key = (title.to_lowercase(), season, episode);
                if let Some(&idx) = ep_to_idx.get(&key) {
                    result[idx].sources.push(ch.url);
                } else {
                    let idx = result.len();
                    ep_to_idx.insert(key, idx);
                    result.push(ch);
                }
            }
            _ => result.push(ch),
        }
    }
    result
}

/// Group movies with the same title (case-insensitive) under a single Channel entry.
/// The first occurrence keeps its URL as primary; subsequent occurrences with the same
/// name have their URLs appended to `sources`. Non-movie channels pass through unchanged.
fn group_movie_sources(channels: Vec<Channel>) -> Vec<Channel> {
    let mut result: Vec<Channel> = Vec::new();
    let mut movie_name_to_idx: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();

    for ch in channels {
        if ch.content_type != "movie" {
            result.push(ch);
            continue;
        }
        let key = ch.name.to_lowercase();
        if let Some(&idx) = movie_name_to_idx.get(&key) {
            result[idx].sources.push(ch.url);
        } else {
            let idx = result.len();
            movie_name_to_idx.insert(key, idx);
            result.push(ch);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::test_server;
    use std::io::BufReader;

    #[test]
    fn http_errors_leave_out_the_playlist_url() {
        let err = M3uError::from(crate::http::error_with_url(
            "unix:/get.php?username=u&password=SECRET&type=m3u_plus",
        ));
        test_server::assert_hides(&err, "SECRET");
    }

    #[tokio::test]
    async fn playlists_downloaded_at_once_stay_apart() {
        let first = test_server::serve_once(
            "200 OK",
            "#EXTM3U x-tvg-url=\"http://one.test/epg.xml\"\n#EXTINF:-1,One\nhttp://one.test/1\n",
        );
        let second = test_server::serve_once(
            "200 OK",
            "#EXTM3U x-tvg-url=\"http://two.test/epg.xml\"\n#EXTINF:-1,Two\nhttp://two.test/2\n",
        );
        let client = test_server::client();
        let (first, second) = tokio::join!(
            fetch_playlist(&client, &first),
            fetch_playlist(&client, &second)
        );
        let (first, second) = (first.unwrap(), second.unwrap());
        assert_eq!(first.channels[0].name, "One");
        assert_eq!(first.epg_url.as_deref(), Some("http://one.test/epg.xml"));
        assert_eq!(second.channels[0].name, "Two");
        assert_eq!(second.epg_url.as_deref(), Some("http://two.test/epg.xml"));
    }

    #[test]
    fn a_downloaded_playlist_is_deleted_afterwards() {
        let download = TempDownload::new();
        std::fs::write(&download.0, "#EXTM3U").unwrap();
        let path = download.0.clone();
        assert_ne!(path, TempDownload::new().0);
        drop(download);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn an_error_status_is_a_network_error() {
        let url = test_server::serve_once("404 Not Found", "#EXTM3U");
        let result = fetch_playlist(&test_server::client(), &url).await;
        assert!(matches!(result, Err(M3uError::Network(_))), "{result:?}");
    }

    #[test]
    fn test_parse_basic_m3u() {
        let content = r#"#EXTM3U
#EXTINF:-1 tvg-id="ch1" tvg-name="Channel 1" tvg-logo="http://logo.png" group-title="News",Channel 1
http://stream.example.com/ch1
#EXTINF:-1 tvg-id="ch2" group-title="Sports",Channel 2
http://stream.example.com/ch2
"#;
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels.len(), 2);
        assert_eq!(channels[0].name, "Channel 1");
        assert_eq!(channels[0].group_title, "News");
        assert_eq!(channels[0].logo_url, Some("http://logo.png".into()));
        assert_eq!(channels[1].name, "Channel 2");
        assert_eq!(channels[1].group_title, "Sports");
    }

    #[test]
    fn test_parse_with_bom() {
        let content = "\u{FEFF}#EXTM3U\n#EXTINF:-1 group-title=\"Test\",BOM Channel\nhttp://bom.com\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels.len(), 1);
        assert_eq!(channels[0].name, "BOM Channel");
    }

    #[test]
    fn test_parse_via_reader() {
        let content = "#EXTM3U\n#EXTINF:-1 group-title=\"Test\",Channel A\nhttp://a.com\n";
        let reader = BufReader::new(content.as_bytes());
        let channels = parse_m3u_reader(reader).unwrap();
        assert_eq!(channels.len(), 1);
        assert_eq!(channels[0].name, "Channel A");
    }

    #[test]
    fn test_reader_with_bom() {
        let content = "\u{FEFF}#EXTM3U\n#EXTINF:-1 group-title=\"Test\",BOM Reader\nhttp://b.com\n";
        let reader = BufReader::new(content.as_bytes());
        let channels = parse_m3u_reader(reader).unwrap();
        assert_eq!(channels.len(), 1);
    }

    #[test]
    fn test_missing_header() {
        let content = "#EXTINF:-1,Channel\nhttp://url";
        assert!(parse_m3u(content).is_err());
    }

    #[test]
    fn test_empty_playlist() {
        let content = "#EXTM3U\n";
        let channels = parse_m3u(content).unwrap();
        assert!(channels.is_empty());
    }

    // --- Edge cases ---

    #[test]
    fn test_extinf_without_comma_is_skipped() {
        // EXTINF with no comma → parse_extinf_block returns None → channel silently dropped
        let content = "#EXTM3U\n#EXTINF:-1 group-title=\"Test\"\nhttp://url.com\n";
        let channels = parse_m3u(content).unwrap();
        assert!(channels.is_empty());
    }

    #[test]
    fn test_empty_tvg_attrs_return_none() {
        // extract_attr returns None when the attribute value is an empty string
        let content = "#EXTM3U\n#EXTINF:-1 tvg-id=\"\" tvg-name=\"\" tvg-logo=\"\" group-title=\"News\",Channel\nhttp://url.com\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels.len(), 1);
        assert!(channels[0].tvg_id.is_none(), "empty tvg-id should be None");
        assert!(channels[0].tvg_name.is_none(), "empty tvg-name should be None");
        assert!(channels[0].logo_url.is_none(), "empty tvg-logo should be None");
    }

    #[test]
    fn test_channel_name_whitespace_trimmed() {
        let content = "#EXTM3U\n#EXTINF:-1 group-title=\"Test\",  Padded Name  \nhttp://url.com\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels[0].name, "Padded Name");
    }

    #[test]
    fn test_no_group_title_defaults_to_empty_string() {
        let content = "#EXTM3U\n#EXTINF:-1,No Group Channel\nhttp://url.com\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels.len(), 1);
        assert_eq!(channels[0].group_title, "");
    }

    #[test]
    fn test_crlf_line_endings() {
        let content = "#EXTM3U\r\n#EXTINF:-1 group-title=\"Test\",CRLF Channel\r\nhttp://crlf.com\r\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels.len(), 1);
        assert_eq!(channels[0].name, "CRLF Channel");
    }

    #[test]
    fn test_multiple_channels_have_unique_ids() {
        let content = "#EXTM3U\n\
            #EXTINF:-1 group-title=\"News\",BBC\nhttp://bbc.com\n\
            #EXTINF:-1 group-title=\"Sports\",ESPN\nhttp://espn.com\n\
            #EXTINF:-1 group-title=\"Movies\",HBO\nhttp://hbo.com\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels.len(), 3);
        let ids: std::collections::HashSet<&str> =
            channels.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids.len(), 3, "each channel must have a unique id");
    }

    #[test]
    fn test_header_only_whitespace_variants() {
        // Just the header with trailing whitespace / blank lines
        let content = "#EXTM3U   \n\n\n";
        let channels = parse_m3u(content).unwrap();
        assert!(channels.is_empty());
    }

    #[test]
    fn test_logo_url_parsed() {
        let content = "#EXTM3U\n#EXTINF:-1 tvg-logo=\"http://logo.example.com/ch.png\" group-title=\"G\",Ch\nhttp://stream\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(
            channels[0].logo_url.as_deref(),
            Some("http://logo.example.com/ch.png")
        );
    }

    #[test]
    fn test_group_title_with_special_chars() {
        let content = "#EXTM3U\n#EXTINF:-1 group-title=\"News & Sports / 24h\",Channel\nhttp://url\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels[0].group_title, "News & Sports / 24h");
    }

    #[test]
    fn a_title_keeps_its_commas() {
        // Cut at the last comma, both titles read "AC-3 5.1", and the second
        // film became a source of the first.
        let content = "#EXTM3U\n\
            #EXTINF:-1 group-title=\"Cinette test\",Test 3 · MKV, AC-3 5.1\n\
            http://a.test/movie/test03.mkv\n\
            #EXTINF:-1 group-title=\"Cinette test\",Test 4 · MP4, AC-3 5.1\n\
            http://a.test/movie/test04.mp4\n\
            #EXTINF:-1,Say \"Hi\", Bob\nhttp://a.test/live/1.ts\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(
            names_and_links(&channels),
            [
                ("Test 3 · MKV, AC-3 5.1", "http://a.test/movie/test03.mkv"),
                ("Test 4 · MP4, AC-3 5.1", "http://a.test/movie/test04.mp4"),
                ("Say \"Hi\", Bob", "http://a.test/live/1.ts"),
            ]
        );
        assert_eq!(channels[0].group_title, "Cinette test");
        assert!(channels[0].sources.is_empty());
    }

    #[test]
    fn a_comma_in_a_quoted_attribute_does_not_end_the_attributes() {
        let content = "#EXTM3U\n\
            #EXTINF:-1 tvg-name=\"Movie, The\" group-title=\"Films, Classic\",Movie, The (1999)\n\
            http://a.test/1.mkv\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels.len(), 1, "{channels:?}");
        assert_eq!(channels[0].name, "Movie, The (1999)");
        assert_eq!(channels[0].tvg_name.as_deref(), Some("Movie, The"));
        assert_eq!(channels[0].group_title, "Films, Classic");
    }

    // --- classify_url / series classification ---

    #[test]
    fn test_series_via_url_path() {
        assert_eq!(classify_url("http://host/series/token/ep.ts", "anything"), "series");
    }

    #[test]
    fn test_movie_via_url_path() {
        assert_eq!(classify_url("http://host/movie/token/film.mp4", "anything"), "movie");
    }

    #[test]
    fn test_series_with_ts_url_classified_by_tvg_name() {
        // Provider serves series as .ts streams — tvg-name must win over .ts extension
        assert_eq!(
            classify_url("http://host/stream/12345.ts", "Suits S07E01"),
            "series"
        );
    }

    #[test]
    fn test_plain_ts_url_without_episode_code_is_live() {
        assert_eq!(classify_url("http://host/ch1.ts", "BBC News HD"), "live");
    }

    #[test]
    fn test_tvg_type_marks_movies_and_series() {
        let content = "#EXTM3U\n\
            #EXTINF:-1 tvg-type=\"movie\",Sintel\n\
            https://cdn.example.com/films/sintel.mkv\n\
            #EXTINF:-1 tvg-type=\"Series\",Open Movies S01E02 Sintel\n\
            https://cdn.example.com/films/sintel-ep.mkv\n\
            #EXTINF:-1 tvg-type=\"live\",News\n\
            http://host/live/news.m3u8\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels[0].content_type, "movie");
        assert_eq!(channels[1].content_type, "series");
        assert_eq!(channels[1].series_title.as_deref(), Some("Open Movies"));
        assert_eq!(channels[1].episode, Some(2));
        assert_eq!(channels[2].content_type, "live");
    }

    #[test]
    fn test_tvg_type_live_does_not_beat_vod_urls() {
        let content = "#EXTM3U\n\
            #EXTINF:-1 tvg-type=\"live\",Film\n\
            http://host/movie/1.mp4\n\
            #EXTINF:-1 tvg-type=\"live\",Show S01E02\n\
            http://host/series/2.mkv\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels[0].content_type, "movie");
        assert_eq!(channels[1].content_type, "series");
    }

    #[test]
    fn test_unknown_tvg_type_falls_back_to_url() {
        let content = "#EXTM3U\n#EXTINF:-1 tvg-type=\"radio\",Film\nhttp://host/movie/film.mp4\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels[0].content_type, "movie");
    }

    #[test]
    fn test_series_full_m3u_suits_format() {
        // Simulate the real-world M3U format: tvg-name with SxxExx, .ts URL
        let content = "#EXTM3U\n\
            #EXTINF:-1 tvg-name=\"Suits S07E01\" group-title=\"Server 4\",Suits S07E01\n\
            http://provider.example.com/stream/Suits_S07E01.ts\n\
            #EXTINF:-1 tvg-name=\"Suits S07E02\" group-title=\"Server 4\",Suits S07E02\n\
            http://provider.example.com/stream/Suits_S07E02.ts\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels.len(), 2);
        assert_eq!(channels[0].content_type, "series");
        assert_eq!(channels[0].series_title.as_deref(), Some("Suits"));
        assert_eq!(channels[0].season, Some(7));
        assert_eq!(channels[0].episode, Some(1));
        assert_eq!(channels[1].content_type, "series");
        assert_eq!(channels[1].series_title.as_deref(), Some("Suits"));
        assert_eq!(channels[1].season, Some(7));
        assert_eq!(channels[1].episode, Some(2));
    }

    #[test]
    fn test_series_mp4_via_series_url_path() {
        // Provider serves series as .mp4 via /series/ URL path
        let content = "#EXTM3U\n\
            #EXTINF:-1 tvg-name=\"Suits LA S01E10\" tvg-logo=\"http://provider.example.com/logo.jpg\" group-title=\"Server 2\",Suits LA S01E10\n\
            http://provider.example.com:80/series/user/pass/3184091.mp4\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels.len(), 1);
        assert_eq!(channels[0].content_type, "series");
        assert_eq!(channels[0].series_title.as_deref(), Some("Suits LA"));
        assert_eq!(channels[0].season, Some(1));
        assert_eq!(channels[0].episode, Some(10));
    }

    #[test]
    fn test_parse_series_name_basic() {
        assert_eq!(
            parse_series_name("Suits LA S01E10"),
            Some(("Suits LA".to_string(), 1, 10))
        );
    }

    #[test]
    fn test_parse_series_name_with_trailing_text() {
        assert_eq!(
            parse_series_name("Breaking Bad S03E07 Say My Name"),
            Some(("Breaking Bad".to_string(), 3, 7))
        );
    }

    #[test]
    fn test_parse_series_name_no_match() {
        assert_eq!(parse_series_name("BBC News HD"), None);
    }

    #[test]
    fn test_extract_epg_url_from_x_tvg_url() {
        let content = "#EXTM3U x-tvg-url=\"http://example.com/epg.xml\"\n#EXTINF:-1,Channel\nhttp://url.com\n";
        assert_eq!(extract_epg_url(content), Some("http://example.com/epg.xml".to_string()));
    }

    #[test]
    fn test_extract_epg_url_from_url_tvg() {
        let content = "#EXTM3U url-tvg=\"http://alt.com/guide.xml\"\n#EXTINF:-1,Channel\nhttp://url.com\n";
        assert_eq!(extract_epg_url(content), Some("http://alt.com/guide.xml".to_string()));
    }

    #[test]
    fn test_extract_epg_url_missing_returns_none() {
        let content = "#EXTM3U\n#EXTINF:-1,Channel\nhttp://url.com\n";
        assert_eq!(extract_epg_url(content), None);
    }

    #[test]
    fn test_extract_epg_url_empty_attr_returns_none() {
        let content = "#EXTM3U x-tvg-url=\"\"\n#EXTINF:-1,Channel\nhttp://url.com\n";
        assert_eq!(extract_epg_url(content), None);
    }

    #[test]
    fn test_extract_epg_url_with_bom_header() {
        let content = "\u{FEFF}#EXTM3U x-tvg-url=\"http://bom.com/epg.xml\"\n#EXTINF:-1,Channel\nhttp://url.com\n";
        assert_eq!(extract_epg_url(content), Some("http://bom.com/epg.xml".to_string()));
    }

    // --- Malformed playlists ---

    /// Parses `bytes` from a file, the way a downloaded playlist is read.
    fn parse_file(bytes: &[u8]) -> Result<Vec<Channel>, M3uError> {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(), bytes).unwrap();
        parse_m3u_file(file.path())
    }

    /// A playlist saved as Latin-1 instead of UTF-8, as some older tools do.
    const LATIN1_PLAYLIST: &[u8] = b"#EXTM3U\n#EXTINF:-1,Caf\xe9 TV\nhttp://a.test/1\n";

    #[test]
    fn a_playlist_file_that_is_not_utf8_is_a_parse_error() {
        let result = parse_file(LATIN1_PLAYLIST);
        assert!(
            matches!(&result, Err(M3uError::Parse { message, .. }) if message.contains("UTF-8")),
            "{result:?}"
        );
    }

    #[test]
    fn a_playlist_file_without_a_header_is_rejected() {
        for content in [
            "",
            "#EXTINF:-1,One\nhttp://a.test/1\n",
            "<html>Account expired</html>",
        ] {
            let result = parse_file(content.as_bytes());
            assert!(
                matches!(result, Err(M3uError::MissingHeader)),
                "{content:?}: {result:?}"
            );
        }
    }

    #[test]
    fn a_stream_without_a_header_line_is_rejected() {
        for content in ["", "#EXTINF:-1,One\nhttp://a.test/1\n"] {
            let result = parse_m3u_reader(content.as_bytes());
            assert!(
                matches!(result, Err(M3uError::MissingHeader)),
                "{content:?}: {result:?}"
            );
        }
    }

    #[test]
    fn a_playlist_that_is_not_utf8_is_a_parse_error_on_that_line() {
        let header: &[u8] = b"#EXTM3U \xff\n#EXTINF:-1,One\nhttp://a.test/1\n";
        for (bytes, bad_line) in [(header, 1), (LATIN1_PLAYLIST, 2)] {
            for result in [parse_m3u_reader(bytes), parse_file(bytes)] {
                assert!(
                    matches!(result, Err(M3uError::Parse { line, .. }) if line == bad_line),
                    "{result:?}"
                );
            }
        }
    }

    /// Parses `content` as a string, as a file and as a stream.
    fn parse_every_way(content: &str) -> [Vec<Channel>; 3] {
        [
            parse_m3u(content).unwrap(),
            parse_file(content.as_bytes()).unwrap(),
            parse_m3u_reader(content.as_bytes()).unwrap(),
        ]
    }

    /// Each channel's name and link, in order.
    fn names_and_links(channels: &[Channel]) -> Vec<(&str, &str)> {
        channels
            .iter()
            .map(|ch| (ch.name.as_str(), ch.url.as_str()))
            .collect()
    }

    #[test]
    fn an_entry_without_a_link_is_dropped_by_every_parser() {
        // A broken entry must not take the next entry's link, even across
        // option lines.
        let content = "#EXTM3U\n\
            #EXTINF:-1,No Link\n\
            #EXTVLCOPT:http-user-agent=Player\n\
            #EXTINF:-1,One\nhttp://a.test/1\n\
            #EXTINF:-1,Last";
        for channels in parse_every_way(content) {
            assert_eq!(names_and_links(&channels), [("One", "http://a.test/1")]);
        }
    }

    #[test]
    fn lines_between_an_entry_and_its_link_keep_the_entry() {
        // Players read these lines as options for the link that follows.
        let content = "#EXTM3U\n\
            #EXTINF:-1 group-title=\"News\",One\n\
            #EXTVLCOPT:http-user-agent=Player\n\
            #EXTVLCOPT:http-referrer=http://a.test/\n\
            http://a.test/1\n\
            #EXTINF:-1,Two\n\
            #EXTGRP:Sports\n\
            \n\
            #KODIPROP:inputstream=inputstream.adaptive\n\
            http://a.test/2\n";
        for channels in parse_every_way(content) {
            let entries: Vec<_> = channels
                .iter()
                .map(|ch| (ch.id.as_str(), ch.name.as_str(), ch.url.as_str()))
                .collect();
            assert_eq!(
                entries,
                [
                    ("ch-0", "One", "http://a.test/1"),
                    ("ch-1", "Two", "http://a.test/2")
                ]
            );
            assert_eq!(channels[0].group_title, "News");
        }
    }

    #[test]
    fn a_link_with_no_entry_before_it_is_skipped_by_every_parser() {
        let content = "#EXTM3U\n\
            http://a.test/stray\n\
            #EXTINF:-1,One\nhttp://a.test/1\n\
            http://a.test/second-link\n";
        for channels in parse_every_way(content) {
            assert_eq!(names_and_links(&channels), [("One", "http://a.test/1")]);
        }
    }

    #[tokio::test]
    async fn a_reply_that_is_not_a_playlist_is_rejected() {
        for body in ["", "<html><body>Account expired</body></html>"] {
            let url = test_server::serve_once("200 OK", body);
            let result = fetch_playlist(&test_server::client(), &url).await;
            assert!(
                matches!(result, Err(M3uError::MissingHeader)),
                "{body:?}: {result:?}"
            );
        }
    }

    #[tokio::test]
    async fn a_playlist_that_cannot_be_fetched_does_not_show_the_login() {
        let err =
            fetch_and_parse_m3u_with_epg("unix:/get.php?username=U&password=SECRET&type=m3u_plus")
                .await
                .unwrap_err();
        assert!(matches!(err, M3uError::Network(_)), "{err:?}");
        test_server::assert_hides(&err, "SECRET");
    }

    // --- Grouping ---

    #[test]
    fn the_same_film_on_two_servers_is_one_entry_with_both_links() {
        let content = "#EXTM3U\n\
            #EXTINF:-1 group-title=\"Movies\",Heat (1995)\nhttp://a.test/movie/u/p/1.mkv\n\
            #EXTINF:-1 group-title=\"Server 4\",HEAT (1995)\nhttp://b.test/movie/u/p/1.mkv\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels.len(), 1, "{channels:?}");
        assert_eq!(channels[0].name, "Heat (1995)");
        assert_eq!(channels[0].url, "http://a.test/movie/u/p/1.mkv");
        assert_eq!(channels[0].sources, ["http://b.test/movie/u/p/1.mkv"]);
    }

    #[test]
    fn the_same_episode_on_two_servers_is_one_entry_with_both_links() {
        let content = "#EXTM3U\n\
            #EXTINF:-1,Suits S01E01\nhttp://a.test/series/u/p/1.mkv\n\
            #EXTINF:-1,suits S01E01 Pilot\nhttp://b.test/series/u/p/1.mkv\n\
            #EXTINF:-1,Suits S01E02\nhttp://a.test/series/u/p/2.mkv\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels.len(), 2, "{channels:?}");
        assert_eq!(channels[0].url, "http://a.test/series/u/p/1.mkv");
        assert_eq!(channels[0].sources, ["http://b.test/series/u/p/1.mkv"]);
        assert_eq!(channels[1].episode, Some(2));
        assert!(channels[1].sources.is_empty());
    }

    #[test]
    fn series_entries_without_an_episode_code_are_kept_apart() {
        // Without a season and episode there is nothing to tell that two
        // entries are the same episode.
        let content = "#EXTM3U\n\
            #EXTINF:-1 tvg-type=\"series\",Planet Earth\nhttp://a.test/1.mkv\n\
            #EXTINF:-1 tvg-type=\"series\",Planet Earth\nhttp://b.test/1.mkv\n";
        let channels = parse_m3u(content).unwrap();
        assert_eq!(channels.len(), 2, "{channels:?}");
        for ch in &channels {
            assert_eq!(ch.content_type, "series");
            assert_eq!(
                (ch.series_title.as_deref(), ch.season, ch.episode),
                (None, None, None)
            );
            assert!(ch.sources.is_empty());
        }
    }

    #[test]
    fn a_code_without_a_show_or_an_episode_number_is_not_an_episode() {
        assert_eq!(parse_series_name("S01E02"), None);
        assert_eq!(parse_series_name("Doctor Who S01Extras"), None);
    }

    #[test]
    fn an_episode_code_is_s_then_a_number_then_e_then_a_number() {
        for name in ["Example Show S01E02", "example show s01e02", "Example Show S1e2"] {
            assert!(has_episode_code(name), "{name:?}");
        }
        for name in [
            // A number and an E without an S before them.
            "Room 12E3",
            "Example Show SE02",
            "Example Show S01",
            "Example Show S01E",
            "Example Show S01Extras",
            // Something other than an E after the season.
            "Example S2 24/7",
        ] {
            assert!(!has_episode_code(name), "{name:?}");
        }
    }

    #[test]
    fn series_names_read_long_seasons_and_lower_case_codes() {
        assert_eq!(
            parse_series_name("Example Show S12E03"),
            Some(("Example Show".to_string(), 12, 3))
        );
        assert_eq!(
            parse_series_name("example show s02e10 finale"),
            Some(("example show".to_string(), 2, 10))
        );
    }

    #[test]
    fn series_names_without_a_whole_episode_code_have_no_episode() {
        // A season of four digits reads as a year, not a season.
        for name in ["Example Show S01", "Example S2 24/7", "Example Show S2024E01"] {
            assert_eq!(parse_series_name(name), None, "{name:?}");
        }
    }

    #[test]
    fn series_codes_with_numbers_too_big_to_hold_are_skipped() {
        // The limit is on the value, not on the number of digits.
        for name in ["Example Show S01E4294967295", "Example Show S01E00004294967295"] {
            assert_eq!(
                parse_series_name(name),
                Some(("Example Show".to_string(), 1, u32::MAX)),
                "{name:?}"
            );
        }
        for name in [
            "Example Show S01E4294967296",
            "Example Show S01E12345678901",
            "Example S12345678901",
        ] {
            assert_eq!(parse_series_name(name), None, "{name:?}");
        }
        // A later code still counts.
        assert_eq!(
            parse_series_name("Example S01E99999999999 S01E02"),
            Some(("Example S01E99999999999".to_string(), 1, 2))
        );
    }
}
