// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Downloading and reading XMLTV program guides.

use chrono::NaiveDateTime;
use encoding_rs::Encoding;
use flate2::read::MultiGzDecoder;
use quick_xml::escape::resolve_predefined_entity;
use quick_xml::events::{BytesRef, BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::io::Read;
use thiserror::Error;

use crate::cache::store::StoredEpgProgram;

/// Errors from downloading or reading an XMLTV guide.
#[derive(Debug, Error)]
pub enum EpgError {
    /// The guide is not well formed XML.
    #[error("XML parse error: {0}")]
    Xml(#[from] quick_xml::Error),
    /// The download failed or the server answered with an error status.
    #[error("network error: {0}")]
    Network(#[source] reqwest::Error),
    /// The server answered without any programs, such as an empty body or
    /// an "account expired" page.
    #[error("the guide has no programs")]
    Empty,
    /// The guide is a gzip file that's damaged or cut off.
    #[error("the guide can't be unpacked: {0}")]
    Unpack(#[source] std::io::Error),
    /// Reading the guide stopped before it finished.
    #[error("reading the guide failed: {0}")]
    Interrupted(#[from] tokio::task::JoinError),
}

// Request URLs can carry API keys and logins, so they are dropped before the
// error can reach a log or the UI.
impl From<reqwest::Error> for EpgError {
    fn from(e: reqwest::Error) -> Self {
        Self::Network(e.without_url())
    }
}

/// One program in the guide.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EpgProgram {
    pub channel_id: String,
    pub title: String,
    pub description: String,
    /// Start as Unix seconds in UTC.
    pub start_time: i64,
    /// End as Unix seconds in UTC.
    pub end_time: i64,
    pub category: Option<String>,
}

/// A channel as the guide names it. `id` is what playlist entries use to
/// find their programs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpgChannel {
    pub id: String,
    pub display_name: String,
    pub icon_url: Option<String>,
}

/// Everything read from one XMLTV guide.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpgData {
    pub channels: Vec<EpgChannel>,
    pub programs: Vec<EpgProgram>,
}

/// Parse XMLTV EPG data from a string.
pub fn parse_epg(xml: &str) -> Result<EpgData, EpgError> {
    let mut reader = Reader::from_str(xml);
    // Guides often carry a bare `&`, as in "Tom & Jerry". Read as text, it
    // can't fail the whole guide.
    reader.config_mut().allow_dangling_amp = true;

    let mut channels = Vec::new();
    let mut programs = Vec::new();

    // Parsing state
    let mut in_channel = false;
    let mut in_programme = false;
    let mut current_channel_id = String::new();
    let mut current_display_name = String::new();
    let mut current_icon_url: Option<String> = None;
    let mut current_prog = EpgProgram::default();
    // The field being read and its text so far. The text arrives in pieces,
    // with each entity such as `&amp;` in a piece of its own.
    let mut field: Option<Field> = None;
    let mut text = String::new();

    loop {
        match reader.read_event()? {
            Event::Start(e) => match e.name().as_ref() {
                "channel" => {
                    in_channel = true;
                    current_channel_id = extract_xml_attr(&e, "id").unwrap_or_default();
                    current_display_name.clear();
                    current_icon_url = None;
                }
                "programme" => {
                    in_programme = true;
                    let start = extract_xml_attr(&e, "start").unwrap_or_default();
                    let stop = extract_xml_attr(&e, "stop").unwrap_or_default();
                    current_prog = EpgProgram {
                        channel_id: extract_xml_attr(&e, "channel").unwrap_or_default(),
                        start_time: parse_epg_time(&start),
                        end_time: parse_epg_time(&stop),
                        ..EpgProgram::default()
                    };
                }
                // Markup inside a field, such as `<b>`, adds its text to it.
                tag if field.is_none() => {
                    field = Field::starting_at(tag, in_channel, in_programme);
                    text.clear();
                }
                _ => {}
            },
            Event::Empty(e) => {
                if in_channel && e.name().as_ref() == "icon" {
                    current_icon_url = extract_xml_attr(&e, "src");
                }
            }
            Event::Text(e) if field.is_some() => text.push_str(&e.xml10_content()),
            Event::CData(e) if field.is_some() => text.push_str(&e.xml10_content()),
            Event::GeneralRef(e) if field.is_some() => push_reference(&mut text, &e),
            Event::End(e) => match e.name().as_ref() {
                "channel" => {
                    in_channel = false;
                    channels.push(EpgChannel {
                        id: std::mem::take(&mut current_channel_id),
                        display_name: std::mem::take(&mut current_display_name),
                        icon_url: current_icon_url.take(),
                    });
                }
                "programme" => {
                    in_programme = false;
                    programs.push(std::mem::take(&mut current_prog));
                }
                tag => {
                    let Some(done) = field.filter(|f| f.tag() == tag) else {
                        continue;
                    };
                    field = None;
                    // An empty element leaves what an earlier one of its kind
                    // set, and a later one with text replaces it.
                    let value = text.trim();
                    if !value.is_empty() {
                        let value = value.to_owned();
                        match done {
                            Field::DisplayName => current_display_name = value,
                            Field::Title => current_prog.title = value,
                            Field::Description => current_prog.description = value,
                            Field::Category => current_prog.category = Some(value),
                        }
                    }
                }
            },
            Event::Eof => break,
            _ => {}
        }
    }

    Ok(EpgData { channels, programs })
}

/// An element inside a channel or program whose text the guide keeps.
#[derive(Clone, Copy)]
enum Field {
    DisplayName,
    Title,
    Description,
    Category,
}

impl Field {
    /// The field that element `tag` holds, if it is one inside the channel or
    /// program being read.
    fn starting_at(tag: &str, in_channel: bool, in_programme: bool) -> Option<Self> {
        match tag {
            "display-name" if in_channel => Some(Self::DisplayName),
            "title" if in_programme => Some(Self::Title),
            "desc" if in_programme => Some(Self::Description),
            "category" if in_programme => Some(Self::Category),
            _ => None,
        }
    }

    fn tag(self) -> &'static str {
        match self {
            Self::DisplayName => "display-name",
            Self::Title => "title",
            Self::Description => "desc",
            Self::Category => "category",
        }
    }
}

/// Adds the text that an entity such as `&amp;` or `&#233;` stands for. Names
/// XML doesn't define, such as HTML's `&nbsp;`, stay as written.
fn push_reference(text: &mut String, reference: &BytesRef) {
    if let Ok(Some(c)) = reference.resolve_char_ref() {
        text.push(c);
    } else if let Some(resolved) = resolve_predefined_entity(reference) {
        text.push_str(resolved);
    } else {
        text.push('&');
        text.push_str(reference);
        text.push(';');
    }
}

/// The value of attribute `key`, with entities such as `&amp;` read.
fn extract_xml_attr(e: &BytesStart, key: &str) -> Option<String> {
    let attr = e
        .attributes()
        .flatten()
        .find(|attr| attr.key.as_ref() == key)?;
    // A value with a bare `&` or an entity XML doesn't define stays as written.
    let value = attr
        .normalized_value(XmlVersion::Implicit1_0)
        .unwrap_or(attr.value);
    Some(value.into_owned())
}

/// Parse XMLTV timestamp like "20260304120000 +0000" to Unix timestamp (UTC seconds).
fn parse_epg_time(raw: &str) -> i64 {
    let parts: Vec<&str> = raw.splitn(2, ' ').collect();
    let dt_str = parts[0];
    let tz_offset_str = parts.get(1).copied().unwrap_or("+0000");

    // A byte count can land inside a character in a broken guide, so the
    // slices here go through `get`, which returns None there instead of
    // panicking.
    let Some(naive) = dt_str
        .get(..14)
        .and_then(|digits| NaiveDateTime::parse_from_str(digits, "%Y%m%d%H%M%S").ok())
    else {
        return 0;
    };

    // Parse timezone offset like "+0100" → seconds offset
    let tz_offset_secs: i64 = if tz_offset_str.len() == 5 {
        let sign: i64 = if tz_offset_str.starts_with('-') {
            -1
        } else {
            1
        };
        let number = |range| tz_offset_str.get(range).and_then(|n: &str| n.parse().ok());
        let hh: i64 = number(1..3).unwrap_or(0);
        let mm: i64 = number(3..5).unwrap_or(0);
        sign * (hh * 3600 + mm * 60)
    } else {
        0
    };

    // naive is local time as given by offset; subtract offset to get UTC
    naive.and_utc().timestamp() - tz_offset_secs
}

/// Fetch XMLTV EPG data from a URL and parse it.
///
/// An error status from the server comes back as `EpgError::Network`, and a
/// reply without any programs as `EpgError::Empty`. Parsing runs on a blocking
/// thread, because a large guide takes seconds to read.
pub async fn fetch_and_parse_epg(url: &str) -> Result<EpgData, EpgError> {
    fetch_epg(crate::http::download_client(), url).await
}

async fn fetch_epg(client: &reqwest::Client, url: &str) -> Result<EpgData, EpgError> {
    // An error page or an empty reply parses as a guide with no programs, and
    // saving that would wipe the guide the user already has.
    let reply = client.get(url).send().await?.error_for_status()?;
    let encoding = encoding_of(reply.headers());
    let body = reply.bytes().await?;
    let data = tokio::task::spawn_blocking(move || read_guide(&body, encoding)).await??;
    if data.programs.is_empty() {
        return Err(EpgError::Empty);
    }
    Ok(data)
}

/// Parses a guide as a server sent it. Many are gzip files, and reqwest only
/// unpacks a reply that the server says it packed itself.
fn read_guide(body: &[u8], encoding: &'static Encoding) -> Result<EpgData, EpgError> {
    let xml = if body.starts_with(&[0x1f, 0x8b]) {
        Cow::Owned(unpack(body)?)
    } else {
        Cow::Borrowed(body)
    };
    parse_epg(&encoding.decode(&xml).0)
}

/// The text encoding a reply names, or else UTF-8.
fn encoding_of(headers: &reqwest::header::HeaderMap) -> &'static Encoding {
    headers
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            let (_, charset) = value.split_once("charset=")?;
            let label = charset.split(';').next()?.trim().trim_matches('"');
            Encoding::for_label(label.as_bytes())
        })
        .unwrap_or(encoding_rs::UTF_8)
}

