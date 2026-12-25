// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

use crate::downloads::recording::StreamError;
use crate::downloads::tracks::Kept;

/// The ffmpeg muxer for each container extension. Any other extension gets
/// [`DEFAULT_MUXER`]. scripts/build-ffmpeg.sh builds only these muxers and
/// [`DEFAULT_MUXER`].
const CONTAINER_MUXERS: &[(&str, &str)] = &[
    ("mp4", "mp4"),
    ("m4v", "mp4"),
    ("mov", "mov"),
    ("ts", "mpegts"),
    ("mpegts", "mpegts"),
    ("m2ts", "mpegts"),
    ("webm", "webm"),
    ("avi", "avi"),
];

/// The muxer for MKV and for any extension not in [`CONTAINER_MUXERS`].
const DEFAULT_MUXER: &str = "matroska";

/// Map a container extension to the ffmpeg muxer (`-f`) name. We pass this
/// explicitly because the download writes to a temporary `.part` file whose
/// extension ffmpeg cannot use to guess the output format (it would fail with
/// "Unable to choose an output format ... Invalid argument").
pub fn muxer_for_container(container: &str) -> &'static str {
    let ext = container.trim_start_matches('.').to_ascii_lowercase();
    CONTAINER_MUXERS
        .iter()
        .find(|(name, _)| *name == ext)
        .map_or(DEFAULT_MUXER, |&(_, muxer)| muxer)
}

/// Extract the final container extension from a `.part` destination path,
/// e.g. `/dl/Show/S01E01.mkv.part` → `mkv`. Falls back to `mkv` when there is
/// no usable extension.
pub fn container_from_part_path(dest_path: &str) -> &str {
    let final_path = dest_path.strip_suffix(".part").unwrap_or(dest_path);
    match final_path.rsplit_once('.') {
        // Guard against a dot that belongs to a directory rather than the file.
        Some((_, ext)) if !ext.is_empty() && !ext.contains('/') => ext,
        _ => "mkv",
    }
}

/// Build the ffmpeg argument vector for a stream-copy download.
/// `dest_part` is the temporary `.part` path written during download.
/// `container` is the final file extension (e.g. `mkv`, `mp4`) used to select
/// the output muxer explicitly via `-f`. Without `kept`, ffmpeg picks the
/// tracks: one video, one audio and at most one subtitle track.
pub fn build_ffmpeg_args(
    url: &str,
    dest_part: &str,
    container: &str,
    kept: Option<&Kept>,
) -> Vec<String> {
    // Stop trying again once the waits add up to more than 3 seconds. ffmpeg
    // goes through these waits several times for one file, so a source that's
    // gone for good takes from 16 seconds to about a minute to fail.
    let input = if is_http(url) {
        ["-reconnect_delay_total_max", "3"].map(String::from).into()
    } else {
        Vec::new()
    };
    // `MissingPart` needs the warnings.
    let output = kept.map(Kept::args).unwrap_or_default();
    stream_copy_args(url, dest_part, container, "warning", &input, &output)
}

/// How ffmpeg picks an HTTP stream up again. It refuses to open any other kind
/// of stream with these.
const HTTP_OPTIONS: [&str; 6] = [
    // Pick a file up where the connection broke off. That needs a server
    // that takes byte ranges, and ffmpeg doesn't retry a broken HLS
    // segment at all. There's no `-reconnect_streamed`: from a server
    // without ranges it starts again at the first byte, which writes the
    // start of the file twice, or loops for good when the server gave no
    // size. There's no `-reconnect_at_eof` either. It takes the normal end
    // of every file and HLS playlist for a drop and keeps retrying for
    // close to a minute.
    "-reconnect",
    "1",
    "-reconnect_delay_max",
    "30",
    // Connect again when connecting fails with a network error. ffmpeg
    // 8.1 to 8.1.3 also needs this to get from the end of a file back to
    // its start, when the server closes connections without saying so.
    "-reconnect_on_network_error",
    "1",
];

fn is_http(url: &str) -> bool {
    let scheme = url.split("://").next().unwrap_or_default();
    scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")
}

