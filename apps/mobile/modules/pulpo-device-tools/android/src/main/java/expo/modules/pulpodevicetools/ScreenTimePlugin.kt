package expo.modules.pulpodevicetools

import android.Manifest
import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Process
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** `screen_time_read`: per-app foreground time from usage access, most used first. */
class ScreenTimePlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf("screen_time_read")

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val context = toolContext.context
    if (!hasUsageAccess(context)) {
      return PhoneToolResult.Failure(
        "permission_denied",
        "Pulpo doesn't have usage access. Allow it under Settings → Assistant & Phone → Screen time.",
      )
    }

    val zone = ZoneId.systemDefault()
    val now = System.currentTimeMillis()
    val startArg = args["startIso"] ?: args["start"]
    val endArg = args["endIso"] ?: args["end"]
    val start = if (startArg != null) {
      ToolArgs.parseIsoTimestamp(startArg, zone)
        ?: return PhoneToolResult.Failure("invalid_arguments", "Invalid startIso.")
    } else {
      LocalDate.now(zone).atStartOfDay(zone).toInstant().toEpochMilli()
    }
    val end = if (endArg != null) {
      ToolArgs.parseIsoTimestamp(endArg, zone)
        ?: return PhoneToolResult.Failure("invalid_arguments", "Invalid endIso.")
    } else {
      now
    }.coerceAtMost(now)
    if (end <= start) {
      return PhoneToolResult.Failure("invalid_arguments", "endIso must be after startIso and not in the future.")
    }
    val limit = (ToolArgs.int(args, "limit") ?: 10).coerceIn(1, 50)

    val usageStats = context.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager
      ?: return PhoneToolResult.Failure("unavailable", "Usage stats aren't available on this phone.")
    val foreground = foregroundTimes(usageStats, start, end)

    val pm = context.packageManager
    val excluded = homePackages(pm) + SYSTEM_UI_PACKAGES
    val apps = foreground
      .filterKeys { it !in excluded }
      .filterValues { it >= MIN_COUNTED_MS }
      .entries
      .sortedByDescending { it.value }
    val totalMs = apps.sumOf { it.value }
    val top = apps.take(limit).map { (pkg, ms) ->
      mapOf("app" to appLabel(pm, pkg), "package" to pkg, "minutes" to ms / 60_000L)
    }

    val periodLabel = if (startArg == null && endArg == null) {
      "Today since midnight"
    } else {
      "${formatDateTime(start, zone)} – ${formatDateTime(end, zone)}"
    }
    val text = if (apps.isEmpty()) {
      "$periodLabel: no app usage recorded."
    } else {
      val lines = top.mapIndexed { index, app ->
        "${index + 1}. ${app["app"]} — ${formatDuration((app["minutes"] as Long) * 60_000L)}"
      }
      "$periodLabel: ${formatDuration(totalMs)} total screen time across ${apps.size} app(s).\n${lines.joinToString("\n")}"
    }
    return PhoneToolResult.Success(
      text = text,
      data = mapOf(
        "start" to ToolArgs.formatIso(start, zone),
        "end" to ToolArgs.formatIso(end, zone),
        "totalMinutes" to totalMs / 60_000L,
        "apps" to top,
      ),
    )
  }

  /**
   * Sums foreground time per package from resume/pause events, counting only the overlap with
   * [start]–[end]. Events from [LOOKBACK_MS] before [start] are read too, so an app that was
   * already open when the window began is counted from [start]; one still open is counted until [end].
   */
  private fun foregroundTimes(usageStats: UsageStatsManager, start: Long, end: Long): Map<String, Long> {
    val totals = HashMap<String, Long>()
    var current: String? = null
    var currentActivity: String? = null
    var currentStart = 0L

    fun close(at: Long) {
      val pkg = current ?: return
      val overlap = minOf(at, end) - maxOf(currentStart, start)
      if (overlap > 0) totals[pkg] = (totals[pkg] ?: 0L) + overlap
      current = null
      currentActivity = null
    }

    val events = usageStats.queryEvents((start - LOOKBACK_MS).coerceAtLeast(0L), end)
    val event = UsageEvents.Event()
    while (events.hasNextEvent()) {
      events.getNextEvent(event)
      val pkg = event.packageName ?: continue
      val time = event.timeStamp.coerceAtMost(end)
      when (event.eventType) {
        EVENT_RESUMED -> {
          if (current != pkg) {
            close(time)
            current = pkg
            currentStart = time
          }
          // Moving between screens of the same app keeps its session going.
          currentActivity = event.className
        }
        // Only the screen in front ends the session: when an app moves from screen A to B, A's
        // pause and stop arrive around B's resume. Stops always follow a pause, so they're ignored.
        EVENT_PAUSED -> if (current == pkg && (currentActivity == null || event.className == currentActivity)) close(time)
        EVENT_SCREEN_NON_INTERACTIVE, EVENT_DEVICE_SHUTDOWN -> close(time)
      }
    }
    close(end)
    return totals
  }

  private fun homePackages(pm: PackageManager): Set<String> {
    val home = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
    return runCatching {
      pm.queryIntentActivities(home, 0).mapNotNull { it.activityInfo?.packageName }.toSet()
    }.getOrDefault(emptySet())
  }

  companion object {
    // UsageEvents.Event constants; the named ACTIVITY_* ones need API 29, the values don't.
    private const val EVENT_RESUMED = 1
    private const val EVENT_PAUSED = 2
    private const val EVENT_SCREEN_NON_INTERACTIVE = 16
    private const val EVENT_DEVICE_SHUTDOWN = 26
    private const val MIN_COUNTED_MS = 1_000L
    /** How far before the window to look for the app that was already open. */
    private const val LOOKBACK_MS = 24L * 60 * 60 * 1000
    private val SYSTEM_UI_PACKAGES = setOf("com.android.systemui", "android")

    /** Whether the user granted usage access (Settings → Special app access → Usage access). */
    fun hasUsageAccess(context: Context): Boolean {
      val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager ?: return false
      val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        @Suppress("DEPRECATION")
        appOps.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
      } else {
        @Suppress("DEPRECATION")
        appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
      }
      return if (mode == AppOpsManager.MODE_DEFAULT) {
        context.checkCallingOrSelfPermission(Manifest.permission.PACKAGE_USAGE_STATS) == PackageManager.PERMISSION_GRANTED
      } else {
        mode == AppOpsManager.MODE_ALLOWED
      }
    }

    internal fun appLabel(pm: PackageManager, packageName: String): String =
      runCatching { pm.getApplicationLabel(pm.getApplicationInfo(packageName, 0)).toString() }
        .getOrNull()
        ?.takeIf { it.isNotBlank() }
        ?: packageName

    private fun formatDuration(ms: Long): String {
      val minutes = ms / 60_000L
      val h = minutes / 60
      val m = minutes % 60
      return when {
        h > 0 -> "${h}h ${m}m"
        m > 0 -> "${m}m"
        else -> "<1m"
      }
    }

    private fun formatDateTime(epochMillis: Long, zone: ZoneId): String =
      DateTimeFormatter.ofPattern("EEE MMM d, h:mm a", Locale.getDefault())
        .format(Instant.ofEpochMilli(epochMillis).atZone(zone))
  }
}
