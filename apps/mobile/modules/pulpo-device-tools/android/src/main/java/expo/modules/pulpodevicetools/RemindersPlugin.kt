package expo.modules.pulpodevicetools

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

class RemindersPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf(
    "reminders_list",
    "reminders_create",
    "reminders_complete",
    "reminders_delete",
  )

  private enum class GeofenceStatus {
    ARMED,
    MISSING_PERMISSION,
    BACKGROUND_UNAVAILABLE,
    FAILED,
  }

  private data class ReminderRecord(
    val id: String,
    val title: String,
    val notes: String?,
    val dueAtMs: Long?,
    val completed: Boolean,
    val createdAtMs: Long,
    val latitude: Double? = null,
    val longitude: Double? = null,
    val radiusMeters: Float? = null,
    val locationLabel: String? = null,
  ) {
    fun toJson(): JSONObject = JSONObject().apply {
      put("id", id)
      put("title", title)
      if (notes != null) put("notes", notes)
      if (dueAtMs != null) put("dueAtMs", dueAtMs)
      put("completed", completed)
      put("createdAtMs", createdAtMs)
      if (latitude != null) put("latitude", latitude)
      if (longitude != null) put("longitude", longitude)
      if (radiusMeters != null) put("radiusMeters", radiusMeters.toDouble())
      if (locationLabel != null) put("locationLabel", locationLabel)
    }

    fun toMap(): Map<String, Any?> = buildMap {
      put("id", id)
      put("title", title)
      if (notes != null) put("notes", notes)
      if (dueAtMs != null) put("dueAt", ToolArgs.formatIso(dueAtMs))
      put("completed", completed)
      put("createdAt", ToolArgs.formatIso(createdAtMs))
      if (latitude != null && longitude != null) {
        put("latitude", latitude)
        put("longitude", longitude)
        put("radiusMeters", radiusMeters ?: DEFAULT_GEOFENCE_RADIUS_METERS)
      }
      if (locationLabel != null) put("locationLabel", locationLabel)
    }

    companion object {
      fun fromJson(obj: JSONObject): ReminderRecord? {
        val id = obj.optString("id").takeIf { it.isNotBlank() } ?: return null
        val title = obj.optString("title").takeIf { it.isNotBlank() } ?: return null
        val notes = obj.optString("notes").takeIf { it.isNotBlank() }
        val dueAtMs = if (obj.has("dueAtMs") && !obj.isNull("dueAtMs")) obj.optLong("dueAtMs") else null
        val completed = obj.optBoolean("completed", false)
        val createdAtMs = obj.optLong("createdAtMs", System.currentTimeMillis())
        val latitude = if (obj.has("latitude") && !obj.isNull("latitude")) obj.optDouble("latitude") else null
        val longitude = if (obj.has("longitude") && !obj.isNull("longitude")) obj.optDouble("longitude") else null
        val radiusMeters = if (obj.has("radiusMeters") && !obj.isNull("radiusMeters")) obj.optDouble("radiusMeters").toFloat() else null
        val locationLabel = obj.optString("locationLabel").takeIf { it.isNotBlank() }
        return ReminderRecord(id, title, notes, dueAtMs, completed, createdAtMs, latitude, longitude, radiusMeters, locationLabel)
      }
    }
  }

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    return when (tool) {
      "reminders_list" -> listReminders(args, toolContext)
      "reminders_create" -> createReminder(args, toolContext)
      "reminders_complete" -> completeReminder(args, toolContext)
      "reminders_delete" -> deleteReminder(args, toolContext)
      else -> PhoneToolResult.Failure("unsupported", "Unsupported reminder tool: $tool")
    }
  }

  @Synchronized
  private fun listReminders(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val includeCompleted = ToolArgs.bool(args, "includeCompleted") ?: false
    val limit = (ToolArgs.int(args, "limit") ?: 50).coerceIn(1, 100)

    val all = loadReminders(toolContext.context)
    val filtered = all
      .filter { includeCompleted || !it.completed }
      .sortedWith(compareBy<ReminderRecord> { it.completed }.thenBy { it.dueAtMs ?: Long.MAX_VALUE }.thenBy { it.createdAtMs })
      .take(limit)

    val items = filtered.map { it.toMap() }
    val summary = if (items.isEmpty()) {
      "No reminders found."
    } else {
      val lines = filtered.map { r ->
        val status = if (r.completed) "[done] " else ""
        val due = r.dueAtMs?.let { " (due ${ToolArgs.formatIso(it)})" }.orEmpty()
        val loc = r.locationLabel?.let { " (at $it)" }
          ?: if (r.latitude != null && r.longitude != null) " (at ${r.latitude},${r.longitude})" else ""
        "- $status${r.title}$due$loc [id=${r.id}]"
      }
      "Found ${items.size} reminder(s):\n${lines.joinToString("\n")}"
    }

    return PhoneToolResult.Success(
      text = summary,
      data = mapOf("reminders" to items, "count" to items.size),
    )
  }

  @Synchronized
  private fun createReminder(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val title = ToolArgs.string(args, "title", "text")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: title.")
    val notes = ToolArgs.string(args, "notes", "description")
    val rawDue = args["dueIso"] ?: args["dueAt"] ?: args["dueDate"] ?: args["due"]
    val dueAtMs = if (rawDue != null) {
      ToolArgs.parseIsoTimestamp(rawDue)
        ?: return PhoneToolResult.Failure("invalid_arguments", "Invalid ISO-8601 due date.")
    } else {
      null
    }

    val latitude = ToolArgs.double(args, "latitude")
    val longitude = ToolArgs.double(args, "longitude")
    val radiusMeters = ToolArgs.double(args, "radiusMeters")?.toFloat()?.coerceIn(25f, 50_000f)
    val locationLabel = ToolArgs.string(args, "locationLabel")
    if ((latitude == null) != (longitude == null)) {
      return PhoneToolResult.Failure("invalid_arguments", "Provide both latitude and longitude for a location reminder.")
    }

    val record = ReminderRecord(
      id = UUID.randomUUID().toString(),
      title = title,
      notes = notes,
      dueAtMs = dueAtMs,
      completed = false,
      createdAtMs = System.currentTimeMillis(),
      latitude = latitude,
      longitude = longitude,
      radiusMeters = if (latitude != null) (radiusMeters ?: DEFAULT_GEOFENCE_RADIUS_METERS) else null,
      locationLabel = locationLabel,
    )

    val reminders = loadReminders(toolContext.context).toMutableList()
    reminders.add(record)
    saveReminders(toolContext.context, reminders)

    var timingNote = ""
    if (dueAtMs != null && dueAtMs > System.currentTimeMillis()) {
      PulpoReminderReceiver.ensureNotificationChannel(toolContext.context)
      if (!scheduleAlarm(toolContext.context, record)) {
        timingNote = " Android may deliver it a few minutes late while the phone is idle."
      }
    }

    var geofenceNote = ""
    var geofenceArmed: Boolean? = null
    if (latitude != null && longitude != null) {
      PulpoReminderReceiver.ensureNotificationChannel(toolContext.context)
      val status = scheduleGeofence(toolContext.context, record)
      geofenceArmed = status == GeofenceStatus.ARMED
      val place = locationLabel ?: "${String.format("%.4f", latitude)}, ${String.format("%.4f", longitude)}"
      geofenceNote = when (status) {
        GeofenceStatus.ARMED -> " when arriving at $place"
        GeofenceStatus.BACKGROUND_UNAVAILABLE ->
          " (saved with location $place; automatic arrival alerts are unavailable on Android 10+ because Pulpo does not request background location access)"
        GeofenceStatus.MISSING_PERMISSION ->
          " (saved for $place; grant location permission to trigger automatically)"
        GeofenceStatus.FAILED ->
          " (saved for $place, but Android could not arm the proximity alert)"
      }
    }

    val dueSuffix = dueAtMs?.let { " for ${ToolArgs.formatIso(it)}" }.orEmpty()
    val data = if (geofenceArmed != null) {
      record.toMap() + ("geofenceArmed" to geofenceArmed)
    } else {
      record.toMap()
    }
    return PhoneToolResult.Success(
      text = "Created reminder \"$title\"$dueSuffix$geofenceNote.$timingNote",
      data = data,
    )
  }

  @Synchronized
  private fun completeReminder(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val id = ToolArgs.string(args, "reminderId", "id")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: reminderId.")
    val completed = ToolArgs.bool(args, "completed") ?: true

    val reminders = loadReminders(toolContext.context).toMutableList()
    val index = reminders.indexOfFirst { it.id == id }
    if (index < 0) {
      return PhoneToolResult.Failure("not_found", "Reminder $id was not found.")
    }

    val updated = reminders[index].copy(completed = completed)
    reminders[index] = updated
    saveReminders(toolContext.context, reminders)

    if (completed) {
      cancelAlarmAndNotification(toolContext.context, id)
    } else {
      if (updated.dueAtMs != null && updated.dueAtMs > System.currentTimeMillis()) {
        scheduleAlarm(toolContext.context, updated)
      }
      if (updated.latitude != null && updated.longitude != null) {
        scheduleGeofence(toolContext.context, updated)
      }
    }

    return PhoneToolResult.Success(
      text = "Marked reminder \"${updated.title}\" as ${if (completed) "completed" else "incomplete"}.",
      data = updated.toMap(),
    )
  }

  @Synchronized
  private fun deleteReminder(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val id = ToolArgs.string(args, "reminderId", "id")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: reminderId.")

    val reminders = loadReminders(toolContext.context).toMutableList()
    val removed = reminders.firstOrNull { it.id == id }
      ?: return PhoneToolResult.Failure("not_found", "Reminder $id was not found.")

    reminders.removeAll { it.id == id }
    saveReminders(toolContext.context, reminders)
    cancelAlarmAndNotification(toolContext.context, id)

    return PhoneToolResult.Success(
      text = "Deleted reminder \"${removed.title}\".",
      data = mapOf("id" to id, "deleted" to true),
    )
  }

  /** Re-arms alarms and geofences for open reminders after reboot. */
  fun rescheduleAll(context: Context) {
    val now = System.currentTimeMillis()
    val open = loadReminders(context).filter { !it.completed }
    open.filter { (it.dueAtMs ?: 0L) > now }.forEach { scheduleAlarm(context, it) }
    open.filter { it.latitude != null && it.longitude != null }.forEach { scheduleGeofence(context, it) }
  }

  /**
   * Arms the reminder's alarm. Returns true when it is exact: before Android 12, where exact alarms
   * need no permission, or whenever Android reports they are allowed. Otherwise it is inexact, which
   * Doze can delay: Pulpo declares neither SCHEDULE_EXACT_ALARM nor USE_EXACT_ALARM, to stay Play safe.
   */
  private fun scheduleAlarm(context: Context, record: ReminderRecord): Boolean {
    val triggerAt = record.dueAtMs ?: return false
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
    val pendingIntent = buildAlarmPendingIntent(context, record.id, record.title, record.notes)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarmManager.canScheduleExactAlarms()) {
      val exact = runCatching {
        alarmManager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pendingIntent)
      }.isSuccess
      if (exact) return true
    }
    alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pendingIntent)
    return false
  }

  @SuppressLint("MissingPermission")
  private fun scheduleGeofence(context: Context, record: ReminderRecord): GeofenceStatus {
    val lat = record.latitude ?: return GeofenceStatus.FAILED
    val lon = record.longitude ?: return GeofenceStatus.FAILED
    val hasFine = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    val hasCoarse = ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    if (!hasFine && !hasCoarse) return GeofenceStatus.MISSING_PERMISSION
    // Android 10+ requires ACCESS_BACKGROUND_LOCATION for geofencing/proximity alerts to fire
    // after leaving the app, which Pulpo intentionally omits for Play Store compliance.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val hasBackground = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.ACCESS_BACKGROUND_LOCATION,
      ) == PackageManager.PERMISSION_GRANTED
      if (!hasBackground) return GeofenceStatus.BACKGROUND_UNAVAILABLE
    }
    val locationManager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
      ?: return GeofenceStatus.FAILED
    val pendingIntent = buildGeofencePendingIntent(context, record.id, record.title, record.notes, record.locationLabel)
    return runCatching {
      locationManager.addProximityAlert(
        lat,
        lon,
        record.radiusMeters ?: DEFAULT_GEOFENCE_RADIUS_METERS,
        -1L,
        pendingIntent,
      )
      GeofenceStatus.ARMED
    }.getOrDefault(GeofenceStatus.FAILED)
  }

  @SuppressLint("MissingPermission")
  private fun cancelAlarmAndNotification(context: Context, reminderId: String) {
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
    val pendingIntent = buildAlarmPendingIntent(context, reminderId, null, null)
    alarmManager?.cancel(pendingIntent)
    val locationManager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
    runCatching { locationManager?.removeProximityAlert(buildGeofencePendingIntent(context, reminderId, null, null, null)) }
    runCatching { NotificationManagerCompat.from(context).cancel(reminderId.hashCode()) }
  }

  private fun buildGeofencePendingIntent(
    context: Context,
    reminderId: String,
    title: String?,
    notes: String?,
    locationLabel: String?,
  ): PendingIntent {
    val intent = Intent(context, PulpoReminderReceiver::class.java).apply {
      putExtra(PulpoReminderReceiver.EXTRA_REMINDER_ID, reminderId)
      if (title != null) putExtra(PulpoReminderReceiver.EXTRA_TITLE, title)
      val body = listOfNotNull(locationLabel?.let { "Arrived at $it" }, notes).joinToString(" — ").takeIf { it.isNotEmpty() }
      if (body != null) putExtra(PulpoReminderReceiver.EXTRA_NOTES, body)
    }
    // Android 12+ requires a mutable PendingIntent for addProximityAlert so LocationManager can
    // attach KEY_PROXIMITY_ENTERING; the intent is explicitly targeted at PulpoReminderReceiver.
    val mutabilityFlag = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      PendingIntent.FLAG_MUTABLE
    } else {
      0
    }
    return PendingIntent.getBroadcast(
      context,
      ("geo:$reminderId").hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or mutabilityFlag,
    )
  }

  private fun buildAlarmPendingIntent(
    context: Context,
    reminderId: String,
    title: String?,
    notes: String?,
  ): PendingIntent {
    val intent = Intent(context, PulpoReminderReceiver::class.java).apply {
      putExtra(PulpoReminderReceiver.EXTRA_REMINDER_ID, reminderId)
      if (title != null) putExtra(PulpoReminderReceiver.EXTRA_TITLE, title)
      if (notes != null) putExtra(PulpoReminderReceiver.EXTRA_NOTES, notes)
    }
    return PendingIntent.getBroadcast(
      context,
      reminderId.hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun loadReminders(context: Context): List<ReminderRecord> {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val raw = prefs.getString(KEY_REMINDERS, null) ?: return emptyList()
    return runCatching {
      val array = JSONArray(raw)
      buildList {
        for (i in 0 until array.length()) {
          val obj = array.optJSONObject(i) ?: continue
          ReminderRecord.fromJson(obj)?.let(::add)
        }
      }
    }.getOrDefault(emptyList())
  }

  private fun saveReminders(context: Context, reminders: List<ReminderRecord>) {
    val array = JSONArray()
    reminders.forEach { array.put(it.toJson()) }
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(KEY_REMINDERS, array.toString())
      .apply()
  }

  companion object {
    private const val PREFS_NAME = "pulpo_device_reminders"
    private const val KEY_REMINDERS = "reminders_json"
    private const val DEFAULT_GEOFENCE_RADIUS_METERS = 150f
  }
}
