package org.untitled_story.storyteller

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  private var immersiveModeEnabled: Boolean = false

  override fun onCreate(savedInstanceState: Bundle?): Unit {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    applySystemBarVisibility()
  }

  override fun onConfigurationChanged(newConfig: Configuration): Unit {
    super.onConfigurationChanged(newConfig)
    applySystemBarVisibility()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean): Unit {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) {
      applySystemBarVisibility()
    }
  }

  @SuppressLint("AddJavascriptInterface")
  override fun onWebViewCreate(webView: WebView): Unit {
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(OrientationBridge(this), "MssOrientation")
    webView.addJavascriptInterface(GalleryBridge(this), "MssGallery")
  }

  private fun setImmersiveMode(enabled: Boolean): Unit {
    immersiveModeEnabled = enabled
    applySystemBarVisibility()
  }

  private fun applySystemBarVisibility(): Unit {
    val controller: WindowInsetsControllerCompat =
      WindowCompat.getInsetsController(window, window.decorView)
    controller.systemBarsBehavior =
      WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE

    if (immersiveModeEnabled) {
      controller.hide(WindowInsetsCompat.Type.systemBars())
    } else if (resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE) {
      controller.show(WindowInsetsCompat.Type.navigationBars())
      controller.hide(WindowInsetsCompat.Type.statusBars())
    } else {
      controller.show(WindowInsetsCompat.Type.systemBars())
    }
  }

  private class OrientationBridge(private val activity: MainActivity) {
    @JavascriptInterface
    fun setLandscape(enabled: Boolean): Unit {
      activity.runOnUiThread {
        activity.requestedOrientation =
          if (enabled) {
            ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
          } else {
            ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
          }
      }
    }

    @JavascriptInterface
    fun setImmersive(enabled: Boolean): Unit {
      activity.runOnUiThread {
        activity.setImmersiveMode(enabled)
      }
    }
  }

  /**
   * Creates videos in the shared Movies folder without a picker. The system save dialog does not hand its
   * result back on some devices until the app is next brought to the foreground, so exports skip it.
   */
  private class GalleryBridge(private val activity: MainActivity) {
    @JavascriptInterface
    fun isSupported(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    /** Adds a pending entry and returns its content URI, or an empty string when it cannot be created. */
    @JavascriptInterface
    fun createVideo(displayName: String, mimeType: String): String {
      if (!isSupported()) return ""
      return try {
        val values = ContentValues().apply {
          put(MediaStore.Video.Media.DISPLAY_NAME, displayName)
          put(MediaStore.Video.Media.MIME_TYPE, mimeType)
          put(MediaStore.Video.Media.RELATIVE_PATH, "Movies/MySekaiStoryteller")
          put(MediaStore.Video.Media.IS_PENDING, 1)
        }
        activity.contentResolver
          .insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
          ?.toString() ?: ""
      } catch (error: Exception) {
        ""
      }
    }

    /** Makes a finished entry visible to the gallery. */
    @JavascriptInterface
    fun publishVideo(uri: String): Boolean {
      return try {
        val values = ContentValues().apply { put(MediaStore.Video.Media.IS_PENDING, 0) }
        activity.contentResolver.update(Uri.parse(uri), values, null, null) > 0
      } catch (error: Exception) {
        false
      }
    }

    /** Removes an entry whose export did not finish. */
    @JavascriptInterface
    fun discardVideo(uri: String): Boolean {
      return try {
        activity.contentResolver.delete(Uri.parse(uri), null, null) > 0
      } catch (error: Exception) {
        false
      }
    }
  }
}
