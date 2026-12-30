// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

//! `android.rs` and the Kotlin plugin call each other by name, and no compiler
//! checks those. A wrong one only shows on a device, so these tests read both.

const RUST: &str = include_str!("android.rs");
const KOTLIN: &str = include_str!("../android/src/main/java/MpvPlugin.kt");

/// What follows each `before` in `text`, up to the first `end`.
fn names<'a>(text: &'a str, before: &str, end: char) -> Vec<&'a str> {
    text.split(before)
        .skip(1)
        .map(|rest| rest.split(end).next().unwrap())
        .collect()
}

#[test]
fn rust_has_every_function_kotlin_calls() {
    let mut called = names(KOTLIN, "external fun ", '(');
    let mut defined = names(RUST, "fn Java_app_cinette_mpv_MpvNative_", '<');
    called.sort_unstable();
    defined.sort_unstable();
    assert_eq!(called, defined);
    assert!(called.contains(&"play"));
}

#[test]
fn kotlin_has_every_command_rust_runs() {
    let commands = names(RUST, "run_command(\"", '"');
    assert!(commands.contains(&"setPlaying"));
    for command in commands {
        let function = format!("@Command\n    fun {command}(invoke: Invoke)");
        assert!(KOTLIN.contains(&function), "{command}");
    }
}