/// The ffmpeg arguments for copying the streams of `url` into `dest` without
/// re-encoding them. ffmpeg prints messages from `log_level` up.
/// `input_opts` go before `-i`, so they apply to reading `url`, and
/// `output_opts` go just before `dest`.
pub fn stream_copy_args(
    url: &str,
    dest: &str,
    container: &str,
    log_level: &str,
    input_opts: &[String],
    output_opts: &[String],
) -> Vec<String> {
    let muxer = muxer_for_container(container);
    let mut args: Vec<String> = ["-hide_banner", "-loglevel", log_level]
        .map(String::from)
        .into();
    if is_http(url) {
        args.extend(HTTP_OPTIONS.map(String::from));
    }
    // A stream that sends nothing for 15 seconds counts as dropped, so
    // ffmpeg doesn't wait on it for good. In microseconds.
    args.extend(["-rw_timeout", "15000000"].map(String::from));
    args.extend_from_slice(input_opts);
    args.extend(["-i".into(), url.into(), "-c".into(), "copy".into()]);
    // `+faststart` is a private option of the mp4/mov muxers; applying it to
    // other containers (matroska, mpegts, …) makes ffmpeg error out.
    if muxer == "mp4" || muxer == "mov" {
        args.push("-movflags".into());
        args.push("+faststart".into());
    }
    // Name the output muxer, because ffmpeg can't detect it from the `.part` extension.
    args.push("-f".into());
    args.push(muxer.into());
    // Machine-readable progress on stdout, one key=value per line.
    args.push("-progress".into());
    args.push("pipe:1".into());
    args.push("-nostats".into());
    args.extend_from_slice(output_opts);
    args.push("-y".into());
    args.push(dest.into());
    args
}

/// Watches ffmpeg's messages for a part of the video that it left out.
/// ffmpeg exits with 0 when a source goes away partway, so its exit code
/// doesn't tell.
#[derive(Debug, Default)]
pub struct MissingPart {
    reconnecting: bool,
    line: Option<String>,
}

impl MissingPart {
    /// Take in one line that ffmpeg printed.
    pub fn read(&mut self, line: &str) {
        // ffmpeg prints none of these for a video it read to the end, even
        // one with damaged data or a connection that dropped and came back:
        // - An input that failed rather than ended. An error the app doesn't
        //   know, such as invalid data, is in the video itself.
        // - A piece of an MP4 that its index lists and ffmpeg couldn't reach.
        // - An HLS segment that ffmpeg gave up on.
        // - A server that refused to go on after a drop. ffmpeg takes that
        //   for the end of the video. Without the drop it's harmless, as for
        //   an HLS variant that's missing.
        // - A file with nothing in it.
        self.reconnecting |= line.contains("Will reconnect at");
        let missing = line.contains("Error during demuxing")
            && StreamError::classify(line).is_some()
            || line.contains("partial file")
            || line.contains("failed too many times, skipping")
            || self.reconnecting && line.contains("HTTP error")
            || line.contains("Output file is empty");
        if missing && self.line.is_none() {
            self.line = Some(line.trim().to_string());
        }
    }

    /// The error to save when a part is missing: what happened in plain
    /// words, and then the line from ffmpeg that says so.
    pub fn error(&self) -> Option<String> {
        self.line
            .as_ref()
            .map(|line| format!("Part of the video couldn't be downloaded.\n{line}"))
    }
}

/// A parsed snapshot from ffmpeg's `-progress` stream. ffmpeg emits a block of
/// `key=value` lines terminated by `progress=continue` or `progress=end`.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct ProgressUpdate {
    pub total_size: Option<i64>,
    pub out_time_ms: Option<i64>,
    pub done: bool,
}

