// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! Thread-safe MPV plugin state.
//! Owns MpvEngine + the platform renderer, coordinates load/fallback.

pub use crate::engine::{MediaInfo, PlayerState};
use crate::engine::MpvEngine;
use crate::idle_inhibit::IdleInhibitor;
use crate::leveling::Leveling;
use crate::lock::lock_or_recover;
use crate::pip::{self, PipAction, PipChange};
use crate::renderer::PlatformRenderer;
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Arc, Mutex, OnceLock,
};

#[cfg(target_os = "macos")]
use crate::macos::{embedded_options, fallback_options, MacosGlRenderer};

#[cfg(target_os = "linux")]
use crate::linux::{
    embedded_options as linux_embedded_options, fallback_options as linux_fallback_options,
    mpv_uses_wayland, LinuxGlRenderer,
};

#[cfg(target_os = "ios")]
use crate::ios::{embedded_options as ios_embedded_options, IosMetalRenderer};

#[cfg(target_os = "android")]
use crate::android::{embedded_options as android_embedded_options, AndroidSurfaceRenderer};

/// A platform renderer and the mpv options it needs.
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) type EmbeddedRenderer = (Box<dyn PlatformRenderer>, Vec<(&'static str, &'static str)>);

/// The error for a subtitle or track change sent for a stream that isn't
/// playing.
pub(crate) const NOT_PLAYING: &str = "the change is for a stream that isn't playing";

/// The subtitles the frontend gave mpv for the item that plays.
#[derive(Clone, Debug, Default, PartialEq)]
struct KeptSubtitles {
    /// The file and whether the frontend draws it (`overlay` in `sub_add`).
    file: Option<(String, bool)>,
    /// mpv's `sub-delay`, in seconds.
    delay: f64,
}

impl KeptSubtitles {
    /// Gives a new mpv instance these subtitles before its first `loadfile`.
    /// `window` is whether mpv plays in a window of its own, where it always
    /// draws them. A failure only costs the subtitles, so the load goes on.
    fn restore(&self, engine: &MpvEngine, window: bool) {
        let Some((path, overlay)) = &self.file else {
            return;
        };
        if let Err(e) = engine.restore_subtitles(path, !overlay || window, self.delay) {
            tracing::warn!("[MPV] restoring subtitles failed: {e}");
        }
    }
}

pub struct MpvState {
    /// Declared before `inner` so it drops first. A renderer's render
    /// context has to be freed before the engine destroys the mpv core.
    renderer: Mutex<Option<Box<dyn PlatformRenderer>>>,
    inner: Mutex<MpvEngine>,
    /// Where the frontend last put the video, in CSS pixels, as x, y, width
    /// and height. Each load makes a new renderer, but the frontend reports
    /// the player area only when the player mounts, when the stream URL
    /// changes and when the player changes size, so a new renderer starts
    /// here. Locked only while `renderer` is held.
    bounds: Mutex<Option<[f64; 4]>>,
    fallback_active: AtomicBool,
    /// Whether the next mpv instance may use hardware decoding. Set from the
    /// Settings toggle on every `load()`; mpv is recreated per load, so a
    /// change applies to the next stream.
    hwdec_enabled: AtomicBool,
    /// How many MiB of the stream behind the position the next mpv instance
    /// keeps, so a live stream can go back, or 0 for the platform's own.
    /// Only Android reads it. Set on every `load()`.
    back_buffer_mib: AtomicU32,
    idle_inhibitor: IdleInhibitor,
    /// Kill flag for the in-flight reconnect monitor thread, if any.
    ///
    /// The watcher created by `crate::reconnect::spawn` owns a libmpv client
    /// handle (`mpv_create_client`). Per the libmpv docs, that handle holds
    /// a STRONG reference to the player core — so even after we drop our
    /// `Mpv` instance, the core stays alive until the client is dropped.
    /// On macOS that leaks the hardware decoder + audio device, causing
    /// `Error while decoding frame (hardware decoding)!` on the next load.
    ///
    /// We trip this flag BEFORE destroying the parent `Mpv` so the watcher
    /// exits the next time it wakes from `wait_event`, dropping its client
    /// and releasing the core.
    reconnect_kill: Mutex<Option<Arc<AtomicBool>>>,
    /// The engine's `live` flag, kept here so setting it doesn't wait for
    /// `inner`.
    live: Arc<AtomicBool>,
    /// Held through each whole `load()` and `stop()`, and while subtitles
    /// change. These are async commands, so without it they can run at once,
    /// and a stop could stop the engine that a newer load had just created.
    /// Nothing on the main thread takes it, so they can still wait on the
    /// main thread while holding it.
    transition: Mutex<()>,
    /// The subtitles for the item that plays. A load that keeps them, such
    /// as a retry or another source for the same item, gives them to the new
    /// mpv instance. Locked after `transition` and before `inner`.
    subtitles: Mutex<KeptSubtitles>,
    /// Whether the video is in the picture in picture window. Set with
    /// `transition` held.
    pip: AtomicBool,
    /// Whether the player page shows, so the video goes back there, hidden
    /// or not, when picture in picture ends.
    visible: AtomicBool,
    /// Hears picture in picture start and end.
    pip_sink: OnceLock<PipSink>,
}

