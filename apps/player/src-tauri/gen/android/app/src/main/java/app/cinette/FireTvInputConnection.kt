// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Max Boksem. See NOTICE for additional terms under GPLv3 section 7.

package app.cinette

import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inputmethod.InputConnectionWrapper
import android.webkit.WebView

/**
 * What a Fire TV's keyboard types into. That keyboard covers the page and has
 * no way to move the text cursor, so the viewer moves it in the page's own
 * field, with the keyboard closed.
 */
class FireTvInputConnection private constructor(
  private val webView: WebView,
  target: InputConnection,
) : InputConnectionWrapper(target, false) {

  /**
   * The keyboard puts the cursor at the end of the text as it opens and at the
   * start as it closes. It stays where the viewer put it instead.
   */
  override fun setSelection(start: Int, end: Int): Boolean = true

  /**
   * Back closes the keyboard with this action, as its Previous button does. A
   * WebView makes it Enter, which the page takes for the Done key. The page
   * gets an event instead (src/components/tv/TvField.tsx).
   */
  override fun performEditorAction(action: Int): Boolean {
    if (action != EditorInfo.IME_ACTION_PREVIOUS) return super.performEditorAction(action)
    webView.post {
      webView.evaluateJavascript("dispatchEvent(new Event('cinette-keyboard-closed'))", null)
    }
    return true
  }

  companion object {
    /**
     * [target], wrapped on a Fire TV. RustWebView calls it, through the
     * extension in .cargo/config.toml.
     */
    @JvmStatic
    fun wrap(webView: WebView, target: InputConnection?): InputConnection? {
      val fireTv = webView.context.packageManager.hasSystemFeature("amazon.hardware.fire_tv")
      return if (fireTv && target != null) FireTvInputConnection(webView, target) else target
    }
  }
}
