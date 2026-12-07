package expo.modules.pulpodevicetools

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

class PulpoReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.hasExtra(LocationManager.KEY_PROXIMITY_ENTERING) &&
      !intent.getBooleanExtra(LocationManager.KEY_PROXIMITY_ENTERING, true)
    ) {
      return
    }
    val reminderId = intent.getStringExtra(EXTRA_REMINDER_ID) ?: return
    val title = intent.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: "Reminder"
    val notes = intent.getStringExtra(EXTRA_NOTES)?.takeIf { it.isNotBlank() }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val granted = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.POST_NOTIFICATIONS,
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) return
    }

    ensureNotificationChannel(context)

    val openIntent = Intent(Intent.ACTION_VIEW, Uri.parse("pulpo://")).apply {
      setPackage(context.packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    val contentPendingIntent = PendingIntent.getActivity(
      context,
      reminderId.hashCode(),
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val notification = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.ic_popup_reminder)
      .setContentTitle(title)
      .apply { if (notes != null) setContentText(notes) }
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_REMINDER)
      .setAutoCancel(true)
      .setContentIntent(contentPendingIntent)
      .build()

    runCatching {
      NotificationManagerCompat.from(context).notify(reminderId.hashCode(), notification)
    }
  }

  companion object {
    const val CHANNEL_ID = "pulpo_reminders"
    const val CHANNEL_NAME = "Pulpo Reminders"
    const val EXTRA_REMINDER_ID = "pulpo_reminder_id"
    const val EXTRA_TITLE = "pulpo_reminder_title"
    const val EXTRA_NOTES = "pulpo_reminder_notes"

    fun ensureNotificationChannel(context: Context) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) == null) {
          val channel = NotificationChannel(
            CHANNEL_ID,
            CHANNEL_NAME,
            NotificationManager.IMPORTANCE_HIGH,
          ).apply {
            description = "Local reminders scheduled by Pulpo"
          }
          manager.createNotificationChannel(channel)
        }
      }
    }
  }
}