type PipSink = Box<dyn Fn(PipChange) + Send + Sync>;

impl Default for MpvState {
    fn default() -> Self {
        Self::new()
    }
}

impl MpvState {
    pub fn new() -> Self {
        let engine = MpvEngine::new();
        Self {
            live: engine.live.clone(),
            inner: Mutex::new(engine),
            renderer: Mutex::new(None),
            bounds: Mutex::new(None),
            fallback_active: AtomicBool::new(false),
            hwdec_enabled: AtomicBool::new(true),
            back_buffer_mib: AtomicU32::new(0),
            idle_inhibitor: IdleInhibitor::new(),
            reconnect_kill: Mutex::new(None),
            transition: Mutex::new(()),
            subtitles: Mutex::new(KeptSubtitles::default()),
            pip: AtomicBool::new(false),
            visible: AtomicBool::new(true),
            pip_sink: OnceLock::new(),
        }
    }

    /// Trip the current reconnect monitor's kill flag (if one exists) so it
    /// exits on the next event-loop iteration. Must be called BEFORE the
    /// parent `Mpv` is dropped — see the field docstring.
    ///
    /// We recover from a poisoned mutex by taking the inner guard. This entire
    /// teardown path exists specifically to prevent the libmpv-core /
    /// hardware-decoder leak on macOS; silently bailing on a poisoned lock
    /// would re-introduce exactly the bug it's here to prevent.
    fn cancel_reconnect_monitor(&self) {
        if let Some(flag) = lock_or_recover(&self.reconnect_kill).take() {
            flag.store(true, Ordering::Release);
        }
    }

    /// Plays `url` in a new mpv instance. `keep_subtitles` is true when it
    /// plays the same item as before, and the new instance then starts with
    /// the subtitles the last one had. `back_buffer_mib` is how much of the
    /// stream behind the position it keeps, where the platform's own is
    /// `None`.
    pub fn load<R: tauri::Runtime>(
        &self,
        url: &str,
        start_pos: Option<f64>,
        hwdec: bool,
        keep_subtitles: bool,
        back_buffer_mib: Option<u32>,
        app: &tauri::AppHandle<R>,
    ) -> Result<(), String> {
        self.load_with(hwdec, keep_subtitles, back_buffer_mib, || {
            self.load_impl(url, start_pos, app)
        })
    }

    /// The body of `load()`, with the platform setup passed in as `start`.
    /// Tests pass a `start` with a fake renderer and headless options, since
    /// the real one opens a window when it can't embed the video.
    pub(crate) fn load_with(
        &self,
        hwdec: bool,
        keep_subtitles: bool,
        back_buffer_mib: Option<u32>,
        start: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let _transition = lock_or_recover(&self.transition);
        // Trip the old reconnect monitor BEFORE we destroy the parent mpv,
        // so its client handle is dropped on the next loop iteration and the
        // old libmpv core is actually released (see field docstring).
        self.cancel_reconnect_monitor();
        // Take the old renderer OUT of the mutex before dropping it.
        // detach() calls run_on_main(), which blocks the background thread
        // until the main thread processes the closure. The main thread's on_window_event
        // resize handler also needs the renderer mutex — holding the mutex while calling
        // run_on_main causes a deadlock. Dropping outside the lock avoids this.
        let old_renderer = lock_or_recover(&self.renderer).take();
        drop(old_renderer); // calls detach() with renderer mutex RELEASED
        lock_or_recover(&self.inner).stop();
        self.idle_inhibitor.uninhibit();
        self.fallback_active.store(false, Ordering::Release);
        self.hwdec_enabled.store(hwdec, Ordering::Release);
        self.back_buffer_mib
            .store(back_buffer_mib.unwrap_or(0), Ordering::Release);
        if !keep_subtitles {
            *lock_or_recover(&self.subtitles) = KeptSubtitles::default();
        }

        let result = start();
        if result.is_ok() {
            self.idle_inhibitor.inhibit();
        } else {
            // A load can fail after the renderer is attached, such as when
            // mpv rejects the file. Tear down what it set up, in the same
            // order as stop(), so no empty video surface or core is left.
            let renderer = lock_or_recover(&self.renderer).take();
            drop(renderer);
            lock_or_recover(&self.inner).stop();
            self.close_pip();
        }
        // The old stream stopped above, so a failed load leaves nothing
        // playing. Turning the session off also clears its Now Playing info.
        #[cfg(target_os = "ios")]
        crate::ios::set_audio_active(result.is_ok());
        result
    }

