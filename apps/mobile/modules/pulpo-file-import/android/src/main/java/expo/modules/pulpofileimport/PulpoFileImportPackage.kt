package expo.modules.pulpofileimport

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

class PulpoFileImportPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context?): List<ReactActivityLifecycleListener> =
    listOf(IncomingShareListener())
}

/** Collects what the share sheet and "Open with" deliver to the main activity. */
private class IncomingShareListener : ReactActivityLifecycleListener {
  override fun onCreate(activity: Activity?, savedInstanceState: Bundle?) {
    val intent = activity?.intent ?: return
    val share = IncomingShare.from(intent) ?: return
    if (LaunchShareLedger.claim(activity, intent, share)) IncomingShares.add(share)
  }

  override fun onNewIntent(intent: Intent?): Boolean {
    intent?.let(IncomingShare::from)?.let(IncomingShares::add)
    return false
  }

  override fun onDestroy(activity: Activity?) {
    if (activity?.isFinishing == true) LaunchShareLedger.release(activity)
  }
}
