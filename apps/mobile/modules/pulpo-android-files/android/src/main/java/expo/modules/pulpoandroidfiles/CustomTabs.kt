package expo.modules.pulpoandroidfiles

import android.app.Activity
import android.graphics.Color
import android.net.Uri
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import expo.modules.kotlin.exception.CodedException

internal class NoCustomTabsException : CodedException("ERR_NO_CUSTOM_TABS", "No browser on this device shows Custom Tabs.", null)

/** Web pages open over the app in a Custom Tab drawn in the app's colors. */
internal object CustomTabs {
  /**
   * Opens [url] in the preferred browser's Custom Tab, in this task, with the page title, a share
   * action, and a toolbar and navigation bar of [barColor] (`#RRGGBB`) in the app's [dark] or light
   * scheme. Throws [NoCustomTabsException] when no browser supports Custom Tabs.
   */
  fun open(activity: Activity, url: Uri, barColor: String, dark: Boolean) {
    // Naming the browser keeps a link the app itself handles (a Pulpo share link) in the tab.
    val browser = CustomTabsClient.getPackageName(activity, null) ?: throw NoCustomTabsException()
    val color = Color.parseColor(barColor)
    val colors = CustomTabColorSchemeParams.Builder()
      .setToolbarColor(color)
      .setNavigationBarColor(color)
      .build()
    val tab = CustomTabsIntent.Builder()
      .setColorScheme(if (dark) CustomTabsIntent.COLOR_SCHEME_DARK else CustomTabsIntent.COLOR_SCHEME_LIGHT)
      .setDefaultColorSchemeParams(colors)
      .setShowTitle(true)
      .setShareState(CustomTabsIntent.SHARE_STATE_ON)
      .build()
    tab.intent.setPackage(browser)
    tab.launchUrl(activity, url)
  }
}
