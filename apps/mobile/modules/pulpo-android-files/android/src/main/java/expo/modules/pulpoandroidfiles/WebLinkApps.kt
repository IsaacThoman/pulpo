package expo.modules.pulpoandroidfiles

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build

/** Web links that an installed app other than a browser handles, such as YouTube's or Maps'. */
internal object WebLinkApps {
  /**
   * Opens [url] in the app that handles links to its site, as a tap on it in any other app would,
   * and returns whether one did. Never in a browser, and never in Pulpo itself, whose own links the
   * app opens in place or in its Custom Tab. Android 11 and later; before that, telling a browser
   * from another app would take seeing every installed app, so the link opens in the tab there.
   */
  fun open(activity: Activity, url: Uri): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false
    val view = Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE)
    if (Intent(view).setPackage(activity.packageName).resolveActivity(activity.packageManager) != null) return false
    return try {
      activity.startActivity(view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REQUIRE_NON_BROWSER))
      true
    } catch (_: ActivityNotFoundException) {
      false
    }
  }
}
