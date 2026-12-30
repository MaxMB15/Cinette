// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! The small window on macOS: a panel that floats over other apps, on every
//! desktop and over full-screen ones too.
//!
//! `macos.rs` puts its OpenGL view in the panel with [`place`]. The panel
//! outlives that view, so changing the channel keeps the window where it is.
//! Its buttons show while the pointer is over it. Everything here runs on the
//! main thread, and the buttons' work doesn't, since `MpvState` can wait for
//! the main thread.

use super::PipAction;
use crate::mpv::MpvState;
use dispatch2::{DispatchQueue, MainThreadBound};
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{
    define_class, msg_send, sel, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly,
};
use objc2_app_kit::{
    NSAutoresizingMaskOptions, NSBackingStoreType, NSBezelStyle, NSButton, NSCellImagePosition,
    NSColor, NSEvent, NSFloatingWindowLevel, NSImage, NSImageScaling, NSImageSymbolConfiguration,
    NSPanel, NSScreen, NSTrackingArea, NSTrackingAreaOptions, NSView, NSWindowButton,
    NSWindowCollectionBehavior, NSWindowOrderingMode, NSWindowStyleMask, NSWindowTitleVisibility,
};
use objc2_foundation::{ns_string, NSPoint, NSRect, NSSize, NSString};
use std::cell::Cell;
use std::sync::OnceLock;
use tauri::{AppHandle, Manager, Runtime};

/// The width it opens with the first time. After that it opens as it was.
const WIDTH: f64 = 480.0;
const MIN_WIDTH: f64 = 240.0;
/// How far from the screen's corner it first opens.
const MARGIN: f64 = 20.0;
const BUTTON: f64 = 32.0;
const PLAY_BUTTON: f64 = 52.0;
const EDGE: f64 = 10.0;

type Sink = Box<dyn Fn(PipAction) + Send + Sync>;
static SINK: OnceLock<Sink> = OnceLock::new();
/// Made on first use, and kept for the next time.
static WINDOW: OnceLock<MainThreadBound<Window>> = OnceLock::new();

pub(crate) fn install<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    let _ = SINK.set(Box::new(move |action| {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Err(e) = app.state::<MpvState>().pip_action(action) {
                tracing::warn!("[MPV pip] {action:?} failed: {e}");
            }
            if action == PipAction::Return
                && let Some(window) = app.get_webview_window("main")
            {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        });
    }));
}

pub(crate) fn available() -> bool {
    true
}

fn on_main(f: impl FnOnce(MainThreadMarker) + Send + 'static) {
    DispatchQueue::main().exec_async(move || {
        // SAFETY: the main queue only runs its work on the main thread.
        f(unsafe { MainThreadMarker::new_unchecked() });
    });
}

/// Runs `f` with the window if there is one.
fn with_window(f: impl FnOnce(&Window) + Send + 'static) {
    on_main(move |mtm| {
        if let Some(window) = WINDOW.get() {
            f(window.get(mtm));
        }
    });
}

pub(crate) fn open(shape: f64, paused: bool) -> Result<(), String> {
    on_main(move |mtm| {
        let window = window(mtm);
        window.set_shape(shape);
        window.controls.show_paused(paused);
        // It never takes the focus from the app in front.
        window.panel.orderFrontRegardless();
    });
    Ok(())
}

pub(crate) fn close() {
    with_window(|window| window.panel.orderOut(None));
}

pub(crate) fn set_shape(shape: f64) {
    with_window(move |window| window.set_shape(shape));
}

pub(crate) fn set_paused(paused: bool) {
    with_window(move |window| window.controls.show_paused(paused));
}

/// Puts the video's `view` in the window, under its buttons.
pub(crate) fn place(view: &NSView, mtm: MainThreadMarker) {
    let window = window(mtm);
    view.setAutoresizingMask(FILL);
    view.setFrame(window.content.bounds());
    window.content.addSubview_positioned_relativeTo(
        view,
        NSWindowOrderingMode::Below,
        Some(&window.controls),
    );
}

const FILL: NSAutoresizingMaskOptions = NSAutoresizingMaskOptions(
    NSAutoresizingMaskOptions::ViewWidthSizable.0 | NSAutoresizingMaskOptions::ViewHeightSizable.0,
);

struct Window {
    panel: Retained<NSPanel>,
    content: Retained<NSView>,
    controls: Retained<Controls>,
}

fn window(mtm: MainThreadMarker) -> &'static Window {
    WINDOW
        .get_or_init(|| MainThreadBound::new(Window::new(mtm), mtm))
        .get(mtm)
}