    /// The platform's mpv options, with hardware decoding turned off if the
    /// user disabled it.
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "ios", target_os = "android"))]
    fn options(
        &self,
        base: Vec<(&'static str, &'static str)>,
    ) -> Vec<(&'static str, &'static str)> {
        with_hwdec(base, self.hwdec_enabled.load(Ordering::Acquire))
    }

    /// Makes `renderer` the active one and moves its surface to where the
    /// frontend last put the video. Without this, reloading the same stream
    /// leaves the new surface at its starting frame. That's the whole window
    /// on macOS, and a single pixel on Linux, where the video doesn't show.
    ///
    /// The bounds are read with the renderer locked, so a `set_bounds` that
    /// runs after the old renderer is taken out and before this one is
    /// installed still reaches it.
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "ios", target_os = "android"))]
    fn install_renderer(&self, mut renderer: Box<dyn PlatformRenderer>) {
        let replaced = {
            let mut active = lock_or_recover(&self.renderer);
            let bounds = *lock_or_recover(&self.bounds);
            if let Some([x, y, w, h]) = bounds {
                renderer.set_frame(x, y, w, h);
            }
            active.replace(renderer)
        };
        // `load()` takes the old renderer out before it creates the new mpv,
        // so nothing is replaced here. A replaced renderer would be dropped
        // after the core it rendered for, which libmpv doesn't allow.
        debug_assert!(replaced.is_none(), "install_renderer replaced a renderer");
        // A replaced renderer's detach waits on the main thread, which can be
        // waiting on the renderer lock in `resize()`, so it's dropped after
        // the lock is released.
        drop(replaced);
    }

    /// Connects `renderer` to a new mpv instance, in the picture in picture
    /// window when that's open.
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "ios", target_os = "android"))]
    fn attach(
        &self,
        renderer: &mut dyn PlatformRenderer,
        mpv: &mut libmpv2::Mpv,
    ) -> Result<(), String> {
        renderer.attach(mpv)?;
        if self.pip_active() {
            renderer.set_pip(true, mpv)?;
        }
        Ok(())
    }

    /// Helper: spawn the auto-reconnect monitor for the currently loaded URL.
    /// `client` may be `None` if the engine failed to create one — we just log
    /// and continue without auto-recovery in that case rather than failing the
    /// load.
    ///
    /// Allocates a fresh `Arc<AtomicBool>` kill flag, stores it on the state,
    /// and passes a clone to the watcher. Any pre-existing flag should already
    /// have been tripped by `cancel_reconnect_monitor()` before this point;
    /// we overwrite the slot here so the new monitor "owns" cancellation.
    fn spawn_reconnect_monitor<R: tauri::Runtime>(
        &self,
        client: Option<libmpv2::Mpv>,
        url: &str,
        app: &tauri::AppHandle<R>,
    ) {
        let Some(c) = client else {
            tracing::warn!(
                "[MPV] auto-reconnect disabled for this stream — failed to create event client"
            );
            return;
        };
        let kill = Arc::new(AtomicBool::new(false));
        // Recover from a poisoned mutex by taking the inner guard. If we
        // failed to store the flag here, the next `cancel_reconnect_monitor`
        // would have nothing to trip and the watcher would keep its client
        // handle alive — leaking the libmpv core on the next load.
        *lock_or_recover(&self.reconnect_kill) = Some(kill.clone());
        crate::reconnect::spawn(c, url.to_string(), app.clone(), kill, self.live.clone());
    }

    #[cfg(target_os = "macos")]
    fn load_impl<R: tauri::Runtime>(
        &self,
        url: &str,
        start_pos: Option<f64>,
        app: &tauri::AppHandle<R>,
    ) -> Result<(), String> {
        // Create the NSOpenGLView renderer (main-thread work happens inside new()).
        let renderer = MacosGlRenderer::new(app)
            .map(|r| (Box::new(r) as Box<dyn PlatformRenderer>, embedded_options()));
        self.load_embedded(url, start_pos, app, renderer, fallback_options)
    }

    #[cfg(target_os = "linux")]
    fn load_impl<R: tauri::Runtime>(
        &self,
        url: &str,
        start_pos: Option<f64>,
        app: &tauri::AppHandle<R>,
    ) -> Result<(), String> {
        let renderer = LinuxGlRenderer::new(app).map(|r| {
            let options = linux_embedded_options(r.software_gl());
            (Box::new(r) as Box<dyn PlatformRenderer>, options)
        });
        self.load_embedded(url, start_pos, app, renderer, || {
            linux_fallback_options(mpv_uses_wayland())
        })
    }

    /// The macOS and Linux load. It plays `url` through the platform
    /// renderer, or in the fallback window when the renderer couldn't be made
    /// or attached. `renderer` comes with the mpv options it needs, and
    /// `fallback` gives the options for the fallback window.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) fn load_embedded<R: tauri::Runtime>(
        &self,
        url: &str,
        start_pos: Option<f64>,
        app: &tauri::AppHandle<R>,
        renderer: Result<EmbeddedRenderer, String>,
        fallback: impl FnOnce() -> Vec<(&'static str, &'static str)>,
    ) -> Result<(), String> {
        let (mut renderer, options) = match renderer {
            Ok(r) => r,
            Err(e) => return self.launch_fallback(url, start_pos, app, &e, fallback),
        };

        renderer.set_first_frame_callback(first_frame(app));

        // Create mpv with embedded options and attach the renderer.
        let attach_result = {
            let mut engine = lock_or_recover(&self.inner);
            match engine.create(&self.options(options)) {
                Ok(mpv) => self.attach(&mut *renderer, mpv),
                Err(e) => Err(e),
            }
        };

        if let Err(e) = attach_result {
            // Same order as stop(), so nothing the renderer set up outlives
            // the core it was made for.
            drop(renderer);
            lock_or_recover(&self.inner).stop();
            return self.launch_fallback(url, start_pos, app, &e, fallback);
        }

        self.install_renderer(renderer);

        let kept = lock_or_recover(&self.subtitles).clone();
        let event_client = {
            let mut engine = lock_or_recover(&self.inner);
            #[cfg(target_os = "linux")]
            engine.configure_audio()?;
            kept.restore(&engine, self.pip_active());
            engine.loadfile(url, start_pos)?;
            engine.set_current_url(url);
            engine.create_event_client().ok()
        };
        self.spawn_reconnect_monitor(event_client, url, app);
        Ok(())
    }

    /// iOS has one window, so there's no fallback. If the Metal view can't
    /// be set up, the load fails and the frontend shows the error.
    #[cfg(target_os = "ios")]
    fn load_impl<R: tauri::Runtime>(
        &self,
        url: &str,
        start_pos: Option<f64>,
        app: &tauri::AppHandle<R>,
    ) -> Result<(), String> {
        // Creating the view runs on the main thread, so it happens before
        // any lock is taken.
        let mut metal_renderer = IosMetalRenderer::new()?;

        metal_renderer.set_first_frame_callback(first_frame(app));

        let wid = metal_renderer.wid();
        let mut options = vec![("wid", wid.as_str())];
        options.extend(self.options(ios_embedded_options()));

        let attach_result = {
            let mut engine = lock_or_recover(&self.inner);
            // Start without video if the app is in the background. This is
            // read with the engine locked, so the lifecycle job that turns
            // video back on can only run after mpv exists.
            if crate::ios::in_background() && !self.pip_active() {
                options.push(("vid", "no"));
            }
            match engine.create(&options) {
                Ok(mpv) => self.attach(&mut metal_renderer, mpv),
                Err(e) => Err(e),
            }
        };
        if let Err(e) = attach_result {
            drop(metal_renderer);
            lock_or_recover(&self.inner).stop();
            return Err(e);
        }

        self.install_renderer(Box::new(metal_renderer));

        let kept = lock_or_recover(&self.subtitles).clone();
        let event_client = {
            let mut engine = lock_or_recover(&self.inner);
            kept.restore(&engine, self.pip_active());
            engine.loadfile(url, start_pos)?;
            engine.set_current_url(url);
            engine.create_event_client().ok()
        };
        self.spawn_reconnect_monitor(event_client, url, app);
        Ok(())
    }

    /// Android has one window, so there's no fallback. If the surface isn't
    /// there, the load fails and the frontend shows the error.
    #[cfg(target_os = "android")]
    fn load_impl<R: tauri::Runtime>(
        &self,
        url: &str,
        start_pos: Option<f64>,
        app: &tauri::AppHandle<R>,
    ) -> Result<(), String> {
        // Showing the view waits for the UI thread, so it happens before
        // any lock is taken.
        let mut surface_renderer = AndroidSurfaceRenderer::new()?;

        surface_renderer.set_first_frame_callback(first_frame(app));

        let wid = surface_renderer.wid();
        let back_buffer = back_buffer_option(self.back_buffer_mib.load(Ordering::Acquire));
        let mut options = vec![("wid", wid.as_str())];
        options.extend(self.options(android_embedded_options()));
        // After the platform's own, which it then takes the place of.
        if let Some(back_buffer) = back_buffer.as_deref() {
            options.push(("demuxer-max-back-bytes", back_buffer));
        }

        let attach_result = {
            let mut engine = lock_or_recover(&self.inner);
            match engine.create(&options) {
                Ok(mpv) => self.attach(&mut surface_renderer, mpv),
                Err(e) => Err(e),
            }
        };
        if let Err(e) = attach_result {
            drop(surface_renderer);
            lock_or_recover(&self.inner).stop();
            return Err(e);
        }

        self.install_renderer(Box::new(surface_renderer));

        let kept = lock_or_recover(&self.subtitles).clone();
        let event_client = {
            let mut engine = lock_or_recover(&self.inner);
            kept.restore(&engine, self.pip_active());
            engine.loadfile(url, start_pos)?;
            engine.set_current_url(url);
            engine.create_event_client().ok()
        };
        self.spawn_reconnect_monitor(event_client, url, app);
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "ios", target_os = "android")))]
    fn load_impl<R: tauri::Runtime>(
        &self,
        url: &str,
        start_pos: Option<f64>,
        app: &tauri::AppHandle<R>,
    ) -> Result<(), String> {
        use tauri::Emitter;
        let kept = lock_or_recover(&self.subtitles).clone();
        let event_client = {
            let mut engine = lock_or_recover(&self.inner);
            engine.create(&[])?;
            kept.restore(&engine, true);
            engine.loadfile(url, start_pos)?;
            engine.set_current_url(url);
            engine.create_event_client().ok()
        };
        // mpv plays in a window of its own here, which the frontend can't
        // draw subtitles over.
        self.fallback_active.store(true, Ordering::Release);
        let _ = app.emit(
            "mpv://render-fallback",
            serde_json::json!({ "reason": "no embedded renderer on this platform" }),
        );
        self.spawn_reconnect_monitor(event_client, url, app);
        Ok(())
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn launch_fallback<R: tauri::Runtime>(
        &self,
        url: &str,
        start_pos: Option<f64>,
        app: &tauri::AppHandle<R>,
        reason: &str,
        options: impl FnOnce() -> Vec<(&'static str, &'static str)>,
    ) -> Result<(), String> {
        use tauri::Emitter;
        tracing::warn!(
            "[MPV] embedded renderer failed ({}), launching fallback window",
            reason
        );
        let client = self.launch_fallback_impl(url, start_pos, options)?;
        // Only tell the frontend once the window is up. If it fails, load()
        // tears everything down and the player shows the error instead.
        self.fallback_active.store(true, Ordering::Release);
        let _ = app.emit("mpv://render-fallback", serde_json::json!({ "reason": reason }));
        self.spawn_reconnect_monitor(client, url, app);
        Ok(())
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn launch_fallback_impl(
        &self,
        url: &str,
        start_pos: Option<f64>,
        options: impl FnOnce() -> Vec<(&'static str, &'static str)>,
    ) -> Result<Option<libmpv2::Mpv>, String> {
        let kept = lock_or_recover(&self.subtitles).clone();
        let mut engine = lock_or_recover(&self.inner);
        engine.create(&self.options(options()))?;
        #[cfg(target_os = "linux")]
        engine.configure_audio()?;
        kept.restore(&engine, true);
        engine.loadfile(url, start_pos)?;
        engine.set_current_url(url);
        Ok(engine.create_event_client().ok())
    }

    /// Shows or hides the video surface without stopping playback. In the
    /// picture in picture window it always shows.
    pub fn set_visible(&self, visible: bool) {
        self.visible.store(visible, Ordering::Release);
        if let Some(r) = lock_or_recover(&self.renderer).as_mut() {
            r.set_visible(visible);
        }
    }

    /// Moves the video surface to a rect in CSS pixels reported by the
    /// frontend, and keeps it for the renderer the next load makes.
    pub fn set_bounds(&self, x: f64, y: f64, w: f64, h: f64) {
        // Stored and applied under one renderer lock, so two reports can't
        // leave the stored bounds different from where the renderer is.
        let mut active = lock_or_recover(&self.renderer);
        *lock_or_recover(&self.bounds) = Some([x, y, w, h]);
        if let Some(r) = active.as_mut() {
            r.set_frame(x, y, w, h);
        }
    }

    /// Forward a window resize to the active renderer (e.g. from Tauri WindowEvent::Resized).
    pub fn resize(&self, width: u32, height: u32) {
        if let Some(r) = lock_or_recover(&self.renderer).as_mut() {
            r.resize(width, height);
        }
    }

    pub fn play(&self) -> Result<(), String> {
        let result = lock_or_recover(&self.inner).play();
        if result.is_ok() {
            self.idle_inhibitor.inhibit();
            self.show_paused_in_pip(false);
        }
        result
    }

    pub fn pause(&self) -> Result<(), String> {
        let result = lock_or_recover(&self.inner).pause();
        if result.is_ok() {
            self.idle_inhibitor.uninhibit();
            self.show_paused_in_pip(true);
        }
        result
    }

    pub fn stop(&self) {
        let _transition = lock_or_recover(&self.transition);
        self.stop_locked();
    }

    /// Stops playback after mpv quit by itself, which only the fallback
    /// window does, when the user closes it. `kill` is the flag of the
    /// watcher that saw mpv quit. A load or stop that already replaced that
    /// mpv instance sets it first, and then this leaves the new one alone and
    /// returns false.
    pub(crate) fn stop_after_quit(&self, kill: &AtomicBool) -> bool {
        let _transition = lock_or_recover(&self.transition);
        if kill.load(Ordering::Acquire) {
            return false;
        }
        self.stop_locked();
        true
    }

    /// `stop()` with `transition` held.
    fn stop_locked(&self) {
        // Same ordering rule as `load()`: cancel the monitor BEFORE the
        // engine drops the parent `Mpv`, otherwise the watcher's client
        // keeps the libmpv core alive (hardware decoder + audio device).
        // `cancel_reconnect_monitor` itself is poison-tolerant.
        self.cancel_reconnect_monitor();
        let old_renderer = lock_or_recover(&self.renderer).take();
        drop(old_renderer); // detach() runs synchronously on GLib main thread
        lock_or_recover(&self.inner).stop();
        self.idle_inhibitor.uninhibit();
        self.fallback_active.store(false, Ordering::Release);
        *lock_or_recover(&self.subtitles) = KeptSubtitles::default();
        self.close_pip();
        #[cfg(target_os = "ios")]
        crate::ios::set_audio_active(false);
    }

    /// Whether the video is in the picture in picture window.
    pub fn pip_active(&self) -> bool {
        self.pip.load(Ordering::Acquire)
    }

    /// Has `sink` hear picture in picture start and end. Only the first one
    /// set is called.
    pub(crate) fn on_pip_change(&self, sink: impl Fn(PipChange) + Send + Sync + 'static) {
        let _ = self.pip_sink.set(Box::new(sink));
    }

    fn tell_pip(&self, active: bool, show: bool) {
        if let Some(sink) = self.pip_sink.get() {
            sink(PipChange { active, show });
        }
    }

    /// Moves what plays into the picture in picture window. Channels picked
    /// after that play there too, until it ends.
    pub(crate) fn start_pip(&self) -> Result<(), String> {
        self.start_pip_with(pip::host::open)
    }

    /// The body of `start_pip()`, with the platform's window passed in as
    /// `open`, which gets the video's shape and whether it's paused.
    pub(crate) fn start_pip_with(
        &self,
        open: impl FnOnce(f64, bool) -> Result<(), String>,
    ) -> Result<(), String> {
        let _transition = lock_or_recover(&self.transition);
        if self.pip_active() {
            return Ok(());
        }
        if self.fallback_active.load(Ordering::Acquire) {
            return Err("the video plays in a window of its own".into());
        }
        let (shape, paused) = {
            let engine = lock_or_recover(&self.inner);
            engine.mpv()?;
            (pip::shape(engine.video_aspect()), engine.is_paused())
        };
        open(shape, paused)?;
        self.pip.store(true, Ordering::Release);
        if let Err(e) = self.move_video(true) {
            self.leave_pip(false);
            return Err(e);
        }
        self.tell_pip(true, false);
        Ok(())
    }

    /// Does what the viewer did in the picture in picture window.
    pub(crate) fn pip_action(&self, action: PipAction) -> Result<(), String> {
        match action {
            PipAction::TogglePlay if lock_or_recover(&self.inner).is_paused() => self.play(),
            PipAction::TogglePlay => self.pause(),
            PipAction::Return | PipAction::Close => {
                let _transition = lock_or_recover(&self.transition);
                if !self.pip_active() {
                    return Ok(());
                }
                // Closing it with the player out of sight would leave only
                // the sound.
                let close = action == PipAction::Close;
                if close && let Err(e) = self.pause() {
                    tracing::warn!("[MPV] pausing for closed picture in picture failed: {e}");
                }
                self.leave_pip(!close);
                Ok(())
            }
        }
    }

    /// Takes the video out of the picture in picture window, back to where
    /// the frontend last had it. Needs `transition` held.
    fn leave_pip(&self, show: bool) {
        self.pip.store(false, Ordering::Release);
        if let Err(e) = self.move_video(false) {
            tracing::warn!("[MPV] taking the video out of picture in picture failed: {e}");
        }
        if !show {
            self.set_visible(self.visible.load(Ordering::Acquire));
        }
        pip::host::close();
        self.tell_pip(false, show);
    }

    /// Ends picture in picture once nothing plays in it.
    fn close_pip(&self) {
        if self.pip.swap(false, Ordering::AcqRel) {
            pip::host::close();
            self.tell_pip(false, false);
        }
    }

    /// Moves the video into the picture in picture window or out of it, and
    /// has mpv draw the subtitles there, since the frontend can't.
    fn move_video(&self, to_pip: bool) -> Result<(), String> {
        // Out of its mutex while it moves, which can wait for the main thread.
        // See `load_with`.
        let renderer = lock_or_recover(&self.renderer).take();
        if let Some(mut renderer) = renderer {
            let moved = match lock_or_recover(&self.inner).mpv() {
                Ok(mpv) => renderer.set_pip(to_pip, mpv),
                Err(e) => Err(e),
            };
            self.install_renderer(renderer);
            moved?;
        }
        if let Some((_, true)) = &lock_or_recover(&self.subtitles).file {
            lock_or_recover(&self.inner).set_subtitles_drawn(to_pip)?;
        }
        Ok(())
    }

    /// Gives the picture in picture window the shape of the video that just
    /// started in it.
    fn fit_pip(&self) {
        if self.pip_active() {
            let aspect = lock_or_recover(&self.inner).video_aspect();
            pip::host::set_shape(pip::shape(aspect));
        }
    }

    fn show_paused_in_pip(&self, paused: bool) {
        if self.pip_active() {
            pip::host::set_paused(paused);
        }
    }

    pub fn seek(&self, position: f64) -> Result<(), String> {
        lock_or_recover(&self.inner).seek(position)
    }

    /// Seek forward (positive) or back (negative) by `offset` seconds.
    pub fn seek_relative(&self, offset: f64) -> Result<(), String> {
        lock_or_recover(&self.inner).seek_relative(offset)
    }

    /// Turn video output off or back on while audio keeps playing. iOS
    /// uses this when the app goes to the background.
    pub fn set_video_enabled(&self, enabled: bool) {
        if let Err(e) = lock_or_recover(&self.inner).set_video_enabled(enabled) {
            tracing::debug!("[MPV] set_video_enabled({enabled}): {e}");
        }
    }

    /// The channel name, live flag and logo address. Only iOS shows them, on
    /// the lock screen. `live` also tells a lost live stream from a movie
    /// that ended.
    pub fn set_media_info(&self, title: Option<String>, live: bool, artwork: Option<String>) {
        self.live.store(live, Ordering::Release);
        #[cfg(target_os = "ios")]
        crate::ios::set_media_info(title, live, artwork);
        #[cfg(not(target_os = "ios"))]
        let _ = (title, artwork);
    }

    /// How many seconds the lock screen's skip buttons jump back and
    /// forward. Only iOS has them.
    pub fn set_skip_intervals(&self, back: f64, forward: f64) {
        #[cfg(target_os = "ios")]
        crate::ios::set_skip_intervals(back, forward);
        #[cfg(not(target_os = "ios"))]
        let _ = (back, forward);
    }

    pub fn set_volume(&self, volume: f64) -> Result<(), String> {
        lock_or_recover(&self.inner).set_volume(volume)
    }

    /// Adds a subtitle track in place of the one in use. `overlay` is whether
    /// the frontend draws the subtitles over the video, and then mpv doesn't.
    /// The frontend can't draw over the fallback window or the picture in
    /// picture one, so mpv always draws them there. `url` is the stream the subtitles are for, and nothing
    /// changes once another one plays or playback has stopped.
    pub fn sub_add(&self, path: &str, overlay: bool, url: &str) -> Result<(), String> {
        let _transition = lock_or_recover(&self.transition);
        self.check_playing(url)?;
        let visible =
            !overlay || self.fallback_active.load(Ordering::Acquire) || self.pip_active();
        lock_or_recover(&self.inner).sub_add(path, visible)?;
        lock_or_recover(&self.subtitles).file = Some((path.to_string(), overlay));
        Ok(())
    }

    /// Removes subtitle track `id`, and -1 removes the track in use. With a
    /// `url`, nothing changes once another stream plays or playback has
    /// stopped. Without one, the track goes from whatever plays, and after a
    /// failed load the retry starts without the subtitle file.
    pub fn sub_remove(&self, id: i64, url: Option<&str>) -> Result<(), String> {
        let _transition = lock_or_recover(&self.transition);
        if let Some(url) = url {
            self.check_playing(url)?;
        }
        lock_or_recover(&self.subtitles).file = None;
        lock_or_recover(&self.inner).sub_remove(id)
    }

    /// Shows subtitle track `id` of the stream `url`, or none, in place of
    /// the subtitle file the frontend added. Nothing changes once another
    /// stream plays or playback has stopped.
    pub fn select_subtitle(&self, id: Option<i64>, url: &str) -> Result<(), String> {
        let _transition = lock_or_recover(&self.transition);
        self.check_playing(url)?;
        lock_or_recover(&self.subtitles).file = None;
        lock_or_recover(&self.inner).select_subtitle(id)
    }

    /// Plays audio track `id` of the stream `url`. Nothing changes once
    /// another stream plays or playback has stopped.
    pub fn select_audio(&self, id: i64, url: &str) -> Result<(), String> {
        let _transition = lock_or_recover(&self.transition);
        self.check_playing(url)?;
        lock_or_recover(&self.inner).select_audio(id)
    }

    /// Fails unless `url` plays. Subtitle and track changes go through here
    /// with `transition` held, so no load or stop can come between the check
    /// and the change.
    fn check_playing(&self, url: &str) -> Result<(), String> {
        if lock_or_recover(&self.inner).current_url() == Some(url) {
            Ok(())
        } else {
            Err(NOT_PLAYING.into())
        }
    }

    /// Shifts the subtitles by `delay` seconds. While there's no mpv, as
    /// after a failed load, the next load that keeps a subtitle file starts
    /// with this delay. A delay mpv turns down isn't kept.
    pub fn set_sub_delay(&self, delay: f64) -> Result<(), String> {
        let _transition = lock_or_recover(&self.transition);
        let mut kept = lock_or_recover(&self.subtitles);
        let engine = lock_or_recover(&self.inner);
        let result = engine.set_sub_delay(delay);
        if result.is_ok() || !engine.has_instance() {
            kept.delay = delay;
        }
        result
    }

    /// Moves the subtitles mpv draws, as `MpvEngine::set_sub_pos` does, until
    /// the next load.
    pub fn set_sub_pos(&self, pos: f64) -> Result<(), String> {
        lock_or_recover(&self.inner).set_sub_pos(pos)
    }

    /// Evens out the volume, as `MpvEngine::set_leveling` does, until the
    /// next load.
    pub fn set_leveling(&self, leveling: Leveling) -> Result<(), String> {
        lock_or_recover(&self.inner).set_leveling(leveling)
    }

    pub fn media_info(&self) -> MediaInfo {
        lock_or_recover(&self.inner).media_info()
    }

    pub fn set_speed(&self, speed: f64) -> Result<(), String> {
        lock_or_recover(&self.inner).set_speed(speed)
    }

    /// The URL loaded now and what mpv says about it, read together so they
    /// belong to the same item. `None` when nothing is loaded.
    pub fn playing(&self) -> Option<(String, MediaInfo)> {
        let engine = lock_or_recover(&self.inner);
        let url = engine.current_url()?.to_string();
        Some((url, engine.media_info()))
    }

    pub fn get_state(&self) -> PlayerState {
        let mut state = lock_or_recover(&self.inner).get_state();
        state.fallback_active = self.fallback_active.load(Ordering::Acquire);
        state
    }
}

/// What a renderer calls once the first video frame shows. It tells the
/// frontend, which then makes the web view transparent, and fits the picture
/// in picture window. A render thread must not read from mpv, so that part
/// runs elsewhere.
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "ios", target_os = "android"))]
fn first_frame<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Box<dyn FnOnce() + Send> {
    use tauri::{Emitter, Manager};
    let app = app.clone();
    Box::new(move || {
        let _ = app.emit("mpv://first-frame", ());
        std::thread::spawn(move || app.state::<MpvState>().fit_pip());
    })
}

