package expo.modules.pulpodevicetools

import android.content.ComponentName
import android.content.Context
import android.service.notification.NotificationListenerService
import androidx.core.app.NotificationManagerCompat

/**
 * Bound by the system only while the user has turned on notification access for Pulpo. It does
 * nothing on its own: `notifications_read` reads the active notifications from the connected
 * instance when the user asks for them.
 */
class PulpoNotificationListener : NotificationListenerService() {
  override fun onListenerConnected() {
    super.onListenerConnected()
    connected = this
  }

  override fun onListenerDisconnected() {
    if (connected === this) connected = null
    super.onListenerDisconnected()
  }

  override fun onDestroy() {
    if (connected === this) connected = null
    super.onDestroy()
  }

  companion object {
    @Volatile
    var connected: PulpoNotificationListener? = null
      private set

    fun componentName(context: Context): ComponentName =
      ComponentName(context, PulpoNotificationListener::class.java)

    /** Whether the user has enabled notification access for Pulpo in system settings. */
    fun isAccessEnabled(context: Context): Boolean =
      NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName)
  }
}
