// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

use super::*;
use crate::test_support::{player, wait_until, y4m, MediaDir};

/// A frame's width and height, and the color of its first pixel.
type Shown = (i32, i32, [u8; 3]);

/// Keeps what it's shown.
struct FakeSink {
    size: Arc<Mutex<(i32, i32)>>,
    shown: Arc<Mutex<Vec<Shown>>>,
}

impl FrameSink for FakeSink {
    fn show(&mut self, draw: &mut dyn FnMut(Canvas) -> bool) {
        let (width, height) = *self.size.lock().unwrap();
        let stride = width as usize * 4;
        let mut pixels = vec![0xAAu8; stride * height as usize];
        let drawn = draw(Canvas {
            pixels: pixels.as_mut_ptr().cast(),
            stride,
            width,
            height,
        });
        assert!(drawn, "mpv draws the frame");
        let first = [pixels[0], pixels[1], pixels[2]];
        self.shown.lock().unwrap().push((width, height, first));
    }
}

fn property(mpv: &Mpv, name: &str) -> String {
    mpv.get_property::<String>(name).unwrap()
}

#[test]
fn draws_the_frames_until_it_stops_and_gives_the_output_back() {
    let media = MediaDir::new();
    let path = media.file("blank.y4m", &y4m(20));
    let mpv = player(&[("hwdec", "auto")]);
    mpv.command("loadfile", &[&path]).unwrap();
    wait_until("the video to play", || {
        mpv.get_property::<f64>("time-pos").is_ok_and(|at| at > 0.0)
    });
    let offset = property(&mpv, "video-timing-offset");

    let size = Arc::new(Mutex::new((64, 36)));
    let shown = Arc::new(Mutex::new(Vec::new()));
    let sink = FakeSink { size: size.clone(), shown: shown.clone() };
    let output = SoftwareOutput::start(&mpv, sink).unwrap();
    wait_until("some frames", || shown.lock().unwrap().len() > 3);
    assert_eq!(property(&mpv, "current-vo"), "libmpv");
    assert_eq!(property(&mpv, "hwdec"), "videotoolbox-copy");
    let (width, height, pixel) = shown.lock().unwrap()[0];
    assert_eq!((width, height), (64, 36));
    assert_ne!(pixel, [0xAA; 3]);

    // The window can change size at any time.
    *size.lock().unwrap() = (32, 18);
    wait_until("a frame at the new size", || {
        shown.lock().unwrap().last().unwrap().0 == 32
    });

    output.stop(&mpv);
    assert_eq!(property(&mpv, "vo"), "null");
    assert_eq!(property(&mpv, "hwdec"), "auto");
    assert_eq!(property(&mpv, "video-timing-offset"), offset);
    let after = shown.lock().unwrap().len();
    wait_until("the video to go on", || property(&mpv, "current-vo") == "null");
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert_eq!(shown.lock().unwrap().len(), after);
}

#[test]
fn leaves_hardware_decoding_off() {
    let mpv = player(&[("hwdec", "no")]);
    let sink = FakeSink { size: Default::default(), shown: Default::default() };
    let output = SoftwareOutput::start(&mpv, sink).unwrap();
    assert_eq!(property(&mpv, "hwdec"), "no");
    output.stop(&mpv);
}

#[test]
fn only_one_draws_at_a_time() {
    let mpv = player(&[]);
    let sink = || FakeSink { size: Default::default(), shown: Default::default() };
    let output = SoftwareOutput::start(&mpv, sink()).unwrap();
    assert!(SoftwareOutput::start(&mpv, sink()).is_err());
    output.stop(&mpv);
}

#[test]
fn frames_fit_the_window_in_the_videos_shape() {
    let wide = 16.0 / 9.0;
    assert_eq!(draw_size(wide, (960, 540)), (960, 540));
    assert_eq!(draw_size(wide, (540, 960)), (960, 540));
    assert_eq!(draw_size(0.5, (400, 800)), (400, 800));
    assert_eq!(draw_size(1.0, (600, 600)), (600, 600));
}

#[test]
fn frames_are_neither_too_large_nor_too_small() {
    let wide = 16.0 / 9.0;
    assert_eq!(draw_size(wide, (0, 0)), (1280, 720));
    assert_eq!(draw_size(wide, (4000, 2250)), (1280, 720));
    assert_eq!(draw_size(wide, (100, 56)), (480, 270));
    assert_eq!(draw_size(2.39, (1280, 536)), (1280, 536));
}
