package expo.modules.pulpodoceditor

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceResponse
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebStorageCompat
import java.io.ByteArrayInputStream
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import org.json.JSONObject
import org.json.JSONTokener

/*
 * Hosts the document editor page (built from apps/mobile/editor). The page is loaded from APK assets under
 * an origin of its own, with a CSP that loads nothing from anywhere, and talks to the app only through
 * the `pulpoEditorAndroid` channel. The app owns the document; the page is a replica, so this view can
 * rebuild it whenever the renderer process goes away.
 */
private const val EDITOR_ORIGIN = "https://pulpo-editor.local"
private val pages = setOf("markdown", "document", "spreadsheet", "presentation")
private const val EDITOR_PROFILE = "pulpo-editor"
private const val CHANNEL = "pulpoEditorAndroid"

@SuppressLint("SetJavaScriptEnabled", "ViewConstructor")
class PulpoDocEditorView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onMessage by EventDispatcher()
  private val onTerminate by EventDispatcher()
  @Suppress("unused") private val onToolbarAction by EventDispatcher()

  var instanceId = ""
  @Volatile private var editorUrl: String? = null
  private val loader = WebViewAssetLoader.Builder()
    .setDomain("pulpo-editor.local")
    .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(context))
    .build()
  private var background = Color.TRANSPARENT
  private var webView: WebView = makeWebView()
  private var finalStateSent = false
  private var finalStatePending = false
  private var destroyed = false
  private val main = Handler(Looper.getMainLooper())

  init {
    addView(webView, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  private fun makeWebView(): WebView {
    val view = WebView(context)
    // Use an editor-only profile where available. No cookies, form data, DOM storage
    // or HTTP cache. Never clear browsing data belonging to other app WebViews.
    if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
      WebViewCompat.setProfile(view, EDITOR_PROFILE)
      val profile = WebViewCompat.getProfile(view)
      profile.cookieManager.setAcceptCookie(false)
      clearEditorStorage(view)
    }
    view.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = false
      blockNetworkLoads = true
      setGeolocationEnabled(false)
      saveFormData = false
      databaseEnabled = false
      allowFileAccess = false
      allowContentAccess = false
      javaScriptCanOpenWindowsAutomatically = false
      setSupportMultipleWindows(false)
      mediaPlaybackRequiresUserGesture = true
      cacheMode = WebSettings.LOAD_NO_CACHE
      setSupportZoom(false)
      builtInZoomControls = false
      displayZoomControls = false
    }
    view.setBackgroundColor(background)
    view.isVerticalScrollBarEnabled = true
    view.overScrollMode = OVER_SCROLL_IF_CONTENT_SCROLLS
    view.webViewClient = object : WebViewClient() {
      // The page itself only; links are opened by the app (the editor reports taps on them).
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true

      override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
        // Compare the complete encoded URL before handing a path to AssetManager.
        if (request.isForMainFrame && request.method == "GET" && request.url.toString() == editorUrl) {
          loader.shouldInterceptRequest(request.url)?.let { response ->
            response.responseHeaders = mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff", "Referrer-Policy" to "no-referrer")
            return response
          }
        }
        return WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
          mapOf("Cache-Control" to "no-store", "Referrer-Policy" to "no-referrer"), ByteArrayInputStream(ByteArray(0)))
      }

      override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        main.post { replaceWebView() }
        return true
      }
    }
    if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
      // Only the editor's own origin can post to the app.
      WebViewCompat.addWebMessageListener(view, CHANNEL, setOf(EDITOR_ORIGIN)) { _, message, sourceOrigin, isMainFrame, _ ->
        val data = message.data
        if (isMainFrame && sourceOrigin.toString() == EDITOR_ORIGIN && data != null) onMessage(mapOf("data" to data))
      }
    } else {
      view.addJavascriptInterface(object {
        @JavascriptInterface
        fun postMessage(data: String) {
          main.post {
            if (!destroyed && view === webView && editorUrl != null && webView.url == editorUrl) {
              onMessage(mapOf("data" to data))
            }
          }
        }
      }, CHANNEL)
    }
    return view
  }

  private fun clearEditorStorage(view: WebView) {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return
    val profile = WebViewCompat.getProfile(view)
    if (WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
      WebStorageCompat.deleteBrowsingData(profile.webStorage) {}
    } else {
      profile.webStorage.deleteAllData()
      profile.cookieManager.removeAllCookies(null)
    }
  }

  /** The renderer process ended: the old web view cannot be used again, so a new one loads the page. */
  private fun replaceWebView() {
    val dead = webView
    removeView(dead)
    dead.destroy()
    // A final state asked of the dead page never comes: the app stops waiting for it.
    if (finalStatePending) {
      finalStatePending = false
      PulpoDocEditorModule.current?.sendFinalState(instanceId, null)
    }
    // Torn down meanwhile: nothing is shown any more, so no new page is started.
    if (destroyed) return
    finalStateSent = false
    webView = makeWebView()
    addView(webView, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    // React Native lays out this view's children only once; the new one is sized here, or it stays empty.
    measureAndLayout()
    onTerminate(mapOf<String, Any>())
    editorUrl?.let { webView.loadUrl(it) }
  }

  fun load(value: String) {
    if (value !in pages) return
    val url = "$EDITOR_ORIGIN/pulpo-editors/$value/index.html"
    if (editorUrl == url) return
    editorUrl = url
    webView.loadUrl(url)
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    if (visibility == VISIBLE) finalStateSent = false
    else if (editorUrl != null) sendFinalState()
  }

  fun setPageBackground(hex: String) {
    background = try { Color.parseColor(hex) } catch (_: IllegalArgumentException) { Color.TRANSPARENT }
    setBackgroundColor(background)
    webView.setBackgroundColor(background)
  }

  fun post(message: String) {
    // A JSON string is a JavaScript string literal once quoted.
    webView.evaluateJavascript("window.pulpoEditor && window.pulpoEditor.receive(${JSONObject.quote(message)})", null)
  }

  fun dismissKeyboard() {
    webView.clearFocus()
    val input = context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
    input.hideSoftInputFromWindow(webView.windowToken, 0)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    finalStateSent = false
  }

  /*
   * Leaving the screen: the page may hold an edit whose message is still on its way, so its whole state is
   * pulled one last time and handed to the app, which merges it (merges are idempotent).
   */
  override fun onDetachedFromWindow() {
    sendFinalState()
    super.onDetachedFromWindow()
  }

  private fun sendFinalState() {
    if (finalStateSent || editorUrl == null || destroyed) return
    finalStateSent = true
    finalStatePending = true
    val id = instanceId
    val view = webView
    view.evaluateJavascript("window.pulpoEditorState ? window.pulpoEditorState() : null") { result ->
      val state = try { JSONTokener(result ?: "null").nextValue() as? String } catch (_: Exception) { null }
      PulpoDocEditorModule.current?.sendFinalState(id, state)
      finalStatePending = false
      // The view outlived its screen only to answer.
      if (destroyed) view.destroy()
    }
  }

  /** React Native removed the view for good; the web view goes once any final state was answered. */
  fun cleanup() {
    if (destroyed) return
    sendFinalState()
    destroyed = true
    clearEditorStorage(webView)
    if (!finalStatePending) webView.destroy()
  }
}
