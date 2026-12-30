// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

package app.cinette.mpv

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper

/**
 * Takes turns with the sound of other apps, which Android calls audio focus.
 * A call, an alarm or a voice assistant pauses the stream, and it goes on once
 * that's over. Another app that starts to play pauses it for good. Android
 * itself turns the stream down for a short sound such as a notification.
 * Everything here runs on the UI thread.
 */
internal class SoundTurns(context: Context) {
    private val audio = context.getSystemService(AudioManager::class.java)
    private var held = false

    /** The stream is paused for another app's sound, and goes on after it. */
    private var waiting = false

    private val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
                .build()
        )
        .setOnAudioFocusChangeListener(::onChange, Handler(Looper.getMainLooper()))
        .build()

    fun onPlaying(playing: Boolean) {
        if (playing) {
            waiting = false
            if (!held) held = audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
        } else if (!waiting) {
            letGo()
        }
    }

    /** Ends the turn, so a stream that waits doesn't go on either. */
    fun letGo() {
        waiting = false
        if (held) audio.abandonAudioFocusRequest(request)
        held = false
    }

    private fun onChange(change: Int) {
        when (change) {
            AudioManager.AUDIOFOCUS_LOSS -> {
                letGo()
                MpvNative.pause()
            }
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                waiting = true
                MpvNative.pause()
            }
            AudioManager.AUDIOFOCUS_GAIN -> if (waiting) {
                waiting = false
                // The stream may have been stopped while it waited.
                if (!MpvNative.play()) letGo()
            }
        }
    }
}
