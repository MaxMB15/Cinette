// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Which audio and subtitle tracks a download keeps. Every audio track of a
//! film can add a lot to its size, so a download keeps the one the user chose.

use crate::streams::format::Container;
use crate::streams::probe::{AudioTrack, Probed};
use serde::{Deserialize, Serialize};

/// The audio the user chose for a movie, or for a whole season from one of
/// its episodes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioChoice {
    /// The track's language tag, such as `eng`. None when it has none, and
    /// then only its place says which one it is.
    pub language: Option<String>,
    /// Its place among the audio tracks, from 0.
    pub track: usize,
    /// How many audio tracks there were to choose from.
    pub of: usize,
}

/// A download that couldn't keep the audio the user chose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingAudio {
    /// The language the user chose, or None for a track without one.
    pub wanted: Option<String>,
    /// The language it has instead, or None when the track doesn't say.
    pub kept: Option<String>,
}

/// The tracks one download keeps, by their places as ffmpeg's `0:a:n` and
/// `0:s:n` count them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Kept {
    pub audio: Option<usize>,
    pub subtitles: Vec<usize>,
    pub missing: Option<MissingAudio>,
}

/// The tags each language goes by: its two letters, and its three letters in
/// one or two forms. Files of one season can mix them.
const LANGUAGES: &[&[&str]] = &[
    &["ar", "ara"],
    &["bg", "bul"],
    &["bn", "ben"],
    &["bs", "bos"],
    &["ca", "cat"],
    &["cs", "ces", "cze"],
    &["cy", "cym", "wel"],
    &["da", "dan"],
    &["de", "deu", "ger"],
    &["el", "ell", "gre"],
    &["en", "eng"],
    &["es", "spa"],
    &["et", "est"],
    &["eu", "eus", "baq"],
    &["fa", "fas", "per"],
    &["fi", "fin"],
    &["fr", "fra", "fre"],
    &["ga", "gle"],
    &["gl", "glg"],
    &["he", "heb"],
    &["hi", "hin"],
    &["hr", "hrv"],
    &["hu", "hun"],
    &["hy", "hye", "arm"],
    &["id", "ind"],
    &["is", "isl", "ice"],
    &["it", "ita"],
    &["ja", "jpn"],
    &["ka", "kat", "geo"],
    &["kk", "kaz"],
    &["ko", "kor"],
    &["ku", "kur"],
    &["lt", "lit"],
    &["lv", "lav"],
    &["mk", "mkd", "mac"],
    &["ml", "mal"],
    &["mr", "mar"],
    &["ms", "msa", "may"],
    &["nb", "nob"],
    &["nl", "nld", "dut"],
    &["no", "nor"],
    &["pa", "pan"],
    &["pl", "pol"],
    &["pt", "por"],
    &["ro", "ron", "rum"],
    &["ru", "rus"],
    &["sk", "slk", "slo"],
    &["sl", "slv"],
    &["sq", "sqi", "alb"],
    &["sr", "srp"],
    &["sv", "swe"],
    &["ta", "tam"],
    &["te", "tel"],
    &["th", "tha"],
    &["tr", "tur"],
    &["uk", "ukr"],
    &["ur", "urd"],
    &["vi", "vie"],
    &["zh", "zho", "chi"],
];

/// One tag for a language, whichever of its tags `tag` is. A region, as in
/// `pt-BR`, doesn't count.
fn language(tag: &str) -> String {
    let tag = tag
        .split(['-', '_'])
        .next()
        .unwrap_or(tag)
        .to_ascii_lowercase();
    LANGUAGES
        .iter()
        .find(|tags| tags.contains(&tag.as_str()))
        .map_or(tag, |tags| tags[0].to_string())
}

fn same_language(a: Option<&str>, b: Option<&str>) -> bool {
    a.map(language) == b.map(language)
}

/// The track that plays when nobody chooses: the first marked as default, or
/// else the first.
fn main_audio(tracks: &[AudioTrack]) -> Option<usize> {
    let marked = tracks.iter().position(|t| t.default);
    marked.or((!tracks.is_empty()).then_some(0))
}

