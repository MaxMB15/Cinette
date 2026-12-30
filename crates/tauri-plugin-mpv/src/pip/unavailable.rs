// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! No picture in picture, as on Linux. See `pip.rs`.

use tauri::{AppHandle, Runtime};

pub(crate) fn install<R: Runtime>(_app: &AppHandle<R>) {}

pub(crate) fn available() -> bool {
    false
}

pub(crate) fn open(_shape: f64, _paused: bool) -> Result<(), String> {
    Err("this device has no picture in picture".into())
}

pub(crate) fn close() {}

pub(crate) fn set_shape(_shape: f64) {}

pub(crate) fn set_paused(_paused: bool) {}
