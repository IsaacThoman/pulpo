package expo.modules.pulposhortcuts

import android.app.Activity
import android.content.Context
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

class PulpoShortcutsPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context?): List<ReactActivityLifecycleListener> =
    listOf(KeyboardShortcutInstaller())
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