/// The track `choice` means among `tracks`, or None when it isn't there.
fn chosen_audio(tracks: &[AudioTrack], choice: &AudioChoice) -> Option<usize> {
    let wanted = choice.language.as_deref();
    let fits = |i: &usize| same_language(tracks[*i].language.as_deref(), wanted);
    // The same place in a file made the same way, so a commentary or a second
    // track in the language stays what it was.
    let same_place = (tracks.len() == choice.of).then_some(choice.track);
    if let Some(place) = same_place.filter(|i| *i < tracks.len()).filter(fits) {
        return Some(place);
    }
    // Without a language there's nothing else to go by.
    wanted?;
    let mut found = (0..tracks.len()).filter(fits);
    let first = found.next()?;
    Some(
        found
            .find(|i| tracks[*i].default && !tracks[first].default)
            .unwrap_or(first),
    )
}

/// The subtitle codecs that are text and that ffmpeg can copy into the file
/// `muxer` makes. Text is tiny. Subtitles that are pictures can be tens of
/// megabytes, so a download leaves them out.
fn text_subtitles(muxer: &str) -> &'static [&'static str] {
    match muxer {
        "matroska" => &["subrip", "ass", "ssa", "webvtt", "text"],
        "webm" => &["webvtt"],
        "mp4" | "mov" => &["mov_text"],
        _ => &[],
    }
}

/// The tracks to keep of what `probed` found, in a file `muxer` makes. None
/// for HLS, whose tracks can be the same audio once for each quality, so
/// ffmpeg picks there.
pub fn keep(probed: &Probed, choice: Option<&AudioChoice>, muxer: &str) -> Option<Kept> {
    if matches!(probed.container, Container::HlsTs | Container::HlsFmp4) {
        return None;
    }
    let tracks = &probed.audio_tracks;
    let main = main_audio(tracks);
    let chosen = choice.and_then(|choice| chosen_audio(tracks, choice));
    let audio = chosen.or(main);
    let missing = choice
        .filter(|_| chosen.is_none())
        .zip(main)
        .map(|(choice, main)| MissingAudio {
            wanted: choice.language.clone(),
            kept: tracks[main].language.clone(),
        });
    let text = text_subtitles(muxer);
    let subtitles = (0..probed.subtitles.len())
        .filter(|&i| text.contains(&probed.subtitles[i].as_str()))
        .collect();
    Some(Kept {
        audio,
        subtitles,
        missing,
    })
}

