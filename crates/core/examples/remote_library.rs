// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Times what a device does when a controller asks for its library, with the
//! memory each step takes. The first run saves the library it reads to the
//! file it's given.
//!
//!     cargo run --release -p mvp-core --example remote_library -- /tmp/library.db

use base64::Engine;
use mvp_core::cache::store::CacheStore;
use mvp_core::models::channel::Channel;
use mvp_core::models::playlist::{Provider, ProviderType};
use mvp_core::remote::library::{unpack, MAX_UNPACKED, PIECE_BYTES};
use mvp_core::remote::message::{encode, Message};
use std::alloc::{GlobalAlloc, Layout, System};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::time::Instant;

/// Counts the bytes Rust holds, and the most it held.
struct Counting;
static HELD: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

// SAFETY: every call goes to the system's allocator as it came.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let held = HELD.fetch_add(layout.size(), Relaxed) + layout.size();
        PEAK.fetch_max(held, Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        HELD.fetch_sub(layout.size(), Relaxed);
        unsafe { System.dealloc(at, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn step<T>(name: &str, run: impl FnOnce() -> T) -> T {
    let before = HELD.load(Relaxed);
    PEAK.store(before, Relaxed);
    let start = Instant::now();
    let out = run();
    let ms = start.elapsed().as_secs_f64() * 1e3;
    let mb = |bytes: &AtomicUsize| bytes.load(Relaxed) as f64 / 1e6;
    println!(
        "{name:<28}{ms:>9.1} ms   holds {:>6.1} MB   at most {:>6.1} MB",
        mb(&HELD),
        mb(&PEAK)
    );
    out
}

/// Saves a library like a real one: 185,000 channels of four providers, with
/// made-up logins.
fn build(path: &Path) {
    let store = CacheStore::open(path).unwrap();
    let mut seed = 7u64;
    let mut rnd = move |n: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % n
    };
    const WORDS: [&str; 24] = [
        "Night", "River", "Last", "The", "Golden", "Storm", "City", "House", "Lost", "Dark",
        "Blue", "Return", "King", "Queen", "Secret", "Island", "Winter", "Summer", "Road", "Sport",
        "News", "Planet", "Dream", "Code",
    ];
    let counts = [
        (5_900, 49_700, 12_000),
        (4_100, 46_000, 11_000),
        (6_050, 39_184, 10_700),
        (0, 0, 12),
    ];
    let mut n = 0u64;
    for (p, (live, movies, series)) in counts.into_iter().enumerate() {
        let id = format!("xt-18f2a{p}c9d");
        let host = format!("http://line{p}.panel{p}.example:8080");
        let provider = Provider {
            id: id.clone(),
            name: format!("Provider {p}"),
            provider_type: ProviderType::Xtream,
            url: host.clone(),
            username: Some("user1".into()),
            password: Some("s3cret".into()),
            last_updated: None,
            channel_count: live + movies + series,
            epg_url: Some(format!("{host}/xmltv.php?username=user1&password=s3cret")),
        };
        store.upsert_provider(&provider).unwrap();
        let mut channels = Vec::new();
        for (kind, count, groups) in [
            ("live", live, 130),
            ("movie", movies, 26),
            ("series", series, 26),
        ] {
            for _ in 0..count {
                n += 1;
                let title = (0..3)
                    .map(|_| WORDS[rnd(24) as usize])
                    .collect::<Vec<_>>()
                    .join(" ");
                let hex = format!(
                    "{:08x}{:08x}{:08x}",
                    rnd(u32::MAX as u64),
                    rnd(u32::MAX as u64),
                    rnd(u32::MAX as u64)
                );
                channels.push(Channel {
                    id: format!("{id}-{kind}-{n}"),
                    name: format!("{title} ({})", 1960 + rnd(66)),
                    url: match kind {
                        "series" => format!("xtream://series/{n}"),
                        "live" => format!("{host}/live/user1longname/s3cretpassword/{n}.ts"),
                        _ => format!("{host}/movie/user1longname/s3cretpassword/{n}.mkv"),
                    },
                    logo_url: match rnd(100) {
                        0..3 => None,
                        3..10 => Some(format!("{host}/images/{hex}.png")),
                        10..80 => Some(format!(
                            "https://image.tmdb.org/t/p/w600_and_h900_bestv2/{hex}.jpg"
                        )),
                        _ => Some(format!(
                            "https://logos{}.example.org/channel/pictures/{hex}.png",
                            rnd(320)
                        )),
                    },
                    group_title: format!("Group {kind} {}", rnd(groups)),
                    tvg_id: (kind == "live" && rnd(10) < 3).then(|| format!("{}.uk", &hex[..9])),
                    is_favorite: rnd(3000) == 0,
                    content_type: kind.into(),
                    sources: if rnd(50) == 0 {
                        vec![format!(
                            "http://backup{p}.example/movie/user1/s3cret/{n}.mkv"
                        )]
                    } else {
                        Vec::new()
                    },
                    ..Channel::default()
                });
            }
        }
        store.save_channels(&id, &channels).unwrap();
    }
}

fn main() {
    let path = std::env::args()
        .nth(1)
        .expect("the file to keep the library in");
    let path = Path::new(&path);
    if !path.exists() {
        build(path);
    }
    let store = CacheStore::open(path).unwrap();
    for _ in 0..3 {
        println!();
        let rows = step("read the rows", || store.library_rows().unwrap());
        let mut library = step("sort and pack them", || rows.pack());
        let (id, _) = store.favorites().unwrap().into_iter().next().unwrap();
        store.toggle_favorite(&id).unwrap();
        let kept = step("reuse it after a favorite", || {
            library.update(store.library_version(), store.favorites().unwrap())
        });
        assert!(kept);
        store.toggle_favorite(&id).unwrap();
        let packed = library.packed();
        step("encode the pieces", || {
            for (seq, piece) in packed.chunks(PIECE_BYTES).enumerate() {
                encode(&Message::LibraryData {
                    re: 1,
                    seq: seq as u32,
                    last: false,
                    size: None,
                    data: base64::engine::general_purpose::STANDARD.encode(piece),
                });
            }
        });
        let json = step("unpack it on the controller", || {
            unpack(&packed, MAX_UNPACKED).unwrap()
        });
        println!(
            "{:.1} MB of JSON, {:.2} MB packed",
            json.len() as f64 / 1e6,
            packed.len() as f64 / 1e6
        );
    }
}