/// Replace the `hwdec` option with `no` when hardware decoding is disabled.
/// Other options pass through unchanged.
#[cfg_attr(
    not(any(target_os = "macos", target_os = "linux", target_os = "ios", target_os = "android")),
    allow(dead_code)
)]
fn with_hwdec(
    mut options: Vec<(&'static str, &'static str)>,
    enabled: bool,
) -> Vec<(&'static str, &'static str)> {
    if !enabled {
        for (key, value) in options.iter_mut() {
            if *key == "hwdec" {
                *value = "no";
            }
        }
    }
    options
}

/// mpv's `demuxer-max-back-bytes` for `mib` MiB. `None` for 0, which keeps
/// the platform's own.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn back_buffer_option(mib: u32) -> Option<String> {
    (mib > 0).then(|| format!("{mib}MiB"))
}

#[cfg(test)]
mod state_tests;

#[cfg(test)]
mod tests {
    use super::{back_buffer_option, with_hwdec};

    #[test]
    fn a_back_buffer_is_in_mib_and_none_keeps_the_platforms() {
        assert_eq!(back_buffer_option(150).as_deref(), Some("150MiB"));
        assert_eq!(back_buffer_option(1).as_deref(), Some("1MiB"));
        assert_eq!(back_buffer_option(0), None);
    }

