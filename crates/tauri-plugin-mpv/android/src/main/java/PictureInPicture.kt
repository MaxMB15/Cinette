// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

package app.cinette.mpv

import android.app.Activity
import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Rect
import android.graphics.drawable.Icon
import android.util.Rational
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import androidx.activity.ComponentActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle

/**
 * Android's picture in picture, which shrinks the whole activity. Android
 * pauses the page then, so it hides here and `video` fills the window by
 * itself. `src/android.rs` starts it and hears when it ends. Everything here
 * runs on the UI thread.
 */
internal class PictureInPicture(
    private val activity: Activity,
    private val video: View,
    private val page: View,
) {
    /** Whether the video fills the window rather than its place in the page. */
    var active = false
        private set

    private var shape = Rational(16, 9)
    private var playing = false

    /** The video's own place in the page, for after. */
    private var place: (() -> Unit)? = null

    /** Hears the window's play and pause button. */
    private val buttonReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (playing) MpvNative.pause() else MpvNative.play()
        }
    }

    init {
        (activity as? ComponentActivity)?.addOnPictureInPictureModeChangedListener { info ->
            if (info.isInPictureInPictureMode) fill() else end()
        }
        ContextCompat.registerReceiver(
            activity,
            buttonReceiver,
            IntentFilter(BUTTON),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    fun destroy() = activity.unregisterReceiver(buttonReceiver)

    fun enter(shape: Double, playing: Boolean) {
        this.shape = rational(shape)
        this.playing = playing
        // Turned off for the app in Android's settings, for one.
        if (!activity.enterPictureInPictureMode(params())) MpvNative.pipEnded(false)
    }

    /** Closes the window, if it's open, without opening the app. */
    fun leave() {
        if (activity.isInPictureInPictureMode) activity.moveTaskToBack(false)
    }

    fun reshape(shape: Double) {
        this.shape = rational(shape)
        update()
    }

    fun onPlaying(playing: Boolean) {
        this.playing = playing
        update()
    }

    /** Puts the video where the page has it, now or once the window closes. */
    fun placeVideo(place: () -> Unit) {
        this.place = place
        if (!active) place()
    }

    private fun update() {
        if (active) activity.setPictureInPictureParams(params())
    }

    private fun fill() {
        active = true
        page.visibility = View.INVISIBLE
        val params = video.layoutParams
        params.width = MATCH_PARENT
        params.height = MATCH_PARENT
        video.layoutParams = params
        video.x = 0f
        video.y = 0f
        update()
    }

    private fun end() {
        if (!active) return
        active = false
        page.visibility = View.VISIBLE
        place?.invoke()
        // The window's own Close leaves the activity stopped. The way back to
        // the app has it on screen by now.
        val closed = (activity as ComponentActivity).lifecycle.currentState == Lifecycle.State.CREATED
        MpvNative.pipEnded(closed)
    }

    private fun params(): PictureInPictureParams {
        val (icon, label) = if (playing) {
            android.R.drawable.ic_media_pause to "Pause"
        } else {
            android.R.drawable.ic_media_play to "Play"
        }
        val pressed = PendingIntent.getBroadcast(
            activity,
            0,
            Intent(BUTTON).setPackage(activity.packageName),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val button = RemoteAction(Icon.createWithResource(activity, icon), label, label, pressed)
        val params = PictureInPictureParams.Builder().setAspectRatio(shape).setActions(listOf(button))
        // Where the window grows from. Only right while it's in the page.
        val from = Rect()
        if (!active && video.getGlobalVisibleRect(from)) params.setSourceRectHint(from)
        return params.build()
    }

    companion object {
        private const val BUTTON = "app.cinette.mpv.PLAY_PAUSE"

        fun available(activity: Activity): Boolean =
            activity.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)

        private fun rational(shape: Double) = Rational((shape * 1000).toInt(), 1000)
    }
}
