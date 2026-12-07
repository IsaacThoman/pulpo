package expo.modules.pulpodevicetools

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Restores reminder alarms after a reboot or app update, since Android drops them. */
class PulpoReminderBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    when (intent.action) {
      Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED ->
        runCatching { RemindersPlugin().rescheduleAll(context.applicationContext) }
    }
  }
}