/// The most a packed guide may unpack to, so a broken or hostile one can't
/// fill the memory. The largest guides are a few hundred megabytes.
const MAX_UNPACKED: u64 = 1 << 30;

fn unpack(packed: &[u8]) -> Result<Vec<u8>, EpgError> {
    let mut xml = Vec::new();
    MultiGzDecoder::new(packed)
        .take(MAX_UNPACKED)
        .read_to_end(&mut xml)
        .map_err(EpgError::Unpack)?;
    Ok(xml)
}

/// Convert parsed EpgData into StoredEpgPrograms ready for DB insertion.
pub fn epg_data_to_stored(data: &EpgData, provider_id: &str) -> Vec<StoredEpgProgram> {
    let now = chrono::Utc::now().timestamp();
    data.programs
        .iter()
        .map(|p| StoredEpgProgram {
            channel_id: p.channel_id.clone(),
            title: p.title.clone(),
            description: if p.description.is_empty() {
                None
            } else {
                Some(p.description.clone())
            },
            start_time: p.start_time,
            end_time: p.end_time,
            category: p.category.clone(),
            provider_id: provider_id.to_string(),
            fetched_at: now,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::test_server;

    const ONE_PROGRAM: &str = r#"<tv><programme channel="a" start="20260101000000 +0000" stop="20260101010000 +0000"><title>Café</title></programme></tv>"#;

    fn gzip(text: &str) -> Vec<u8> {
        use std::io::Write;
        let mut packer = flate2::write::GzEncoder::new(Vec::new(), Default::default());
        packer.write_all(text.as_bytes()).unwrap();
        packer.finish().unwrap()
    }

    #[test]
    fn a_gzip_file_is_a_guide_too() {
        let packed = gzip(ONE_PROGRAM);
        let guide = read_guide(&packed, encoding_rs::UTF_8).unwrap();
        assert_eq!(guide.programs[0].title, "Café");
        // Some are several gzip files in a row.
        let (first, second) = ONE_PROGRAM.split_at(60);
        let parts = [gzip(first), gzip(second)].concat();
        let guide = read_guide(&parts, encoding_rs::UTF_8).unwrap();
        assert_eq!(guide.programs.len(), 1);

        let cut_off = read_guide(&packed[..packed.len() / 2], encoding_rs::UTF_8);
        assert!(matches!(cut_off, Err(EpgError::Unpack(_))), "{cut_off:?}");
    }

    #[test]
    fn a_guide_is_read_in_the_encoding_its_server_names() {
        let encoding = |content_type: &str| {
            let mut headers = reqwest::header::HeaderMap::new();
            headers.insert("content-type", content_type.parse().unwrap());
            encoding_of(&headers)
        };
        let latin = encoding("application/xml; charset=\"ISO-8859-1\"; x=y");
        let (body, _, _) = latin.encode(ONE_PROGRAM);
        assert_eq!(read_guide(&body, latin).unwrap().programs[0].title, "Café");
        for other in ["application/xml", "text/xml; charset=nonsense"] {
            assert_eq!(encoding(other), encoding_rs::UTF_8, "{other}");
        }
        assert_eq!(encoding_of(&Default::default()), encoding_rs::UTF_8);
    }

    #[tokio::test]
    async fn an_error_page_is_not_saved_as_an_empty_guide() {
        let url = test_server::serve_once("404 Not Found", "<html><body>Not found</body></html>");
        let result = fetch_epg(&test_server::client(), &url).await;
        assert!(matches!(result, Err(EpgError::Network(_))), "{result:?}");
    }

    #[tokio::test]
    async fn a_reply_without_programs_is_not_saved_as_an_empty_guide() {
        for body in [
            "",
            "<html><body>Account expired</body></html>",
            r#"{"user_info":{"auth":0}}"#,
            r#"<tv><channel id="c1"><display-name>One</display-name></channel></tv>"#,
        ] {
            let url = test_server::serve_once("200 OK", body);
            let result = fetch_epg(&test_server::client(), &url).await;
            assert!(
                matches!(result, Err(EpgError::Empty)),
                "{body:?}: {result:?}"
            );
        }
    }

    #[tokio::test]
    async fn a_good_response_is_parsed() {
        let url = test_server::serve_once(
            "200 OK",
            r#"<tv><channel id="c1"><display-name>One</display-name></channel><programme start="20260304120000 +0000" stop="20260304130000 +0000" channel="c1"><title>News</title></programme></tv>"#,
        );
        let data = fetch_epg(&test_server::client(), &url).await.unwrap();
        assert_eq!(data.channels.len(), 1);
        assert_eq!(data.programs.len(), 1);
    }

    #[test]
    fn test_parse_epg() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <channel id="ch1">
    <display-name>Channel 1</display-name>
    <icon src="http://logo.png"/>
  </channel>
  <programme start="20260304120000 +0000" stop="20260304130000 +0000" channel="ch1">
    <title>News at Noon</title>
    <desc>Daily news broadcast</desc>
    <category>News</category>
  </programme>
</tv>"#;

        let data = parse_epg(xml).unwrap();
        assert_eq!(data.channels.len(), 1);
        assert_eq!(data.channels[0].display_name, "Channel 1");
        assert_eq!(data.programs.len(), 1);
        assert_eq!(data.programs[0].title, "News at Noon");
        // 2026-03-04T12:00:00 UTC = 1772625600
        assert_eq!(data.programs[0].start_time, 1772625600);
    }

    #[test]
    fn test_parse_epg_unix_timestamps() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <channel id="ch1"><display-name>Channel 1</display-name></channel>
  <programme start="20260304120000 +0000" stop="20260304130000 +0000" channel="ch1">
    <title>Noon News</title>
  </programme>
</tv>"#;
        let data = parse_epg(xml).unwrap();
        // 2026-03-04T12:00:00 UTC = 1772625600
        assert_eq!(data.programs[0].start_time, 1772625600);
        // 2026-03-04T13:00:00 UTC = 1772629200
        assert_eq!(data.programs[0].end_time, 1772629200);
    }

    #[test]
    fn test_parse_epg_unix_with_timezone_offset() {
        // +0100 means local time is 1 hour ahead of UTC
        // So 12:00 +0100 = 11:00 UTC
        let xml = r#"<?xml version="1.0"?>
<tv>
  <programme start="20260304120000 +0100" stop="20260304130000 +0100" channel="ch1">
    <title>Show</title>
  </programme>
</tv>"#;
        let data = parse_epg(xml).unwrap();
        // 2026-03-04T11:00:00 UTC = 1772622000
        assert_eq!(data.programs[0].start_time, 1772622000);
    }

    #[test]
    fn test_epg_data_to_stored_conversion() {
        let xml = r#"<?xml version="1.0"?>
<tv>
  <programme start="20260304120000 +0000" stop="20260304130000 +0000" channel="ch1">
    <title>Test Show</title>
    <desc>A test programme</desc>
  </programme>
</tv>"#;
        let data = parse_epg(xml).unwrap();
        let stored = epg_data_to_stored(&data, "provider1");
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].channel_id, "ch1");
        assert_eq!(stored[0].title, "Test Show");
        assert_eq!(stored[0].description, Some("A test programme".to_string()));
        assert_eq!(stored[0].provider_id, "provider1");
        assert_eq!(stored[0].start_time, 1772625600);
    }

    // --- Edge cases ---

    #[test]
    fn test_empty_tv_block() {
        let xml = r#"<?xml version="1.0"?><tv></tv>"#;
        let data = parse_epg(xml).unwrap();
        assert!(data.channels.is_empty());
        assert!(data.programs.is_empty());
    }

    #[test]
    fn test_programme_without_desc_or_category() {
        // desc and category elements are optional — missing ones should be empty/None
        let xml = r#"<?xml version="1.0"?>
<tv>
  <programme start="20260101120000 +0000" stop="20260101130000 +0000" channel="ch1">
    <title>Untitled Show</title>
  </programme>
</tv>"#;
        let data = parse_epg(xml).unwrap();
        assert_eq!(data.programs.len(), 1);
        assert_eq!(data.programs[0].title, "Untitled Show");
        assert_eq!(
            data.programs[0].description, "",
            "missing desc should be empty"
        );
        assert!(
            data.programs[0].category.is_none(),
            "missing category should be None"
        );
    }

    #[test]
    fn test_multiple_programmes_same_channel() {
        let xml = r#"<?xml version="1.0"?>
<tv>
  <channel id="ch1"><display-name>Channel 1</display-name></channel>
  <programme start="20260101120000 +0000" stop="20260101130000 +0000" channel="ch1">
    <title>Morning Show</title>
  </programme>
  <programme start="20260101130000 +0000" stop="20260101140000 +0000" channel="ch1">
    <title>Midday News</title>
  </programme>
  <programme start="20260101140000 +0000" stop="20260101150000 +0000" channel="ch1">
    <title>Afternoon Drama</title>
  </programme>
</tv>"#;
        let data = parse_epg(xml).unwrap();
        assert_eq!(data.channels.len(), 1);
        assert_eq!(data.programs.len(), 3);
        assert!(data.programs.iter().all(|p| p.channel_id == "ch1"));
        let titles: Vec<&str> = data.programs.iter().map(|p| p.title.as_str()).collect();
        assert!(titles.contains(&"Morning Show"));
        assert!(titles.contains(&"Midday News"));
        assert!(titles.contains(&"Afternoon Drama"));
    }

    #[test]
    fn test_channel_without_icon_has_none() {
        let xml = r#"<?xml version="1.0"?>
<tv>
  <channel id="ch1">
    <display-name>No Icon Channel</display-name>
  </channel>
</tv>"#;
        let data = parse_epg(xml).unwrap();
        assert_eq!(data.channels.len(), 1);
        assert!(data.channels[0].icon_url.is_none());
    }

    #[test]
    fn test_parse_epg_time_no_timezone() {
        // XMLTV timestamps without a timezone offset should parse as if UTC
        // 2026-03-04T12:00:00 UTC = 1772625600
        assert_eq!(parse_epg_time("20260304120000"), 1772625600);
    }

    #[test]
    fn test_parse_epg_time_short_returns_zero() {
        // Timestamps shorter than 14 chars can't be parsed — return 0
        assert_eq!(parse_epg_time("202603"), 0);
    }

    #[test]
    fn test_parse_epg_time_midnight() {
        // 2026-01-01T00:00:00 UTC = 1767225600
        assert_eq!(parse_epg_time("20260101000000 +0000"), 1767225600);
    }

    #[test]
    fn test_multiple_channels_parsed() {
        let xml = r#"<?xml version="1.0"?>
<tv>
  <channel id="ch1"><display-name>BBC One</display-name><icon src="http://bbc.png"/></channel>
  <channel id="ch2"><display-name>CNN</display-name></channel>
  <channel id="ch3"><display-name>ESPN</display-name><icon src="http://espn.png"/></channel>
</tv>"#;
        let data = parse_epg(xml).unwrap();
        assert_eq!(data.channels.len(), 3);
        let ch_bbc = data.channels.iter().find(|c| c.id == "ch1").unwrap();
        assert_eq!(ch_bbc.display_name, "BBC One");
        assert_eq!(ch_bbc.icon_url.as_deref(), Some("http://bbc.png"));
        let ch_cnn = data.channels.iter().find(|c| c.id == "ch2").unwrap();
        assert!(ch_cnn.icon_url.is_none());
    }

    // --- Broken and unusual guides ---

    #[tokio::test]
    async fn a_guide_that_is_not_well_formed_is_an_xml_error() {
        let url = test_server::serve_once(
            "200 OK",
            r#"<tv><programme channel="c1"><title>News</programme></tv>"#,
        );
        let result = fetch_epg(&test_server::client(), &url).await;
        assert!(matches!(result, Err(EpgError::Xml(_))), "{result:?}");
    }

    #[tokio::test]
    async fn a_guide_that_cannot_be_fetched_does_not_show_the_login() {
        let err = fetch_and_parse_epg("unix:/xmltv.php?username=U&password=SECRET")
            .await
            .unwrap_err();
        assert!(matches!(err, EpgError::Network(_)), "{err:?}");
        test_server::assert_hides(&err, "SECRET");
    }

    #[test]
    fn entries_missing_attributes_are_read_with_blanks() {
        let data = parse_epg(
            r#"<tv><channel><display-name>One</display-name><icon/></channel><programme><title>News</title></programme></tv>"#,
        )
        .unwrap();
        assert_eq!(data.channels[0].id, "");
        assert_eq!(data.channels[0].display_name, "One");
        assert_eq!(data.channels[0].icon_url, None);
        let program = &data.programs[0];
        assert_eq!(program.title, "News");
        assert_eq!(program.channel_id, "");
        assert_eq!((program.start_time, program.end_time), (0, 0));
    }

    #[test]
    fn text_in_other_program_tags_is_ignored() {
        let data = parse_epg(
            r#"<tv><programme channel="c1"><title>Lost</title><sub-title>Pilot</sub-title><episode-num system="onscreen">S01E01</episode-num><desc>Survivors</desc></programme></tv>"#,
        )
        .unwrap();
        let program = &data.programs[0];
        assert_eq!(program.title, "Lost");
        assert_eq!(program.description, "Survivors");
        assert_eq!(program.category, None);
    }

    #[test]
    fn a_program_without_a_description_is_stored_without_one() {
        let data = parse_epg(
            r#"<tv><programme channel="c1"><title>News</title><desc></desc></programme></tv>"#,
        )
        .unwrap();
        let stored = epg_data_to_stored(&data, "p1");
        assert_eq!(stored[0].title, "News");
        assert_eq!(stored[0].description, None);
    }

    #[test]
    fn entities_are_read_in_text_and_attributes() {
        let data = parse_epg(
            r#"<tv>
  <channel id="ch&amp;1">
    <display-name>Tom &amp; Jerry TV</display-name>
    <icon src="http://x/logo.png?a=1&amp;b=2"/>
  </channel>
  <programme start="20260304120000 +0000" stop="20260304130000 +0000" channel="ch&amp;1">
    <title>Tom &amp; Jerry at the Caf&#233;</title>
    <desc> Line one &lt;b&gt; and &quot;more&quot; </desc>
    <category>Kids &#x26; Family</category>
  </programme>
</tv>"#,
        )
        .unwrap();
        let channel = &data.channels[0];
        assert_eq!(channel.id, "ch&1");
        assert_eq!(channel.display_name, "Tom & Jerry TV");
        assert_eq!(
            channel.icon_url.as_deref(),
            Some("http://x/logo.png?a=1&b=2")
        );
        let program = &data.programs[0];
        assert_eq!(program.channel_id, "ch&1");
        assert_eq!(program.title, "Tom & Jerry at the Café");
        assert_eq!(program.description, r#"Line one <b> and "more""#);
        assert_eq!(program.category.as_deref(), Some("Kids & Family"));
    }

    #[test]
    fn bare_ampersands_and_html_entities_are_kept_as_written() {
        let data = parse_epg(
            r#"<tv><programme channel="c&1"><title>Tom & Jerry</title><desc>Fish &amp; chips&nbsp;tonight</desc></programme></tv>"#,
        )
        .unwrap();
        let program = &data.programs[0];
        assert_eq!(program.channel_id, "c&1");
        assert_eq!(program.title, "Tom & Jerry");
        assert_eq!(program.description, "Fish & chips&nbsp;tonight");
    }

    #[test]
    fn references_that_name_no_character_are_kept_as_written() {
        let data = parse_epg(
            r#"<tv><programme channel="c1"><title>A&#0;B</title><desc>Tom & Jerry; more</desc><category>&#x110000;</category></programme></tv>"#,
        )
        .unwrap();
        let program = &data.programs[0];
        assert_eq!(program.title, "A&#0;B");
        assert_eq!(program.description, "Tom & Jerry; more");
        assert_eq!(program.category.as_deref(), Some("&#x110000;"));
    }

    #[test]
    fn cdata_and_markup_inside_a_field_are_read_as_text() {
        let data = parse_epg(
            r#"<tv><programme channel="c1"><title><![CDATA[Rock & <Roll>]]></title><desc>A <b>bold</b> move</desc></programme></tv>"#,
        )
        .unwrap();
        let program = &data.programs[0];
        assert_eq!(program.title, "Rock & <Roll>");
        assert_eq!(program.description, "A bold move");
    }

    #[test]
    fn the_last_field_with_text_wins() {
        let data = parse_epg(
            r#"<tv><channel id="c1"><display-name>One</display-name><display-name>101</display-name></channel><programme channel="c1"><title lang="en">News</title><title lang="fr"></title></programme></tv>"#,
        )
        .unwrap();
        assert_eq!(data.channels[0].display_name, "101");
        assert_eq!(data.programs[0].title, "News");
    }

    #[test]
    fn offsets_with_minutes_are_read() {
        // Noon at an hour and a half ahead of UTC is 10:30 UTC.
        assert_eq!(parse_epg_time("20260304120000 +0130"), 1772625600 - 90 * 60);
        // Noon at three and a half hours behind UTC is 15:30 UTC.
        assert_eq!(
            parse_epg_time("20260304120000 -0330"),
            1772625600 + 210 * 60
        );
    }

    #[test]
    fn only_an_icon_sets_the_channel_logo() {
        let data = parse_epg(
            r#"<tv><channel id="c1"><display-name>One</display-name><icon src="http://example.com/one.png"/><image src="http://example.com/banner.png"/><url/></channel></tv>"#,
        )
        .unwrap();
        assert_eq!(
            data.channels[0].icon_url.as_deref(),
            Some("http://example.com/one.png")
        );
    }

    #[test]
    fn a_field_tag_in_the_wrong_place_does_not_hide_the_field_inside_it() {
        // A program's tags only count inside a program, and `display-name`
        // only inside a channel. Valid XMLTV never nests them like this, but
        // nesting is the only place a misplaced tag shows, because the next
        // channel or program clears whatever it wrote.
        let data = parse_epg(
            r#"<tv>
  <channel id="c1"><title><display-name>One</display-name></title></channel>
  <channel id="c2"><desc><display-name>Two</display-name></desc></channel>
  <channel id="c3"><category><display-name>Three</display-name></category></channel>
  <programme channel="c1"><display-name><title>News</title></display-name></programme>
</tv>"#,
        )
        .unwrap();
        let names: Vec<&str> = data
            .channels
            .iter()
            .map(|c| c.display_name.as_str())
            .collect();
        assert_eq!(names, ["One", "Two", "Three"]);
        assert_eq!(data.programs[0].title, "News");
    }

    #[test]
    fn times_behind_utc_are_moved_forward() {
        // Noon at five hours behind UTC is 17:00 UTC.
        assert_eq!(
            parse_epg_time("20260304120000 -0500"),
            1772625600 + 5 * 3600
        );
    }

    #[test]
    fn a_time_cut_inside_a_letter_reads_as_zero() {
        // "é" takes two bytes, so the 14th byte falls inside it.
        assert_eq!(parse_epg_time("2026030412000é"), 0);
    }

    #[test]
    fn an_offset_cut_inside_a_letter_is_read_as_utc() {
        // Five bytes, with "é" across the third and fourth.
        assert_eq!(parse_epg_time("20260304120000 +0é0"), 1772625600);
    }

    #[test]
    fn a_zone_that_is_not_an_offset_is_read_as_utc() {
        assert_eq!(parse_epg_time("20260304120000 UTC"), 1772625600);
    }

    #[test]
    fn a_time_that_is_not_a_date_is_zero() {
        for raw in ["2026030412000x +0000", "20261304120000 +0000"] {
            assert_eq!(parse_epg_time(raw), 0, "{raw:?}");
        }
    }
}
