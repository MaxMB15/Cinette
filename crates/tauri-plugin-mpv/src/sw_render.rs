// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! mpv's frames drawn on the CPU, for picture in picture on iOS.
//!
//! AVKit's picture in picture shows an app's own frames only as sample
//! buffers, and iOS stops an app that uses the GPU in the background, where
//! picture in picture mostly plays. So while it's on, mpv swaps its Metal
//! output for the software one of its render API. The decoder stays in
//! hardware and copies its frames to memory. mpv draws the subtitles too.
//!
//! The render API allows one call at a time, and none to the rest of mpv from
//! the thread that draws, so a thread of its own does nothing else.

use crate::lock::lock_or_recover;
use libmpv2::Mpv;
use libmpv2_sys as sys;
use std::ffi::{c_int, c_void};
use std::ptr;
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;

/// Where the frames go.
pub(crate) trait FrameSink: Send {
    /// Shows a frame. `draw` fills a buffer of `width` by `height` pixels of
    /// 4 bytes, blue, green and red first, and says whether it could. It takes
    /// the buffer's address and the length of a row in bytes, which are best
    /// as multiples of 64.
    fn show(&mut self, draw: &mut dyn FnMut(Canvas) -> bool);
}

/// A buffer for one frame.
pub(crate) struct Canvas {
    pub(crate) pixels: *mut c_void,
    pub(crate) stride: usize,
    pub(crate) width: i32,
    pub(crate) height: i32,
}

/// What wakes the thread.
#[derive(Default)]
struct Signal {
    state: Mutex<Wake>,
    changed: Condvar,
}

#[derive(Default)]
struct Wake {
    /// mpv may have a new frame.
    frame: bool,
    stop: bool,
}

impl Signal {
    fn set(&self, change: impl FnOnce(&mut Wake)) {
        change(&mut lock_or_recover(&self.state));
        self.changed.notify_one();
    }

    /// Waits for a change and takes it.
    fn take(&self) -> Wake {
        let state = lock_or_recover(&self.state);
        let mut state = self
            .changed
            .wait_while(state, |wake| !(wake.frame || wake.stop))
            .unwrap_or_else(|p| p.into_inner());
        std::mem::take(&mut *state)
    }
}

/// mpv calls this from its own threads. It must not call mpv.
unsafe extern "C" fn on_update(signal: *mut c_void) {
    // SAFETY: `SoftwareOutput` keeps the signal until the context is freed,
    // after which mpv no longer calls this.
    unsafe { &*signal.cast::<Signal>() }.set(|wake| wake.frame = true);
}

/// The render context's address, for the thread that draws.
struct Context(*mut sys::mpv_render_context);
// SAFETY: a render context isn't tied to a thread. Only the drawing thread
// uses it until that thread ends.
unsafe impl Send for Context {}

/// mpv options while the frames are drawn here, with what they go back to.
struct Swapped {
    name: &'static str,
    before: String,
}

/// mpv's software output. `stop` puts back the output it replaced.
pub(crate) struct SoftwareOutput {
    context: *mut sys::mpv_render_context,
    signal: Arc<Signal>,
    thread: Option<JoinHandle<()>>,
    swapped: Vec<Swapped>,
}

// SAFETY: see `Context`. This only touches the context once the thread ended.
unsafe impl Send for SoftwareOutput {}
// SAFETY: nothing works through a shared reference but the signal.
unsafe impl Sync for SoftwareOutput {}

/// How many frames the decoder may fail on before mpv gives up on hardware
/// decoding. A new output restarts the decoder between two keyframes, and
/// mpv's own limit of 3 runs out before it has gone back to one.
const PATIENT_DECODER: &str = "600";

impl SoftwareOutput {
    /// Draws the frames of `mpv` into `sink` from now on. It has to stop
    /// before `mpv` goes.
    pub(crate) fn start(mpv: &Mpv, sink: impl FrameSink + 'static) -> Result<Self, String> {
        let mut context = ptr::null_mut();
        let mut params = [
            param(sys::mpv_render_param_type_MPV_RENDER_PARAM_API_TYPE, sys::MPV_RENDER_API_TYPE_SW.as_ptr().cast_mut().cast()),
            param(sys::mpv_render_param_type_MPV_RENDER_PARAM_INVALID, ptr::null_mut()),
        ];
        // SAFETY: the parameters end with an invalid one, and mpv copies them.
        let error = unsafe {
            sys::mpv_render_context_create(&mut context, mpv.ctx.as_ptr(), params.as_mut_ptr())
        };
        if error < 0 {
            return Err(format!("mpv_render_context_create: {error}"));
        }
        let signal = Arc::new(Signal::default());
        // SAFETY: `signal` lives until `stop` has freed the context.
        unsafe {
            sys::mpv_render_context_set_update_callback(
                context,
                Some(on_update),
                Arc::as_ptr(&signal).cast_mut().cast(),
            );
        }
        let mut output = Self {
            context,
            signal: signal.clone(),
            thread: None,
            swapped: Vec::new(),
        };
        let drawing = Context(context);
        output.thread = Some(
            std::thread::Builder::new()
                .name("mpv-sw-render".into())
                .spawn(move || draw_frames(drawing, &signal, sink))
                .map_err(|e| format!("spawn the drawing thread: {e}"))?,
        );
        if let Err(e) = output.swap_in(mpv) {
            // Puts back what did change.
            output.stop(mpv);
            return Err(e);
        }
        Ok(output)
    }