impl Window {
    fn new(mtm: MainThreadMarker) -> Self {
        // A title bar gives it the system's corners, shadow and resizing. The
        // video runs under it, and nothing of it shows.
        let style = NSWindowStyleMask::Titled
            | NSWindowStyleMask::Resizable
            | NSWindowStyleMask::FullSizeContentView
            | NSWindowStyleMask::NonactivatingPanel;
        let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
            NSPanel::alloc(mtm),
            first_place(mtm),
            style,
            NSBackingStoreType::Buffered,
            false,
        );
        panel.setTitle(ns_string!("Picture in picture"));
        panel.setTitleVisibility(NSWindowTitleVisibility::Hidden);
        panel.setTitlebarAppearsTransparent(true);
        for button in [
            NSWindowButton::CloseButton,
            NSWindowButton::MiniaturizeButton,
            NSWindowButton::ZoomButton,
        ] {
            if let Some(button) = panel.standardWindowButton(button) {
                button.setHidden(true);
            }
        }
        // SAFETY: the window lives as long as the app, so closing it must not
        // free it.
        unsafe { panel.setReleasedWhenClosed(false) };
        panel.setBackgroundColor(Some(&NSColor::blackColor()));
        panel.setLevel(NSFloatingWindowLevel);
        panel.setHidesOnDeactivate(false);
        panel.setBecomesKeyOnlyIfNeeded(true);
        panel.setMovableByWindowBackground(true);
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        panel.setContentMinSize(NSSize::new(MIN_WIDTH, MIN_WIDTH / 2.39));

        let content = NSView::initWithFrame(NSView::alloc(mtm), panel.frame());
        content.setWantsLayer(true);
        panel.setContentView(Some(&content));
        let controls = Controls::new(content.bounds(), mtm);
        content.addSubview(&controls);

        // Opens where it was last time, and keeps it for the next.
        panel.setFrameAutosaveName(ns_string!("PictureInPicture"));
        Self { panel, content, controls }
    }

    /// Gives the window the video's shape. It keeps its width, and its bottom
    /// right corner, which is by the screen's corner to begin with.
    fn set_shape(&self, shape: f64) {
        self.panel.setContentAspectRatio(NSSize::new(shape, 1.0));
        let mut frame = self.panel.frame();
        frame.size.height = frame.size.width / shape;
        self.panel.setFrame_display(frame, true);
    }
}

/// The bottom right corner of the screen in use.
fn first_place(mtm: MainThreadMarker) -> NSRect {
    let size = NSSize::new(WIDTH, WIDTH / super::DEFAULT_SHAPE);
    let origin = NSScreen::mainScreen(mtm).map_or(NSPoint::new(MARGIN, MARGIN), |screen| {
        let area = screen.visibleFrame();
        NSPoint::new(
            area.origin.x + area.size.width - size.width - MARGIN,
            area.origin.y + MARGIN,
        )
    });
    NSRect::new(origin, size)
}

struct ControlsIvars {
    play: Retained<NSButton>,
    paused: Cell<Option<bool>>,
}

define_class!(
    /// The buttons over the video, and the part of the window that drags it.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "CinettePictureInPictureControls"]
    #[ivars = ControlsIvars]
    struct Controls;

    impl Controls {
        #[unsafe(method(mouseEntered:))]
        fn mouse_entered(&self, _event: &NSEvent) {
            self.show(true);
        }

        #[unsafe(method(mouseExited:))]
        fn mouse_exited(&self, _event: &NSEvent) {
            self.show(false);
        }

        /// Two clicks go back to the player, as on the system's own window.
        #[unsafe(method(mouseUp:))]
        fn mouse_up(&self, event: &NSEvent) {
            if event.clickCount() == 2 {
                send(PipAction::Return);
            }
        }

        #[unsafe(method(mouseDownCanMoveWindow))]
        fn mouse_down_can_move_window(&self) -> bool {
            true
        }

        #[unsafe(method(togglePlay:))]
        fn toggle_play(&self, _sender: Option<&AnyObject>) {
            send(PipAction::TogglePlay);
        }

        #[unsafe(method(returnToPlayer:))]
        fn return_to_player(&self, _sender: Option<&AnyObject>) {
            send(PipAction::Return);
        }

        #[unsafe(method(closeWindow:))]
        fn close_window(&self, _sender: Option<&AnyObject>) {
            send(PipAction::Close);
        }
    }
);

fn send(action: PipAction) {
    if let Some(sink) = SINK.get() {
        sink(action);
    }
}

