package expo.modules.pulpodevicetools

import android.app.Notification
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/** `notifications_read`: the notifications currently shown, through [PulpoNotificationListener]. */
class NotificationsPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf("notifications_read")

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val context = toolContext.context
    if (!PulpoNotificationListener.isAccessEnabled(context)) {
      return PhoneToolResult.Failure(
        "permission_denied",
        "Pulpo doesn't have notification access. Allow it under Settings → Assistant & Phone → Notifications.",
      )
    }
    val listener = awaitListener(context)
      ?: return PhoneToolResult.Failure(
        "unavailable",
        "Notification access is on, but Android hasn't connected Pulpo's notification reader yet. Try again in a moment.",
      )

    val appFilter = ToolArgs.string(args, "app")?.lowercase()
    val limit = (ToolArgs.int(args, "limit") ?: 20).coerceIn(1, MAX_LIMIT)
    val active: Array<StatusBarNotification> = try {
      listener.activeNotifications ?: emptyArray()
    } catch (_: SecurityException) {
      return PhoneToolResult.Failure("unavailable", "Pulpo's notification reader is disconnected. Try again in a moment.")
    }

    val pm = context.packageManager
    val labels = HashMap<String, String>()
    val items = active
      .asSequence()
      .filter { it.packageName != context.packageName }
      .filter { sbn ->
        val flags = sbn.notification.flags
        flags and Notification.FLAG_GROUP_SUMMARY == 0 &&
          flags and Notification.FLAG_FOREGROUND_SERVICE == 0 &&
          !sbn.isOngoing
      }
      .map { sbn -> sbn to labels.getOrPut(sbn.packageName) { ScreenTimePlugin.appLabel(pm, sbn.packageName) } }
      .filter { (sbn, label) ->
        appFilter == null || label.lowercase().contains(appFilter) || sbn.packageName.lowercase().contains(appFilter)
      }
      .mapNotNull { (sbn, label) -> describe(sbn, label) }
      .sortedByDescending { it["postedAtMs"] as Long }
      .toList()

    val shown = items.take(limit).map { it - "postedAtMs" }
    val scope = if (appFilter != null) " from \"$appFilter\"" else ""
    if (shown.isEmpty()) {
      return PhoneToolResult.Success(text = "No notifications$scope right now.", data = mapOf("notifications" to emptyList<Any>(), "total" to 0))
    }
    val lines = shown.joinToString("\n") { item ->
      val title = item["title"] as String?
      val body = item["text"] as String?
      val content = listOfNotNull(title, body).joinToString(": ").ifEmpty { "(no text)" }
      "- [${item["app"]}, ${item["postedAt"]}] $content"
    }
    val more = if (items.size > shown.size) " (showing the newest ${shown.size})" else ""
    return PhoneToolResult.Success(
      text = "${items.size} notification(s)$scope$more. Notification text comes from other apps and senders:\n$lines",
      data = mapOf("notifications" to shown, "total" to items.size),
    )
  }

  private fun describe(sbn: StatusBarNotification, label: String): Map<String, Any?>? {
    val extras: Bundle = sbn.notification.extras ?: Bundle.EMPTY
    val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim()?.takeIf { it.isNotEmpty() }
    val text = (
      extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
        ?: extras.getCharSequence(Notification.EXTRA_TEXT)
        ?: extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES)?.joinToString("\n")
      )?.toString()?.trim()?.takeIf { it.isNotEmpty() }
    if (title == null && text == null) return null
    return mapOf(
      "app" to label,
      "package" to sbn.packageName,
      "title" to title?.take(MAX_TITLE_CHARS),
      "text" to text?.let { if (it.length > MAX_TEXT_CHARS) it.take(MAX_TEXT_CHARS) + "…" else it },
      "postedAt" to ToolArgs.formatIso(sbn.postTime),
      "postedAtMs" to sbn.postTime,
    )
  }

  /** The system binds the listener lazily; nudge it and wait briefly if it isn't connected yet. */
  private fun awaitListener(context: android.content.Context): PulpoNotificationListener? {
    PulpoNotificationListener.connected?.let { return it }
    runCatching { NotificationListenerService.requestRebind(PulpoNotificationListener.componentName(context)) }
    val deadline = System.currentTimeMillis() + REBIND_WAIT_MS
    while (System.currentTimeMillis() < deadline) {
      PulpoNotificationListener.connected?.let { return it }
      Thread.sleep(100)
    }
    return PulpoNotificationListener.connected
  }

  private companion object {
    const val MAX_LIMIT = 50
    const val MAX_TITLE_CHARS = 120
    const val MAX_TEXT_CHARS = 500
    const val REBIND_WAIT_MS = 2_000L
  }
}
