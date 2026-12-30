// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

package app.cinette.mpv

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.media.AudioManager
import android.os.Build
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import androidx.appcompat.app.AppCompatActivity

/** The Rust half of the plugin, in `src/android.rs`. */
object MpvNative {
    /**
     * Hands mpv a new surface, or none. mpv has let go of the old one when
     * this returns, so Android may release it.
     */
    @JvmStatic
    external fun surfaceChanged(surface: Surface?, width: Int, height: Int)

    /** Pauses the stream that plays, if one does. */
    @JvmStatic
    external fun pause()

    /** Goes on with a paused stream. False when there's none. */
    @JvmStatic
    external fun play(): Boolean

    /** Says the app left the screen. Pauses the stream that plays, too. */
    @JvmStatic
    external fun stopped()

    /** Says the device has picture in picture. */
    @JvmStatic
    external fun pipAvailable()

    /** Says picture in picture is over, and whether the viewer closed it. */
    @JvmStatic
    external fun pipEnded(closed: Boolean)
}

@InvokeArg
class FrameArgs {
    var x: Double = 0.0
    var y: Double = 0.0
    var width: Double = 0.0
    var height: Double = 0.0
}

@InvokeArg
class PipArgs {
    /** The video's width over its height. */
    var shape: Double = 16.0 / 9.0
    var playing: Boolean = false
}

@InvokeArg
class VisibleArgs {
    var visible: Boolean = false
}

@InvokeArg
class PlayingArgs {
    var playing: Boolean = false
}

/**
 * Keeps a SurfaceView under the web view for mpv to draw into. The web view
 * turns transparent, and the page shows the video by leaving the player
 * area clear.
 */
@TauriPlugin
class MpvPlugin(private val activity: Activity) : Plugin(activity) {
    private var surfaceView: SurfaceView? = null
    private var webView: WebView? = null
    private var pip: PictureInPicture? = null
    private val sound = SoundTurns(activity)

    /**
     * Pauses when headphones go, so the sound doesn't move to the speaker,
     * and when the HDMI output goes, as when the TV turns off or the stick is
     * unplugged from it, and Fire TV's test criteria ask. Playback stays
     * paused when they come back. HDMI's broadcast is sticky, so the one that
     * arrives on registering only reports the current state.
     */
    private val outputReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (isInitialStickyBroadcast) return
            if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY ||
                intent.getIntExtra(AudioManager.EXTRA_AUDIO_PLUG_STATE, 1) == 0
            ) {
                MpvNative.pause()
            }
        }
    }

    override fun load(webView: WebView) {
        this.webView = webView
        val filter = IntentFilter(AudioManager.ACTION_HDMI_AUDIO_PLUG)
        filter.addAction(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        // System broadcasts, which reach a receiver that isn't exported.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            activity.registerReceiver(outputReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            activity.registerReceiver(outputReceiver, filter)
        }
        // On a slow start this comes before the web view is in the window. A
        // view keeps what's posted to it until it is.
        if (webView.parent != null) addVideoView(webView) else webView.post { addVideoView(webView) }
    }

    /** Puts the view for the video under the web view. */
    private fun addVideoView(webView: WebView) {
        val parent = webView.parent as? ViewGroup ?: return
        val view = SurfaceView(activity)
        view.holder.addCallback(object : SurfaceHolder.Callback {
            // surfaceChanged always follows with the size.
            override fun surfaceCreated(holder: SurfaceHolder) {}

            override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
                MpvNative.surfaceChanged(holder.surface, width, height)
            }

            override fun surfaceDestroyed(holder: SurfaceHolder) {
                MpvNative.surfaceChanged(null, 0, 0)
            }
        })
        // A hidden view has no surface. A load shows it.
        view.visibility = View.GONE
        parent.addView(view, 0, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        webView.setBackgroundColor(Color.TRANSPARENT)
        surfaceView = view
        if (PictureInPicture.available(activity)) {
            pip = PictureInPicture(activity, view, webView)
            MpvNative.pipAvailable()
        }
    }

    /**
     * Pauses when the app leaves the screen, as on Home. Android has already
     * taken the surface, and nothing plays in the background: there's no
     * media notification or MediaSession to control it from, and Fire TV
     * expects playback to stop. The player page shows it paused on return.
     * A device controlling this one hears that Cinette left the screen.
     */
    override fun onStop(activity: AppCompatActivity) {
        // A stream paused for a call must not go on once the app is away.
        sound.letGo()
        MpvNative.stopped()
    }

    override fun onDestroy(activity: AppCompatActivity) {
        activity.unregisterReceiver(outputReceiver)
        pip?.destroy()
    }

    /** Moves the view to a rect in the page's CSS pixels. */
    @Command
    fun setFrame(invoke: Invoke) {
        val args = invoke.parseArgs(FrameArgs::class.java)
        activity.runOnUiThread {
            pip?.placeVideo { placeVideo(args) } ?: placeVideo(args)
            invoke.resolve()
        }
    }

    private fun placeVideo(args: FrameArgs) {
        val view = surfaceView ?: return
        val web = webView ?: return
        val density = activity.resources.displayMetrics.density
        val params = view.layoutParams
        params.width = Math.round(args.width * density).toInt().coerceAtLeast(1)
        params.height = Math.round(args.height * density).toInt().coerceAtLeast(1)
        view.layoutParams = params
        view.x = web.x + (args.x * density).toFloat()
        view.y = web.y + (args.y * density).toFloat()
    }

    /** Shrinks the app to a small window with the video. */
    @Command
    fun enterPip(invoke: Invoke) {
        val args = invoke.parseArgs(PipArgs::class.java)
        activity.runOnUiThread {
            pip?.enter(args.shape, args.playing)
            invoke.resolve()
        }
    }

    /** Closes that window, if it's open. */
    @Command
    fun leavePip(invoke: Invoke) {
        activity.runOnUiThread {
            pip?.leave()
            invoke.resolve()
        }
    }

    /** Gives that window the shape of a new video. */
    @Command
    fun reshapePip(invoke: Invoke) {
        val args = invoke.parseArgs(PipArgs::class.java)
        activity.runOnUiThread {
            pip?.reshape(args.shape)
            invoke.resolve()
        }
    }

    /** Shows or hides the view. Hiding it destroys its surface. */
    @Command
    fun setVisible(invoke: Invoke) {
        val args = invoke.parseArgs(VisibleArgs::class.java)
        activity.runOnUiThread {
            surfaceView?.visibility = if (args.visible) View.VISIBLE else View.GONE
            invoke.resolve()
        }
    }

    /**
     * Whether a stream plays. While it does, the screen stays on, a TV's
     * screensaver stays off, and it has its turn with the sound.
     */
    @Command
    fun setPlaying(invoke: Invoke) {
        val args = invoke.parseArgs(PlayingArgs::class.java)
        activity.runOnUiThread {
            sound.onPlaying(args.playing)
            pip?.onPlaying(args.playing)
            if (args.playing) {
                activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
            invoke.resolve()
        }
    }
}