impl Controls {
    fn new(frame: NSRect, mtm: MainThreadMarker) -> Retained<Self> {
        let play = button(PLAY_BUTTON, mtm);
        let this = Self::alloc(mtm).set_ivars(ControlsIvars {
            play: play.clone(),
            paused: Cell::new(None),
        });
        // SAFETY: NSView's initWithFrame: takes a rect and returns the view.
        let this: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: frame] };
        this.setAutoresizingMask(FILL);
        this.setWantsLayer(true);
        this.setAlphaValue(0.0);

        let close = button(BUTTON, mtm);
        set_symbol(&close, "xmark", "Close", 14.0);
        let back = button(BUTTON, mtm);
        set_symbol(&back, "pip.exit", "Back to Cinette", 15.0);
        for (button, action) in [
            (&play, sel!(togglePlay:)),
            (&back, sel!(returnToPlayer:)),
            (&close, sel!(closeWindow:)),
        ] {
            // SAFETY: the buttons are inside this view, so it outlives them,
            // and it has each of these methods.
            unsafe {
                button.setTarget(Some(&this));
                button.setAction(Some(action));
            }
            this.addSubview(button);
        }

        // Each stays by its corner, or in the middle, as the window resizes.
        let NSSize { width, height } = frame.size;
        close.setFrameOrigin(NSPoint::new(EDGE, height - BUTTON - EDGE));
        close.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewMaxXMargin | NSAutoresizingMaskOptions::ViewMinYMargin,
        );
        back.setFrameOrigin(NSPoint::new(width - BUTTON - EDGE, height - BUTTON - EDGE));
        back.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewMinXMargin | NSAutoresizingMaskOptions::ViewMinYMargin,
        );
        play.setFrameOrigin(NSPoint::new(
            (width - PLAY_BUTTON) / 2.0,
            (height - PLAY_BUTTON) / 2.0,
        ));
        play.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewMinXMargin
                | NSAutoresizingMaskOptions::ViewMaxXMargin
                | NSAutoresizingMaskOptions::ViewMinYMargin
                | NSAutoresizingMaskOptions::ViewMaxYMargin,
        );

        // SAFETY: the view owns the area, and has the two methods it calls.
        let area = unsafe {
            NSTrackingArea::initWithRect_options_owner_userInfo(
                NSTrackingArea::alloc(),
                frame,
                NSTrackingAreaOptions::MouseEnteredAndExited
                    | NSTrackingAreaOptions::ActiveAlways
                    | NSTrackingAreaOptions::InVisibleRect,
                Some(&this),
                None,
            )
        };
        this.addTrackingArea(&area);
        this
    }

    fn show(&self, shown: bool) {
        self.setAlphaValue(if shown { 1.0 } else { 0.0 });
    }

    fn show_paused(&self, paused: bool) {
        if self.ivars().paused.replace(Some(paused)) == Some(paused) {
            return;
        }
        let (symbol, label) = if paused { ("play.fill", "Play") } else { ("pause.fill", "Pause") };
        set_symbol(&self.ivars().play, symbol, label, 22.0);
    }
}

/// A round button, dark enough to read over any picture.
fn button(size: f64, mtm: MainThreadMarker) -> Retained<NSButton> {
    let button = NSButton::initWithFrame(
        NSButton::alloc(mtm),
        NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(size, size)),
    );
    button.setTitle(ns_string!(""));
    button.setBordered(false);
    button.setBezelStyle(NSBezelStyle::Circular);
    button.setImagePosition(NSCellImagePosition::ImageOnly);
    button.setImageScaling(NSImageScaling::ScaleNone);
    button.setContentTintColor(Some(&NSColor::whiteColor()));
    button.setWantsLayer(true);
    if let Some(layer) = button.layer() {
        let dark = NSColor::colorWithWhite_alpha(0.0, 0.6);
        layer.setBackgroundColor(Some(&dark.CGColor()));
        layer.setCornerRadius(size / 2.0);
    }
    button
}

fn set_symbol(button: &NSButton, symbol: &str, label: &str, points: f64) {
    let label = NSString::from_str(label);
    let weight = 0.3; // NSFontWeightSemibold
    let image = NSImage::imageWithSystemSymbolName_accessibilityDescription(
        &NSString::from_str(symbol),
        Some(&label),
    )
    .and_then(|image| {
        image.imageWithSymbolConfiguration(
            &NSImageSymbolConfiguration::configurationWithPointSize_weight(points, weight),
        )
    });
    button.setImage(image.as_deref());
    button.setToolTip(Some(&label));
}
