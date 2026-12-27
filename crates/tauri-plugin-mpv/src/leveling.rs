// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Evening out the volume, with audio filters mpv runs the sound through.

use serde::Deserialize;

/// How the volume is evened out, as the frontend names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Leveling {
    /// The sound as it is.
    Off,
    /// Brings everything to about the same level over a few seconds, so one
    /// channel or video isn't much louder than the next.
    Same,
    /// Does the same within a moment, which also brings quiet speech up and
    /// loud effects down.
    Speech,
}

impl Leveling {
    /// mpv's `af` for it.
    ///
    /// Sound over -40 dB is turned down towards that, and then all of it is
    /// turned up, so both end up about as loud. Only the speed and how much
    /// differ. The limiter catches what comes before the first has reacted.
    /// The values were measured on the sound of Sintel, Tears of Steel and
    /// Big Buck Bunny. The same film played 18 dB louder ends up 4.5 dB apart
    /// with `Same`, and 2.4 dB with `Speech`.
    ///
    /// FFmpeg's own loudness filters, `dynaudnorm` and `loudnorm`, look
    /// seconds ahead, which would hold up the start of every live channel.
    pub fn filters(self) -> String {
        let (ratio, attack, release, makeup) = match self {
            Leveling::Off => return String::new(),
            Leveling::Same => (4, 200, 4000, 7.94),
            Leveling::Speech => (8, 15, 500, 10.0),
        };
        format!(
            "lavfi=[acompressor=threshold=0.01:ratio={ratio}:attack={attack}:release={release}\
             :makeup={makeup}:knee=6:detection=rms:link=maximum,\
             alimiter=limit=0.7:attack=5:release=100:level=0]"
        )
    }
}