    const OPTIONS: [(&str, &str); 3] =
        [("vo", "libmpv"), ("hwdec", "videotoolbox"), ("cache", "yes")];

    #[test]
    fn keeps_platform_hwdec_when_enabled() {
        assert_eq!(with_hwdec(OPTIONS.to_vec(), true), OPTIONS.to_vec());
    }

    #[test]
    fn turns_hwdec_off_when_disabled() {
        assert_eq!(
            with_hwdec(OPTIONS.to_vec(), false),
            vec![("vo", "libmpv"), ("hwdec", "no"), ("cache", "yes")]
        );
    }

    #[test]
    fn leaves_options_without_hwdec_alone() {
        let opts = vec![("vo", "gpu")];
        assert_eq!(with_hwdec(opts.clone(), false), opts);
    }

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "ios", target_os = "android"))]
    mod bounds {
        use crate::mpv::MpvState;
        use crate::test_support::{FakeRenderer, SharedLog};

        /// Installs a fake renderer and returns what it records.
        fn install(state: &MpvState) -> SharedLog {
            let (renderer, log) = FakeRenderer::working();
            state.install_renderer(renderer);
            log
        }

        #[test]
        fn starts_a_new_renderer_at_the_last_bounds() {
            let state = MpvState::new();
            state.set_bounds(0.0, 0.0, 800.0, 600.0);
            state.set_bounds(240.0, 52.0, 960.0, 540.0);
            let log = install(&state);
            assert_eq!(log.lock().unwrap().frames, [[240.0, 52.0, 960.0, 540.0]]);
        }

        #[test]
        fn keeps_the_bounds_for_the_renderer_after_this_one() {
            let state = MpvState::new();
            let first = install(&state);
            state.set_bounds(240.0, 52.0, 960.0, 540.0);
            assert_eq!(first.lock().unwrap().frames, [[240.0, 52.0, 960.0, 540.0]]);

            // Retry stops the stream and loads it again, with no new report.
            state.stop();
            let second = install(&state);
            assert_eq!(second.lock().unwrap().frames, [[240.0, 52.0, 960.0, 540.0]]);
        }

        #[test]
        fn keeps_bounds_reported_while_no_renderer_is_active() {
            let state = MpvState::new();
            install(&state);
            state.stop();
            state.set_bounds(0.0, 0.0, 1280.0, 720.0);
            let log = install(&state);
            assert_eq!(log.lock().unwrap().frames, [[0.0, 0.0, 1280.0, 720.0]]);
        }

        #[test]
        fn leaves_a_new_renderer_alone_before_any_bounds() {
            let state = MpvState::new();
            let log = install(&state);
            assert!(log.lock().unwrap().frames.is_empty());
        }
    }
}