impl Kept {
    /// ffmpeg's options for keeping only these tracks and the video. The
    /// video can be missing, and cover art doesn't count as one.
    pub fn args(&self) -> Vec<String> {
        let audio = self.audio.map(|i| format!("0:a:{i}"));
        let subtitles = self.subtitles.iter().map(|i| format!("0:s:{i}"));
        std::iter::once("0:V:0?".to_string())
            .chain(audio)
            .chain(subtitles)
            .flat_map(|track| ["-map".to_string(), track])
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Tracks by language, "" for none, with `*` after the default one.
    fn tracks(languages: &[&str]) -> Vec<AudioTrack> {
        languages
            .iter()
            .map(|text| {
                let language = text.trim_end_matches('*');
                AudioTrack {
                    codec: "ac3".into(),
                    language: (!language.is_empty()).then(|| language.into()),
                    title: None,
                    default: text.ends_with('*'),
                    layout: None,
                }
            })
            .collect()
    }

    fn probed(audio: &[&str], subtitles: &[&str]) -> Probed {
        Probed {
            container: Container::Mkv,
            video: None,
            interlaced: false,
            hdr: false,
            audio: None,
            audio_tracks: tracks(audio),
            subtitles: subtitles.iter().map(|s| s.to_string()).collect(),
            duration: None,
        }
    }

    fn choice(language: &str, track: usize, of: usize) -> AudioChoice {
        AudioChoice {
            language: (!language.is_empty()).then(|| language.into()),
            track,
            of,
        }
    }

    fn kept(audio: &[&str], choice: &AudioChoice) -> (Option<usize>, bool) {
        let kept = keep(&probed(audio, &[]), Some(choice), "matroska").unwrap();
        (kept.audio, kept.missing.is_some())
    }

    #[test]
    fn without_a_choice_the_main_track_stays() {
        let main = |audio: &[&str]| keep(&probed(audio, &[]), None, "matroska").unwrap().audio;
        assert_eq!(main(&["eng", "nld*"]), Some(1));
        assert_eq!(main(&["eng", "nld"]), Some(0));
        assert_eq!(main(&[]), None);
    }

    #[test]
    fn the_language_counts_and_not_the_place() {
        let dutch = choice("nld", 1, 2);
        assert_eq!(kept(&["eng*", "nld"], &dutch), (Some(1), false));
        assert_eq!(kept(&["nld*", "eng"], &dutch), (Some(0), false));
        assert_eq!(kept(&["fra*", "eng", "nld"], &dutch), (Some(2), false));
    }

    #[test]
    fn a_place_past_the_last_track_goes_by_the_language() {
        assert_eq!(
            kept(&["eng*", "nld"], &choice("nld", 2, 2)),
            (Some(1), false)
        );
    }

    #[test]
    fn a_language_goes_by_several_tags() {
        for tag in ["dut", "nl", "NLD", "nl-BE"] {
            assert_eq!(
                kept(&["eng*", "fra", tag], &choice("nld", 1, 2)),
                (Some(2), false),
                "{tag}"
            );
        }
        assert_eq!(
            kept(&["eng*", "tlh"], &choice("tlh", 0, 3)),
            (Some(1), false)
        );
        let mut seen = std::collections::HashSet::new();
        assert!(LANGUAGES
            .iter()
            .flat_map(|tags| *tags)
            .all(|tag| seen.insert(tag)));
    }

    #[test]
    fn of_several_tracks_in_the_language_the_same_place_wins_and_then_the_default() {
        // The second English track is a commentary.
        assert_eq!(
            kept(&["eng*", "eng", "fra"], &choice("eng", 1, 3)),
            (Some(1), false)
        );
        assert_eq!(
            kept(&["fra", "eng", "eng*"], &choice("eng", 0, 2)),
            (Some(2), false)
        );
        assert_eq!(
            kept(&["fra*", "eng", "eng"], &choice("eng", 0, 2)),
            (Some(1), false)
        );
        assert_eq!(
            kept(&["eng*", "eng"], &choice("eng", 0, 3)),
            (Some(0), false)
        );
    }

    #[test]
    fn an_episode_without_the_language_keeps_its_main_audio_and_says_so() {
        let kept = keep(
            &probed(&["fra", "eng*"], &[]),
            Some(&choice("nld", 0, 2)),
            "matroska",
        );
        let kept = kept.unwrap();
        assert_eq!(kept.audio, Some(1));
        let missing = MissingAudio {
            wanted: Some("nld".into()),
            kept: Some("eng".into()),
        };
        assert_eq!(kept.missing, Some(missing));
        // Nothing to say about an episode without any audio.
        let silent = keep(&probed(&[], &[]), Some(&choice("nld", 0, 2)), "matroska").unwrap();
        assert_eq!((silent.audio, silent.missing), (None, None));
    }

    #[test]
    fn without_a_language_the_place_counts_when_the_tracks_match() {
        let second = choice("", 1, 2);
        assert_eq!(kept(&["", ""], &second), (Some(1), false));
        assert_eq!(kept(&["", "", ""], &second), (Some(0), true));
        assert_eq!(kept(&["eng", "nld"], &second), (Some(0), true));
    }

    #[test]
    fn only_text_subtitles_the_file_can_hold_stay() {
        let film = probed(
            &["eng"],
            &[
                "hdmv_pgs_subtitle",
                "subrip",
                "ass",
                "mov_text",
                "webvtt",
                "dvd_subtitle",
            ],
        );
        let subtitles = |muxer| keep(&film, None, muxer).unwrap().subtitles;
        assert_eq!(subtitles("matroska"), [1, 2, 4]);
        assert_eq!(subtitles("webm"), [4]);
        assert_eq!(subtitles("mp4"), [3]);
        assert_eq!(subtitles("mov"), [3]);
        assert!(subtitles("mpegts").is_empty());
    }

    #[test]
    fn ffmpeg_picks_the_tracks_of_an_hls_stream() {
        let mut stream = probed(&["", ""], &[]);
        stream.container = Container::HlsTs;
        assert_eq!(keep(&stream, Some(&choice("eng", 0, 2)), "matroska"), None);
    }

    #[test]
    fn the_arguments_name_each_track() {
        let kept = |audio, subtitles| Kept {
            audio,
            subtitles,
            missing: None,
        };
        assert_eq!(
            kept(Some(2), vec![0, 3]).args().join(" "),
            "-map 0:V:0? -map 0:a:2 -map 0:s:0 -map 0:s:3"
        );
        assert_eq!(kept(None, vec![]).args().join(" "), "-map 0:V:0?");
    }
}
