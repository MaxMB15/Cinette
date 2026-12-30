package app.cinette

import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.system.Os
import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat.Type

class MainActivity : TauriActivity() {
  // Back goes to the page first. See onWebViewCreate.
  override val handleBackNavigation: Boolean = false

  private var webView: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    useCacheForTemporaryFiles()
    // Light icons in the system's bars, since the app is dark either way.
    val bars = SystemBarStyle.dark(Color.TRANSPARENT)
    enableEdgeToEdge(bars, bars)
    super.onCreate(savedInstanceState)
    keepClearOfSystemBars()
  }

  /**
   * Keeps the page and the video between the system's bars and off a camera
   * cutout. Not every WebView tells the page how much room they take. A TV has
   * none of them, and neither has picture in picture, though Android still
   * reports the phone's there.
   */
  private fun keepClearOfSystemBars() {
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val bars = insets.getInsets(Type.systemBars() or Type.displayCutout())
      if (isInPictureInPictureMode) {
        view.setPadding(0, 0, 0, 0)
      } else {
        view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      }
      insets.inset(bars)
    }
  }

  override fun onPictureInPictureModeChanged(active: Boolean, config: Configuration) {
    super.onPictureInPictureModeChanged(active, config)
    ViewCompat.requestApplyInsets(findViewById(android.R.id.content))
  }

  /**
   * Android sets no TMPDIR, so Rust's `std::env::temp_dir()`, and every
   * crate that uses it, gets /data/local/tmp, which apps can't write. This
   * points it at the app's cache folder. It runs before `super.onCreate`
   * loads the Rust library and starts its threads, and only sets the
   * variable when it differs, so a later activity never writes it while
   * Rust may be reading it.
   */
  private fun useCacheForTemporaryFiles() {
    val dir = cacheDir.absolutePath
    if (Os.getenv("TMPDIR") != dir) Os.setenv("TMPDIR", dir, true)
  }

  /**
   * Gives the page two keys of the remote that a WebView keeps from it: OK,
   * which it ignores while a text field has the focus, comes as Enter, and
   * Menu comes as ContextMenu. The system's keyboard gets them before this
   * does.
   */
  override fun dispatchKeyEvent(event: KeyEvent): Boolean =
    when (event.keyCode) {
      KeyEvent.KEYCODE_DPAD_CENTER -> super.dispatchKeyEvent(event.withKeyCode(KeyEvent.KEYCODE_ENTER))
      KeyEvent.KEYCODE_MENU -> {
        if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
          webView?.evaluateJavascript(MENU_KEY, null)
        }
        true
      }
      else -> super.dispatchKeyEvent(event)
    }

  private fun KeyEvent.withKeyCode(code: Int) =
    KeyEvent(downTime, eventTime, action, code, repeatCount, metaState, deviceId, scanCode, flags, source)

  /**
   * Opens the system's keyboard on the page's text field, as
   * `window.__cinetteKeyboard` (src/components/tv/TvField.tsx). A Fire TV's
   * WebView doesn't open it when a field takes the focus.
   */
  private class Keyboard(private val webView: WebView) {
    @JavascriptInterface
    fun show() {
      webView.post {
        webView.context
          .getSystemService(InputMethodManager::class.java)
          .showSoftInput(webView, 0)
      }
    }
  }

  /**
   * Hands Back to the page's `window.__cinetteBack` (src/hooks/useTvRemote.ts),
   * which only the TV layout sets. It answers true when it closed something or
   * went home, and false on the home page, where the app closes.
   *
   * Without it, on phones and tablets or before the page has loaded, Back does
   * what Tauri's own handling does: it goes back in the page's history, and
   * closes the app when there's none.
   */
  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    // Android tints a focused view when the last input wasn't touch. On a TV
    // that would lay a film over the page and the video under it, and the page
    // draws its own focus.
    webView.defaultFocusHighlightEnabled = false
    // Android gives a view the remote's keys once it has focus, and gives this
    // one none by itself. Until a direction key did, the page didn't get OK,
    // so Allow on a request did nothing. It runs once the view is on screen.
    webView.post { webView.requestFocus() }
    webView.addJavascriptInterface(Keyboard(webView), "__cinetteKeyboard")
    val callback = object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript("window.__cinetteBack ? window.__cinetteBack() : null") { answer ->
          when (answer) {
            "true" -> {}
            "false" -> closeAsUsual()
            else -> if (webView.canGoBack()) webView.goBack() else closeAsUsual()
          }
        }
      }

      /** Lets Android handle Back, which closes the app. */
      private fun closeAsUsual() {
        isEnabled = false
        onBackPressedDispatcher.onBackPressed()
        isEnabled = true
      }
    }
    onBackPressedDispatcher.addCallback(this, callback)
  }

  private companion object {
    const val MENU_KEY =
      "document.activeElement.dispatchEvent(new KeyboardEvent('keydown'," +
        "{ key: 'ContextMenu', bubbles: true, cancelable: true }))"
  }
}
