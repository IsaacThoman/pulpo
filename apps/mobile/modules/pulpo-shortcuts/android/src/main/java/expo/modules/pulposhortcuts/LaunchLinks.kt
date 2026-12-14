package expo.modules.pulposhortcuts

import android.app.Activity
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import java.security.MessageDigest

/**
 * React Native reports the main activity's intent as the link the app was opened with, and Android
 * hands a recreated activity the intent it was first started with: after a configuration change it
 * does not handle, and when the task comes back from Recents after the process was ended. The
 * shared chat, folder or assistant chat a link opened would then open again over where the user
 * was. Each link the activity is handed is remembered for its task, across process death too, and
 * taken off the intent of every later activity, so JavaScript sees it once.
 */
internal object LaunchLinkLedger {
  private const val PREFERENCES = "pulpo_shortcuts"
  private const val KEY = "launchLinks"
  private const val CAPACITY = 16

  /** Called as the activity is created: a link it was handed before, or one from Recents, is dropped. */
  fun onCreate(activity: Activity) {
    val intent = activity.intent ?: return
    val link = linkOf(intent) ?: return
    // Reopened from Recents after the activity was closed: the link was taken long ago.
    val fromHistory = (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    if (!fromHistory && remember(activity, link)) return
    activity.intent = Intent(intent).setData(null)
  }

  /**
   * A link that reaches the running activity becomes its intent, so JavaScript that is still
   * starting reads it as the launch link; React Native drops it otherwise.
   */
  fun onNewIntent(activity: Activity, intent: Intent) {
    val link = linkOf(intent) ?: return
    remember(activity, link)
    activity.intent = intent
  }

  /** The activity was closed for good, so the same link opened again is a new one. */
  fun release(activity: Activity) {
    store(activity).edit().remove(KEY).apply()
  }

  // Shared and opened files are pulpo-file-import's, which keeps its own ledger.
  private fun linkOf(intent: Intent): Uri? =
    intent.data?.takeIf { intent.action == Intent.ACTION_VIEW && it.scheme != ContentResolver.SCHEME_CONTENT }

  /** Records the link for the activity's task; false when it was already recorded. */
  private fun remember(activity: Activity, link: Uri): Boolean {
    val preferences = store(activity)
    val entry = "${activity.taskId}:${fingerprint(link)}"
    val entries = preferences.getString(KEY, null)?.split('\n')?.filter(String::isNotEmpty).orEmpty()
    if (entry in entries) return false
    preferences.edit().putString(KEY, (entries + entry).takeLast(CAPACITY).joinToString("\n")).apply()
    return true
  }

  private fun store(context: Context) = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  private fun fingerprint(link: Uri): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(link.toString().toByteArray())
    return digest.joinToString("") { "%02x".format(it) }
  }
}
