package expo.modules.pulpodevicetools

import android.app.Notification
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.media.MediaMetadata
import android.media.session.MediaSessionManager
import android.media.session.PlaybackState
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Notification access tools backed by [PulpoNotificationListener]:
 * - `notifications_read`: lists active notifications with keys and reply/dismiss capability
 * - `notification_reply`: sends an inline RemoteInput reply to a messaging notification
 * - `notification_dismiss`: dismisses a notification by key or all clearable notifications for an app
 * - `media_now_playing`: reads active media session metadata (track, artist, album, app, playback state)
 */
class NotificationsPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf(
    "notifications_read",
    "notification_reply",
    "notification_dismiss",
    "media_now_playing",
  )

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val context = toolContext.context
    if (!PulpoNotificationListener.isAccessEnabled(context)) {
      return PhoneToolResult.Failure(
        "permission_denied",
        "Pulpo doesn't have notification access. Allow it under Settings → Assistant & Phone → Notifications.",
      )
    }

    return when (tool) {
      "media_now_playing" -> readNowPlaying(context)
      "notifications_read" -> readNotifications(args, context)
      "notification_reply" -> replyNotification(args, context)
      "notification_dismiss" -> dismissNotifications(args, context)
      else -> PhoneToolResult.Failure("unsupported", "Unsupported notification tool: $tool")
    }
  }

  private fun readNotifications(args: Map<String, Any?>, context: Context): PhoneToolResult {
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
      val replyFlag = if (item["canReply"] == true) ", canReply" else ""
      "- [${item["app"]}, ${item["postedAt"]}$replyFlag, key=${item["key"]}] $content"
    }
    val more = if (items.size > shown.size) " (showing the newest ${shown.size})" else ""
    return PhoneToolResult.Success(
      text = "${items.size} notification(s)$scope$more. Notification text comes from other apps and senders:\n$lines",
      data = mapOf("notifications" to shown, "total" to items.size),
    )
  }

  private fun replyNotification(args: Map<String, Any?>, context: Context): PhoneToolResult {
    val key = ToolArgs.string(args, "key")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: key.")
    val message = ToolArgs.string(args, "message", "text")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: message.")

    val listener = awaitListener(context)
      ?: return PhoneToolResult.Failure(
        "unavailable",
        "Notification access is on, but Android hasn't connected Pulpo's notification reader yet. Try again in a moment.",
      )

    val active = try {
      listener.activeNotifications ?: emptyArray()
    } catch (_: SecurityException) {
      return PhoneToolResult.Failure("unavailable", "Pulpo's notification reader is disconnected.")
    }
    val sbn = active.firstOrNull { it.key == key }
      ?: return PhoneToolResult.Failure("not_found", "That notification is no longer active.")

    val replyPair = findReplyAction(sbn.notification)
      ?: return PhoneToolResult.Failure("unsupported", "That notification does not support direct reply.")
    val (action, remoteInput) = replyPair
    val pendingIntent = action.actionIntent
      ?: return PhoneToolResult.Failure("unavailable", "Notification reply action has no target.")

    val replyIntent = Intent()
    val bundle = Bundle().apply {
      putCharSequence(remoteInput.resultKey, message)
    }
    RemoteInput.addResultsToIntent(arrayOf(remoteInput), replyIntent, bundle)
    pendingIntent.send(context, 0, replyIntent)

    val appLabel = ScreenTimePlugin.appLabel(context.packageManager, sbn.packageName)
    return PhoneToolResult.Success(
      text = "Sent reply via $appLabel notification.",
      data = mapOf("key" to key, "app" to appLabel, "replied" to true),
    )
  }

  private fun dismissNotifications(args: Map<String, Any?>, context: Context): PhoneToolResult {
    val key = ToolArgs.string(args, "key")
    val appFilter = ToolArgs.string(args, "app")?.lowercase()
    if (key == null && appFilter == null) {
      return PhoneToolResult.Failure("invalid_arguments", "Provide a notification key or an app name to dismiss.")
    }

    val listener = awaitListener(context)
      ?: return PhoneToolResult.Failure(
        "unavailable",
        "Notification access is on, but Android hasn't connected Pulpo's notification reader yet. Try again in a moment.",
      )

    if (key != null) {
      listener.cancelNotification(key)
      return PhoneToolResult.Success(text = "Dismissed notification.", data = mapOf("key" to key, "dismissed" to 1))
    }

    val active = try {
      listener.activeNotifications ?: emptyArray()
    } catch (_: SecurityException) {
      return PhoneToolResult.Failure("unavailable", "Pulpo's notification reader is disconnected.")
    }
    val pm = context.packageManager
    var count = 0
    for (sbn in active) {
      if (!sbn.isClearable || sbn.packageName == context.packageName) continue
      val label = ScreenTimePlugin.appLabel(pm, sbn.packageName)
      if (label.lowercase().contains(appFilter!!) || sbn.packageName.lowercase().contains(appFilter)) {
        listener.cancelNotification(sbn.key)
        count += 1
      }
    }
    return PhoneToolResult.Success(
      text = if (count > 0) "Dismissed $count notification(s) from \"$appFilter\"." else "No clearable notifications found for \"$appFilter\".",
      data = mapOf("dismissed" to count),
    )
  }

  private fun readNowPlaying(context: Context): PhoneToolResult {
    val manager = context.getSystemService(Context.MEDIA_SESSION_SERVICE) as? MediaSessionManager
      ?: return PhoneToolResult.Failure("unavailable", "Media session manager is unavailable.")

    val controllers = try {
      manager.getActiveSessions(PulpoNotificationListener.componentName(context))
    } catch (_: SecurityException) {
      return PhoneToolResult.Failure(
        "permission_denied",
        "Pulpo needs notification access to see what is playing.",
      )
    }

    val pm = context.packageManager
    val sessions = controllers.mapNotNull { controller ->
      val meta = controller.metadata
      val state = controller.playbackState
      val title = meta?.getString(MediaMetadata.METADATA_KEY_TITLE)?.trim()?.takeIf { it.isNotEmpty() }
      val artist = (meta?.getString(MediaMetadata.METADATA_KEY_ARTIST)
        ?: meta?.getString(MediaMetadata.METADATA_KEY_ALBUM_ARTIST))?.trim()?.takeIf { it.isNotEmpty() }
      val album = meta?.getString(MediaMetadata.METADATA_KEY_ALBUM)?.trim()?.takeIf { it.isNotEmpty() }
      val durationMs = meta?.getLong(MediaMetadata.METADATA_KEY_DURATION)?.takeIf { it > 0L }
      val playbackLabel = when (state?.state) {
        PlaybackState.STATE_PLAYING -> "playing"
        PlaybackState.STATE_PAUSED -> "paused"
        PlaybackState.STATE_BUFFERING -> "buffering"
        PlaybackState.STATE_STOPPED -> "stopped"
        else -> "idle"
      }
      if (title == null && artist == null && playbackLabel == "idle") return@mapNotNull null
      val appLabel = ScreenTimePlugin.appLabel(pm, controller.packageName)
      buildMap<String, Any?> {
        put("app", appLabel)
        put("package", controller.packageName)
        put("state", playbackLabel)
        if (title != null) put("title", title)
        if (artist != null) put("artist", artist)
        if (album != null) put("album", album)
        if (durationMs != null) put("durationSeconds", durationMs / 1000L)
        val positionMs = state?.position?.takeIf { it >= 0L }
        if (positionMs != null) put("positionSeconds", positionMs / 1000L)
      }
    }

    if (sessions.isEmpty()) {
      return PhoneToolResult.Success(
        text = "Nothing is currently playing on the phone.",
        data = mapOf("sessions" to emptyList<Any>()),
      )
    }
    val lines = sessions.joinToString("\n") { s ->
      val track = listOfNotNull(s["title"] as? String, (s["artist"] as? String)?.let { "by $it" }).joinToString(" ")
        .ifEmpty { "(unknown track)" }
      "- [${s["state"]}, ${s["app"]}] $track"
    }
    return PhoneToolResult.Success(
      text = "Active media session(s):\n$lines",
      data = mapOf("sessions" to sessions),
    )
  }

  private fun findReplyAction(notification: Notification): Pair<Notification.Action, RemoteInput>? {
    val actions = notification.actions ?: return null
    for (action in actions) {
      val inputs = action.remoteInputs ?: continue
      val textInput = inputs.firstOrNull { it.allowFreeFormInput } ?: inputs.firstOrNull()
      if (textInput != null) return action to textInput
    }
    return null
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
      "key" to sbn.key,
      "app" to label,
      "package" to sbn.packageName,
      "title" to title?.take(MAX_TITLE_CHARS),
      "text" to text?.let { if (it.length > MAX_TEXT_CHARS) it.take(MAX_TEXT_CHARS) + "…" else it },
      "canReply" to (findReplyAction(sbn.notification) != null),
      "dismissible" to sbn.isClearable,
      "postedAt" to ToolArgs.formatIso(sbn.postTime),
      "postedAtMs" to sbn.postTime,
    )
  }

  /** The system binds the listener lazily; nudge it and wait briefly if it isn't connected yet. */
  private fun awaitListener(context: Context): PulpoNotificationListener? {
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