    /// Has mpv draw through the context.
    fn swap_in(&mut self, mpv: &Mpv) -> Result<(), String> {
        // Frames in hardware memory can't be read here, so the decoder copies.
        let copying = match mpv.get_property::<String>("hwdec").as_deref() {
            Ok("no") => "no",
            _ => "videotoolbox-copy",
        };
        // `vo` goes last, since setting it restarts the output and the decoder.
        // mpv hands a frame over `video-timing-offset` seconds early for a
        // display to wait for. Nothing waits here, and with the usual 0.05
        // every fifth frame of a 50 fps stream came too late.
        for (name, value) in [
            ("hwdec-software-fallback", PATIENT_DECODER),
            ("video-timing-offset", "0.01"),
            ("hwdec", copying),
            ("vo", "libmpv"),
        ] {
            let before = mpv
                .get_property::<String>(name)
                .map_err(|e| format!("read {name}: {e}"))?;
            mpv.set_property(name, value)
                .map_err(|e| format!("set {name}: {e}"))?;
            self.swapped.push(Swapped { name, before });
        }
        Ok(())
    }

    /// Gives `mpv` its own output back.
    pub(crate) fn stop(mut self, mpv: &Mpv) {
        // In the same order, so the output comes back with the rest in place.
        for Swapped { name, before } in std::mem::take(&mut self.swapped) {
            // mpv has a decoder to restart here too, so the patience stays.
            if name == "hwdec-software-fallback" {
                continue;
            }
            if let Err(e) = mpv.set_property(name, before.as_str()) {
                tracing::warn!("[MPV] putting back {name} failed: {e}");
            }
        }
    }
}

impl Drop for SoftwareOutput {
    fn drop(&mut self) {
        self.signal.set(|wake| wake.stop = true);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        // SAFETY: the thread that drew has ended, and `start` made sure mpv is
        // still there.
        unsafe { sys::mpv_render_context_free(self.context) };
    }
}

fn param(type_: sys::mpv_render_param_type, data: *mut c_void) -> sys::mpv_render_param {
    sys::mpv_render_param { type_, data }
}

/// The drawing thread.
fn draw_frames(context: Context, signal: &Signal, mut sink: impl FrameSink) {
    let context = context.0;
    loop {
        let wake = signal.take();
        if wake.stop {
            return;
        }
        // SAFETY: the context lives until this thread ends.
        let updated = unsafe { sys::mpv_render_context_update(context) };
        if updated & u64::from(sys::mpv_render_update_flag_MPV_RENDER_UPDATE_FRAME) != 0 {
            sink.show(&mut |canvas| draw(context, canvas));
            // SAFETY: as above.
            unsafe { sys::mpv_render_context_report_swap(context) };
        }
    }
}

/// Has mpv draw its current frame into `canvas`, with black bars where the
/// shapes differ.
fn draw(context: *mut sys::mpv_render_context, canvas: Canvas) -> bool {
    let mut size: [c_int; 2] = [canvas.width, canvas.height];
    let mut stride = canvas.stride;
    // The sink shows it right away, so mpv must not wait for its time.
    let mut wait: c_int = 0;
    let mut params = [
        param(sys::mpv_render_param_type_MPV_RENDER_PARAM_SW_SIZE, size.as_mut_ptr().cast()),
        param(sys::mpv_render_param_type_MPV_RENDER_PARAM_SW_FORMAT, c"bgr0".as_ptr().cast_mut().cast()),
        param(sys::mpv_render_param_type_MPV_RENDER_PARAM_SW_STRIDE, ptr::from_mut(&mut stride).cast()),
        param(sys::mpv_render_param_type_MPV_RENDER_PARAM_SW_POINTER, canvas.pixels),
        param(sys::mpv_render_param_type_MPV_RENDER_PARAM_BLOCK_FOR_TARGET_TIME, ptr::from_mut(&mut wait).cast()),
        param(sys::mpv_render_param_type_MPV_RENDER_PARAM_INVALID, ptr::null_mut()),
    ];
    // SAFETY: each parameter has the type its kind asks for, and `canvas`
    // holds `stride` times `height` bytes.
    let error = unsafe { sys::mpv_render_context_render(context, params.as_mut_ptr()) };
    if error < 0 {
        tracing::trace!("[MPV] drawing a frame failed: {error}");
    }
    error >= 0
}

/// The size to draw frames of `shape` at in a window of `window` pixels, which
/// is 0 by 0 before it's known. No side is over [`LONGEST`], since every pixel
/// costs time on the CPU, and both are even, as video sizes are.
pub(crate) fn draw_size(shape: f64, window: (i32, i32)) -> (i32, i32) {
    let longest = match window.0.max(window.1) {
        side if side <= 0 => LONGEST,
        side => side.clamp(SHORTEST, LONGEST),
    };
    let side = f64::from(longest);
    let (width, height) = if shape >= 1.0 { (side, side / shape) } else { (side * shape, side) };
    let even = |side: f64| ((side / 2.0).round() as i32).max(1) * 2;
    (even(width), even(height))
}

const LONGEST: i32 = 1280;
const SHORTEST: i32 = 480;

#[cfg(test)]
#[path = "sw_render_tests.rs"]
mod tests;
