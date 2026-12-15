package expo.modules.pulposhortcuts

import android.app.Activity
import android.os.Bundle

/**
 * Receives a launcher shortcut (long-press the app icon), queues its request for the app, and
 * brings the app forward as it was. It shows nothing and is gone before it could.
 */
class PulpoShortcutActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (savedInstanceState == null) ShortcutInbox.receive(intent?.data)
    packageManager.getLaunchIntentForPackage(packageName)?.let(::startActivity)
    finish()
  }
}