/// Fold a single `key=value` line into an accumulating ProgressUpdate.
/// Returns true when the block is complete (`progress=continue|end`).
pub fn fold_progress_line(acc: &mut ProgressUpdate, line: &str) -> bool {
    let line = line.trim();
    let Some((key, value)) = line.split_once('=') else {
        return false;
    };
    match key {
        "total_size" => acc.total_size = value.parse().ok(),
        "out_time_ms" => acc.out_time_ms = value.parse().ok(),
        "progress" => {
            acc.done = value == "end";
            return true;
        }
        _ => {}
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_http_streams_get_the_reconnect_options() {
        let reconnects = |url: &str| {
            let args = build_ffmpeg_args(url, "/d/a.ts.part", "ts", None);
            assert!(args.windows(2).any(|w| w == ["-rw_timeout", "15000000"]));
            args.iter().filter(|a| a.starts_with("-reconnect")).count()
        };
        assert_eq!(reconnects("http://h/a.ts"), 4);
        assert_eq!(reconnects("HTTPS://h/a.ts"), 4);
        for url in ["udp://@239.0.0.1:1234", "rtmp://h/live/a", "rtsp://h/a"] {
            assert_eq!(reconnects(url), 0, "{url}");
        }
    }

    #[test]
    fn args_use_stream_copy_and_progress_pipe() {
        let args = build_ffmpeg_args("http://h/movie/u/p/1.mkv", "/tmp/1.mkv.part", "mkv", None);
        let joined = args.join(" ");
        assert!(joined.contains("-c copy"));
        assert!(joined.contains("-progress pipe:1"));
        assert!(joined.contains("-reconnect 1"));
        // Explicit muxer so the ".part" extension doesn't break detection.
        assert!(joined.contains("-f matroska"));
        // faststart must NOT be present for a matroska container.
        assert!(!joined.contains("-movflags"));
        assert_eq!(args.last().unwrap(), "/tmp/1.mkv.part");
        // URL is the argument right after -i.
        let i = args.iter().position(|a| a == "-i").unwrap();
        assert_eq!(args[i + 1], "http://h/movie/u/p/1.mkv");
    }

    #[test]
    fn names_the_tracks_to_keep_just_before_the_file() {
        let kept = Kept {
            audio: Some(1),
            subtitles: vec![],
            missing: None,
        };
        let args = build_ffmpeg_args("http://h/1.mkv", "/tmp/1.mkv.part", "mkv", Some(&kept));
        let joined = args.join(" ");
        assert!(
            joined.ends_with("-map 0:V:0? -map 0:a:1 -y /tmp/1.mkv.part"),
            "{joined}"
        );
    }

    #[test]
    fn places_extra_options_around_the_input() {
        let args = stream_copy_args(
            "http://h/live/u/p/1.ts",
            "/dl/a.ts",
            "ts",
            "error",
            &["-stats_period".into(), "5".into()],
            &["-t".into(), "60".into()],
        );
        let pos = |flag: &str| args.iter().position(|a| a == flag).unwrap();
        assert_eq!(args[pos("-loglevel") + 1], "error");
        assert_eq!(pos("-stats_period") + 2, pos("-i"));
        assert!(pos("-t") > pos("-i"));
        assert_eq!(args[pos("-t") + 1], "60");
        assert_eq!(args.last().unwrap(), "/dl/a.ts");
    }

    #[test]
    fn does_not_reconnect_when_a_file_ends() {
        let args = build_ffmpeg_args("http://h/movie/u/p/1.m3u8", "/tmp/1.mkv.part", "mkv", None);
        assert!(!args.iter().any(|a| a == "-reconnect_at_eof"));
        assert!(args.windows(2).any(|w| w[0] == "-reconnect" && w[1] == "1"));
    }

    #[test]
    fn gives_up_on_a_source_that_sends_nothing_or_stays_away() {
        let args = build_ffmpeg_args("http://h/movie/u/p/1.ts", "/tmp/1.ts.part", "ts", None);
        let input = args.iter().position(|a| a == "-i").unwrap();
        for (flag, value) in [
            ("-rw_timeout", "15000000"),
            ("-reconnect_on_network_error", "1"),
            ("-reconnect_delay_total_max", "3"),
        ] {
            let at = args.iter().position(|a| a == flag).unwrap();
            assert_eq!(args[at + 1], value, "{flag}");
            assert!(at < input, "{flag}");
        }
    }

    /// What a download's error is after ffmpeg printed `lines`.
    fn missing(lines: &[&str]) -> Option<String> {
        let mut missing = MissingPart::default();
        for line in lines {
            missing.read(line);
        }
        missing.error()
    }

    // The lines below are ffmpeg 8.1.3's own, without its addresses. 8.1.4
    // prints the same ones.
    const DROPPED: &str = "[http @ 0x1] Stream ends prematurely at 876268, should be 1752536";
    const RECONNECT: &str =
        "[http @ 0x1] Will reconnect at 876268 in 0 second(s), error=Input/output error.";

    #[test]
    fn a_source_that_goes_away_leaves_a_part_out() {
        for line in [
            "[in#0/mpegts @ 0x1] Error during demuxing: Input/output error",
            "[in#0/mov,mp4,m4a,3gp,3g2,mj2 @ 0x1] stream 1, offset 0xba3f5: partial file",
            "[in#0/hls @ 0x1] Segment 27 of playlist 0 failed too many times, skipping",
            "[out#0/mpegts @ 0x1] Output file is empty, nothing was encoded(check -ss / -t / \
             -frames parameters if used)",
        ] {
            assert_eq!(
                missing(&[DROPPED, RECONNECT, line, "something else"]),
                Some(format!("Part of the video couldn't be downloaded.\n{line}"))
            );
        }
    }

    #[test]
    fn a_server_that_refuses_to_go_on_after_a_drop_leaves_a_part_out() {
        let refused = "[http @ 0x1] HTTP error 403 Forbidden";
        let error = missing(&[DROPPED, RECONNECT, refused]).unwrap();
        assert!(error.ends_with(refused), "{error}");
        // The first line that tells is the one the error names.
        let later = "[in#0/mov,mp4,m4a,3gp,3g2,mj2 @ 0x1] stream 1, offset 0xba3f5: partial file";
        assert_eq!(missing(&[DROPPED, RECONNECT, refused, later]), Some(error));
        // A missing HLS variant gives the same line without a drop.
        assert_eq!(missing(&[refused]), None);
    }

    #[test]
    fn a_whole_video_can_have_warnings() {
        for lines in [
            &[][..],
            // A drop that came back.
            &[DROPPED, RECONNECT],
            // Damage in the video itself, which another try would find again.
            &["[in#0/flv @ 0x1] Packet mismatch 1195853639 1459 765217"],
            &["[h264 @ 0x1] Invalid NAL unit size (1195853639 > 1787)."],
            &["[in#0/avi @ 0x1] corrupt input packet in stream 0"],
            &["[in#0/avi @ 0x1] Error during demuxing: Invalid data found when processing input"],
        ] {
            assert_eq!(missing(lines), None, "{lines:?}");
        }
    }

    #[test]
    fn does_not_start_a_file_again_from_the_first_byte() {
        let args = build_ffmpeg_args("http://h/movie/u/p/1.ts", "/tmp/1.ts.part", "ts", None);
        assert!(!args.iter().any(|a| a == "-reconnect_streamed"));
    }

    #[test]
    fn mp4_container_gets_faststart_and_mp4_muxer() {
        let args = build_ffmpeg_args("http://h/movie/u/p/1.mp4", "/tmp/1.mp4.part", "mp4", None);
        let joined = args.join(" ");
        assert!(joined.contains("-movflags +faststart"));
        assert!(joined.contains("-f mp4"));
    }

    #[test]
    fn mov_container_gets_faststart_and_mov_muxer() {
        let args = build_ffmpeg_args("http://h/movie/u/p/1.mov", "/tmp/1.mov.part", "mov", None);
        let joined = args.join(" ");
        assert!(joined.contains("-movflags +faststart"));
        assert!(joined.contains("-f mov"));
    }

    #[test]
    fn extracts_container_from_part_path() {
        assert_eq!(container_from_part_path("/dl/Show/S01E01.mkv.part"), "mkv");
        assert_eq!(container_from_part_path("/dl/Movie.mp4.part"), "mp4");
        // Already-final path (no .part suffix).
        assert_eq!(container_from_part_path("/dl/Movie.ts"), "ts");
        // No extension → default.
        assert_eq!(container_from_part_path("/dl/noext.part"), "mkv");
        // A dot in a folder name or at the end of the name isn't one.
        assert_eq!(container_from_part_path("/dl/Mr. Robot/E01.part"), "mkv");
        assert_eq!(container_from_part_path("/dl/Movie..part"), "mkv");
    }

    #[test]
    fn maps_containers_to_muxers() {
        assert_eq!(muxer_for_container("mkv"), "matroska");
        assert_eq!(muxer_for_container("mp4"), "mp4");
        assert_eq!(muxer_for_container("mov"), "mov");
        assert_eq!(muxer_for_container("avi"), "avi");
        assert_eq!(muxer_for_container("ts"), "mpegts");
        assert_eq!(muxer_for_container("webm"), "webm");
        assert_eq!(muxer_for_container("unknown"), "matroska");
        assert_eq!(muxer_for_container(".M2TS"), "mpegts");
        assert_eq!(muxer_for_container("M4V"), "mp4");
    }

    #[test]
    fn folds_progress_block() {
        let mut acc = ProgressUpdate::default();
        assert!(!fold_progress_line(&mut acc, "total_size=410000000"));
        assert!(!fold_progress_line(&mut acc, "out_time_ms=41000000"));
        let complete = fold_progress_line(&mut acc, "progress=continue");
        assert!(complete);
        assert_eq!(acc.total_size, Some(410_000_000));
        assert_eq!(acc.out_time_ms, Some(41_000_000));
        assert!(!acc.done);
    }

    #[test]
    fn detects_end() {
        let mut acc = ProgressUpdate::default();
        assert!(fold_progress_line(&mut acc, "progress=end"));
        assert!(acc.done);
    }

    #[test]
    fn other_progress_lines_change_nothing() {
        // ffmpeg reports more than size and time, such as the frame count and
        // speed, and can print a line that is not a key and value.
        let mut acc = ProgressUpdate::default();
        for line in [
            "frame=120",
            "speed=1.5x",
            "bitrate=N/A",
            "",
            "Press [q] to stop",
        ] {
            assert!(!fold_progress_line(&mut acc, line), "{line:?}");
        }
        assert_eq!(acc, ProgressUpdate::default());
    }

    #[test]
    fn the_sidecar_test_runs_the_apps_arguments() {
        // scripts/test-ffmpeg-sidecar.py tests each ffmpeg build with a copy
        // of the arguments a download and a recording use.
        let script = include_str!("../../../../scripts/test-ffmpeg-sidecar.py");
        let download = build_ffmpeg_args("http://URL", "DEST", "mp4", None).join(" ");
        let recording = crate::downloads::recording::ffmpeg_args("http://URL", "DEST", 60).join(" ");
        for line in [
            format!("DOWNLOAD_ARGS = \"{download}\""),
            format!("RECORDING_ARGS = \"{recording}\""),
        ] {
            assert!(
                script.lines().any(|l| l == line),
                "scripts/test-ffmpeg-sidecar.py should have the line {line}"
            );
        }
    }

    #[test]
    fn the_ffmpeg_build_has_every_muxer_a_download_picks() {
        // scripts/build-ffmpeg.sh builds only the muxers on its MUXERS line.
        let script = include_str!("../../../../scripts/build-ffmpeg.sh");
        let built: Vec<&str> = script
            .lines()
            .find_map(|l| l.strip_prefix("MUXERS="))
            .expect("scripts/build-ffmpeg.sh should have a MUXERS= line")
            .split(',')
            .collect();
        let muxers = CONTAINER_MUXERS.iter().map(|&(_, muxer)| muxer);
        for muxer in muxers.chain([DEFAULT_MUXER]) {
            assert!(
                built.contains(&muxer),
                "scripts/build-ffmpeg.sh should build the {muxer} muxer, which muxer_for_container picks"
            );
        }
    }
}
