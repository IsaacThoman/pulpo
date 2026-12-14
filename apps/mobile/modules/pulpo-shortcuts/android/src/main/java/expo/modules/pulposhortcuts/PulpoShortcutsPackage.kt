package expo.modules.pulposhortcuts

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

class PulpoShortcutsPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context?): List<ReactActivityLifecycleListener> =
    listOf(KeyboardShortcutInstaller(), LaunchLinkListener())
}

/** Puts the keyboard shortcuts in front of the main activity's window as it is created. */
private class KeyboardShortcutInstaller : ReactActivityLifecycleListener {
  override fun onCreate(activity: Activity?, savedInstanceState: Bundle?) {
    val window = activity?.window ?: return
    val callback = window.callback ?: return
    if (callback is KeyboardShortcutWindowCallback) return
    window.callback = KeyboardShortcutWindowCallback(callback, activity.applicationInfo.loadLabel(activity.packageManager))
  }
}

/** Hands JavaScript each link the main activity is opened with once (see [LaunchLinkLedger]). */
private class LaunchLinkListener : ReactActivityLifecycleListener {
  private var activity: Activity? = null

  override fun onCreate(activity: Activity?, savedInstanceState: Bundle?) {
    if (activity == null) return
    this.activity = activity
    LaunchLinkLedger.onCreate(activity)
  }

  override fun onNewIntent(intent: Intent?): Boolean {
    val activity = activity ?: return false
    intent?.let { LaunchLinkLedger.onNewIntent(activity, it) }
    return false
  }

  override fun onDestroy(activity: Activity?) {
    if (activity?.isFinishing == true) LaunchLinkLedger.release(activity)
    if (activity === this.activity) this.activity = null
  }
}
