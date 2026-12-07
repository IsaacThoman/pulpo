package expo.modules.pulpodevicetools

import android.content.Intent
import android.provider.AlarmClock
import java.util.Calendar

class ClockPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf(
    "alarm_set",
    "alarm_dismiss",
    "alarm_snooze",
    "timer_set",
    "timer_dismiss",
    "alarms_open",
    "timers_open",
  )

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    return when (tool) {
      "alarm_set" -> setAlarm(args, toolContext)
      "alarm_dismiss" -> dismissAlarm(args, toolContext)
      "alarm_snooze" -> snoozeAlarm(args, toolContext)
      "timer_set" -> setTimer(args, toolContext)
      "timer_dismiss" -> dismissTimer(args, toolContext)
      "alarms_open" -> openAlarms(toolContext)
      "timers_open" -> openTimers(toolContext)
      else -> PhoneToolResult.Failure("unsupported", "Unsupported clock tool: $tool")
    }
  }

  private fun setAlarm(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val hour = ToolArgs.int(args, "hour")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: hour (0-23).")
    val minute = ToolArgs.int(args, "minute") ?: 0
    if (hour !in 0..23 || minute !in 0..59) {
      return PhoneToolResult.Failure("invalid_arguments", "Alarm hour must be 0-23 and minute must be 0-59.")
    }

    val label = ToolArgs.string(args, "label", "message")
    val skipUi = ToolArgs.bool(args, "skipUi") ?: true
    val vibrate = ToolArgs.bool(args, "vibrate")
    val days = parseDays(ToolArgs.list(args, "daysOfWeek", "days"))

    val intent = Intent(AlarmClock.ACTION_SET_ALARM).apply {
      putExtra(AlarmClock.EXTRA_HOUR, hour)
      putExtra(AlarmClock.EXTRA_MINUTES, minute)
      putExtra(AlarmClock.EXTRA_SKIP_UI, skipUi)
      if (label != null) putExtra(AlarmClock.EXTRA_MESSAGE, label)
      if (vibrate != null) putExtra(AlarmClock.EXTRA_VIBRATE, vibrate)
      if (days.isNotEmpty()) putIntegerArrayListExtra(AlarmClock.EXTRA_DAYS, ArrayList(days))
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    if (intent.resolveActivity(toolContext.context.packageManager) == null) {
      return PhoneToolResult.Failure("unavailable", "No clock app is available to set an alarm.")
    }

    toolContext.context.startActivity(intent)
    val timeStr = String.format("%02d:%02d", hour, minute)
    val labelSuffix = label?.let { " (\"$it\")" }.orEmpty()
    return PhoneToolResult.Success(
      text = "Set alarm for $timeStr$labelSuffix.",
      data = buildMap {
        put("hour", hour)
        put("minute", minute)
        if (label != null) put("label", label)
        if (days.isNotEmpty()) put("days", days)
      },
    )
  }

  private fun setTimer(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val explicitSeconds = ToolArgs.int(args, "seconds", "durationSeconds")
    val minutes = ToolArgs.int(args, "minutes") ?: 0
    val hours = ToolArgs.int(args, "hours") ?: 0
    val totalSeconds = explicitSeconds ?: (hours * 3600 + minutes * 60)

    if (totalSeconds <= 0) {
      return PhoneToolResult.Failure("invalid_arguments", "Timer duration must be greater than 0 seconds.")
    }

    val label = ToolArgs.string(args, "label", "message")
    val skipUi = ToolArgs.bool(args, "skipUi") ?: true

    val intent = Intent(AlarmClock.ACTION_SET_TIMER).apply {
      putExtra(AlarmClock.EXTRA_LENGTH, totalSeconds)
      putExtra(AlarmClock.EXTRA_SKIP_UI, skipUi)
      if (label != null) putExtra(AlarmClock.EXTRA_MESSAGE, label)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    if (intent.resolveActivity(toolContext.context.packageManager) == null) {
      return PhoneToolResult.Failure("unavailable", "No clock app is available to start a timer.")
    }

    toolContext.context.startActivity(intent)
    val labelSuffix = label?.let { " (\"$it\")" }.orEmpty()
    return PhoneToolResult.Success(
      text = "Started timer for ${formatDuration(totalSeconds)}$labelSuffix.",
      data = buildMap {
        put("seconds", totalSeconds)
        if (label != null) put("label", label)
      },
    )
  }

  private fun openAlarms(toolContext: PhoneToolContext): PhoneToolResult {
    val intent = Intent(AlarmClock.ACTION_SHOW_ALARMS).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    if (intent.resolveActivity(toolContext.context.packageManager) == null) {
      return PhoneToolResult.Failure("unavailable", "No clock app is available to open alarms.")
    }
    toolContext.context.startActivity(intent)
    return PhoneToolResult.Success(text = "Opened alarms.")
  }

  private fun openTimers(toolContext: PhoneToolContext): PhoneToolResult {
    val intent = Intent(AlarmClock.ACTION_SHOW_TIMERS).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    if (intent.resolveActivity(toolContext.context.packageManager) == null) {
      return PhoneToolResult.Failure("unavailable", "No clock app is available to open timers.")
    }
    toolContext.context.startActivity(intent)
    return PhoneToolResult.Success(text = "Opened timers.")
  }

  private fun dismissAlarm(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val mode = ToolArgs.string(args, "searchMode")?.lowercase()
    val label = ToolArgs.string(args, "label", "message")
    val hour = ToolArgs.int(args, "hour")
    val minute = ToolArgs.int(args, "minute")

    val searchMode = when (mode) {
      "all" -> AlarmClock.ALARM_SEARCH_MODE_ALL
      "label" -> AlarmClock.ALARM_SEARCH_MODE_LABEL
      "time" -> AlarmClock.ALARM_SEARCH_MODE_TIME
      "next" -> AlarmClock.ALARM_SEARCH_MODE_NEXT
      else -> when {
        label != null -> AlarmClock.ALARM_SEARCH_MODE_LABEL
        hour != null -> AlarmClock.ALARM_SEARCH_MODE_TIME
        else -> AlarmClock.ALARM_SEARCH_MODE_NEXT
      }
    }

    val intent = Intent(AlarmClock.ACTION_DISMISS_ALARM).apply {
      putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, searchMode)
      if (label != null) putExtra(AlarmClock.EXTRA_MESSAGE, label)
      if (hour != null) {
        putExtra(AlarmClock.EXTRA_HOUR, hour.coerceIn(0, 23))
        putExtra(AlarmClock.EXTRA_MINUTES, (minute ?: 0).coerceIn(0, 59))
      }
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    if (intent.resolveActivity(toolContext.context.packageManager) == null) {
      return PhoneToolResult.Failure("unavailable", "No clock app is available to dismiss alarms.")
    }
    toolContext.context.startActivity(intent)
    val detail = label?.let { " (\"$it\")" }
      ?: hour?.let { " (${String.format("%02d:%02d", it, minute ?: 0)})" }
      ?: if (searchMode == AlarmClock.ALARM_SEARCH_MODE_ALL) " (all)" else ""
    return PhoneToolResult.Success(text = "Dismissed alarm$detail.")
  }

  private fun snoozeAlarm(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val minutes = ToolArgs.int(args, "snoozeDurationMinutes", "minutes")
    val intent = Intent(AlarmClock.ACTION_SNOOZE_ALARM).apply {
      if (minutes != null && minutes in 1..60) {
        putExtra(AlarmClock.EXTRA_ALARM_SNOOZE_DURATION, minutes)
      }
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    if (intent.resolveActivity(toolContext.context.packageManager) == null) {
      return PhoneToolResult.Failure("unavailable", "No clock app is available to snooze alarms.")
    }
    toolContext.context.startActivity(intent)
    val detail = minutes?.let { " for $it minute(s)" }.orEmpty()
    return PhoneToolResult.Success(text = "Snoozed alarm$detail.")
  }

  private fun dismissTimer(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val label = ToolArgs.string(args, "label", "message")
    val intent = Intent(AlarmClock.ACTION_DISMISS_TIMER).apply {
      if (label != null) putExtra(AlarmClock.EXTRA_MESSAGE, label)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    if (intent.resolveActivity(toolContext.context.packageManager) == null) {
      return PhoneToolResult.Failure("unavailable", "No clock app is available to dismiss timers.")
    }
    toolContext.context.startActivity(intent)
    val detail = label?.let { " (\"$it\")" }.orEmpty()
    return PhoneToolResult.Success(text = "Dismissed timer$detail.")
  }

  private fun parseDays(rawDays: List<Any?>?): List<Int> {
    if (rawDays.isNullOrEmpty()) return emptyList()
    return rawDays.mapNotNull { entry ->
      when (entry) {
        is Number -> entry.toInt().takeIf { it in Calendar.SUNDAY..Calendar.SATURDAY }
        is String -> when (entry.trim().lowercase().take(3)) {
          "sun" -> Calendar.SUNDAY
          "mon" -> Calendar.MONDAY
          "tue" -> Calendar.TUESDAY
          "wed" -> Calendar.WEDNESDAY
          "thu" -> Calendar.THURSDAY
          "fri" -> Calendar.FRIDAY
          "sat" -> Calendar.SATURDAY
          else -> entry.trim().toIntOrNull()?.takeIf { it in Calendar.SUNDAY..Calendar.SATURDAY }
        }
        else -> null
      }
    }.distinct()
  }

  private fun formatDuration(totalSeconds: Int): String {
    val h = totalSeconds / 3600
    val m = (totalSeconds % 3600) / 60
    val s = totalSeconds % 60
    return buildList {
      if (h > 0) add("${h}h")
      if (m > 0) add("${m}m")
      if (s > 0 || isEmpty()) add("${s}s")
    }.joinToString(" ")
  }
}
