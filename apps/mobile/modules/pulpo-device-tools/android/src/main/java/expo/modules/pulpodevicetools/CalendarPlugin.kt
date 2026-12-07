package expo.modules.pulpodevicetools

import android.Manifest
import android.content.ContentUris
import android.content.ContentValues
import android.provider.CalendarContract
import java.time.ZoneId
import java.util.TimeZone

class CalendarPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf(
    "calendar_list_events",
    "calendar_create_event",
    "calendar_update_event",
    "calendar_delete_event",
  )

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    return when (tool) {
      "calendar_list_events" -> listEvents(args, toolContext)
      "calendar_create_event" -> createEvent(args, toolContext)
      "calendar_update_event" -> updateEvent(args, toolContext)
      "calendar_delete_event" -> deleteEvent(args, toolContext)
      else -> PhoneToolResult.Failure("unsupported", "Unsupported calendar tool: $tool")
    }
  }

  private fun listEvents(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    if (!toolContext.hasPermission(Manifest.permission.READ_CALENDAR)) {
      return PhoneToolResult.Failure("permission_denied", "Calendar read permission is required.")
    }

    val now = System.currentTimeMillis()
    val startMs = ToolArgs.parseIsoTimestamp(args["startIso"] ?: args["start"] ?: args["startDate"] ?: args["from"]) ?: now
    val endMs = ToolArgs.parseIsoTimestamp(args["endIso"] ?: args["end"] ?: args["endDate"] ?: args["to"])
      ?: (startMs + 7L * 24L * 60L * 60L * 1000L)
    if (endMs < startMs) {
      return PhoneToolResult.Failure("invalid_arguments", "End time must be after start time.")
    }

    val calendarIdFilter = ToolArgs.long(args, "calendarId")
    val queryFilter = ToolArgs.string(args, "query", "search")?.lowercase()
    val limit = (ToolArgs.int(args, "limit") ?: 25).coerceIn(1, 50)

    val uriBuilder = CalendarContract.Instances.CONTENT_URI.buildUpon()
    ContentUris.appendId(uriBuilder, startMs)
    ContentUris.appendId(uriBuilder, endMs)

    val projection = arrayOf(
      CalendarContract.Instances.EVENT_ID,
      CalendarContract.Instances.CALENDAR_ID,
      CalendarContract.Instances.TITLE,
      CalendarContract.Instances.BEGIN,
      CalendarContract.Instances.END,
      CalendarContract.Instances.ALL_DAY,
      CalendarContract.Instances.EVENT_LOCATION,
      CalendarContract.Instances.DESCRIPTION,
      CalendarContract.Instances.CALENDAR_DISPLAY_NAME,
    )

    val selectionParts = mutableListOf<String>()
    val selectionArgs = mutableListOf<String>()
    if (calendarIdFilter != null) {
      selectionParts.add("${CalendarContract.Instances.CALENDAR_ID} = ?")
      selectionArgs.add(calendarIdFilter.toString())
    }

    val selection = selectionParts.takeIf { it.isNotEmpty() }?.joinToString(" AND ")
    val selArgsArray = selectionArgs.takeIf { it.isNotEmpty() }?.toTypedArray()

    val events = mutableListOf<Map<String, Any?>>()
    val zone = ZoneId.systemDefault()

    toolContext.context.contentResolver.query(
      uriBuilder.build(),
      projection,
      selection,
      selArgsArray,
      "${CalendarContract.Instances.BEGIN} ASC",
    )?.use { cursor ->
      while (cursor.moveToNext() && events.size < limit) {
        val eventId = cursor.getLong(0)
        val calId = cursor.getLong(1)
        val title = cursor.getString(2).orEmpty().ifBlank { "(Untitled event)" }
        val begin = cursor.getLong(3)
        val end = cursor.getLong(4)
        val allDay = cursor.getInt(5) != 0
        val location = cursor.getString(6)?.takeIf { it.isNotBlank() }
        val description = cursor.getString(7)?.takeIf { it.isNotBlank() }
        val calendarName = cursor.getString(8)?.takeIf { it.isNotBlank() }

        if (queryFilter != null) {
          val matches = title.lowercase().contains(queryFilter) ||
            (location?.lowercase()?.contains(queryFilter) == true) ||
            (description?.lowercase()?.contains(queryFilter) == true)
          if (!matches) continue
        }

        events.add(
          buildMap {
            put("id", eventId.toString())
            put("calendarId", calId.toString())
            put("title", title)
            put("start", ToolArgs.formatIso(begin, zone))
            put("end", ToolArgs.formatIso(end, zone))
            put("allDay", allDay)
            if (location != null) put("location", location)
            if (description != null) put("description", description.take(500))
            if (calendarName != null) put("calendarName", calendarName)
          }
        )
      }
    }

    val summary = if (events.isEmpty()) {
      "No calendar events found between ${ToolArgs.formatIso(startMs, zone)} and ${ToolArgs.formatIso(endMs, zone)}."
    } else {
      val lines = events.map { event ->
        val loc = (event["location"] as? String)?.let { " @ $it" }.orEmpty()
        "- ${event["title"]} (${event["start"]} to ${event["end"]})$loc [id=${event["id"]}]"
      }
      "Found ${events.size} calendar event(s):\n${lines.joinToString("\n")}"
    }

    return PhoneToolResult.Success(
      text = summary,
      data = mapOf("events" to events, "count" to events.size),
    )
  }

  private fun createEvent(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    if (!toolContext.hasPermission(Manifest.permission.WRITE_CALENDAR)) {
      return PhoneToolResult.Failure("permission_denied", "Calendar write permission is required.")
    }

    val title = ToolArgs.string(args, "title", "summary")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: title.")
    val startMs = ToolArgs.parseIsoTimestamp(args["startIso"] ?: args["start"] ?: args["startDate"])
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing or invalid ISO-8601 start date.")
    val allDay = ToolArgs.bool(args, "allDay") ?: false
    val defaultDurationMs = if (allDay) 24L * 60L * 60L * 1000L else 60L * 60L * 1000L
    val endMs = ToolArgs.parseIsoTimestamp(args["endIso"] ?: args["end"] ?: args["endDate"]) ?: (startMs + defaultDurationMs)
    if (endMs < startMs) {
      return PhoneToolResult.Failure("invalid_arguments", "End time must be after start time.")
    }

    val calendarId = ToolArgs.long(args, "calendarId") ?: findPrimaryWritableCalendarId(toolContext)
      ?: return PhoneToolResult.Failure("unavailable", "No writable calendar found on this device.")

    val location = ToolArgs.string(args, "location")
    val description = ToolArgs.string(args, "description", "notes")
    val timezone = ToolArgs.string(args, "timeZone", "timezone") ?: TimeZone.getDefault().id

    val values = ContentValues().apply {
      put(CalendarContract.Events.CALENDAR_ID, calendarId)
      put(CalendarContract.Events.TITLE, title)
      put(CalendarContract.Events.DTSTART, startMs)
      put(CalendarContract.Events.DTEND, endMs)
      put(CalendarContract.Events.ALL_DAY, if (allDay) 1 else 0)
      put(CalendarContract.Events.EVENT_TIMEZONE, timezone)
      if (location != null) put(CalendarContract.Events.EVENT_LOCATION, location)
      if (description != null) put(CalendarContract.Events.DESCRIPTION, description)
    }

    val insertedUri = toolContext.context.contentResolver.insert(CalendarContract.Events.CONTENT_URI, values)
      ?: return PhoneToolResult.Failure("execution_failed", "Could not create calendar event.")
    val eventId = ContentUris.parseId(insertedUri).toString()

    return PhoneToolResult.Success(
      text = "Created calendar event \"$title\" (${ToolArgs.formatIso(startMs)} to ${ToolArgs.formatIso(endMs)}).",
      data = buildMap {
        put("id", eventId)
        put("calendarId", calendarId.toString())
        put("title", title)
        put("start", ToolArgs.formatIso(startMs))
        put("end", ToolArgs.formatIso(endMs))
        put("allDay", allDay)
        if (location != null) put("location", location)
      },
    )
  }

  private fun updateEvent(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    if (!toolContext.hasPermission(Manifest.permission.WRITE_CALENDAR)) {
      return PhoneToolResult.Failure("permission_denied", "Calendar write permission is required.")
    }

    val eventId = ToolArgs.long(args, "eventId", "id")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing or invalid eventId.")

    val values = ContentValues()
    ToolArgs.string(args, "title", "summary")?.let { values.put(CalendarContract.Events.TITLE, it) }
    ToolArgs.parseIsoTimestamp(args["startIso"] ?: args["start"] ?: args["startDate"])?.let { values.put(CalendarContract.Events.DTSTART, it) }
    ToolArgs.parseIsoTimestamp(args["endIso"] ?: args["end"] ?: args["endDate"])?.let { values.put(CalendarContract.Events.DTEND, it) }
    ToolArgs.bool(args, "allDay")?.let { values.put(CalendarContract.Events.ALL_DAY, if (it) 1 else 0) }
    if (args.containsKey("location")) {
      values.put(CalendarContract.Events.EVENT_LOCATION, ToolArgs.rawString(args, "location") ?: "")
    }
    if (args.containsKey("description") || args.containsKey("notes")) {
      values.put(CalendarContract.Events.DESCRIPTION, ToolArgs.rawString(args, "description", "notes") ?: "")
    }

    if (values.size() == 0) {
      return PhoneToolResult.Failure("invalid_arguments", "No fields provided to update.")
    }

    val eventUri = ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId)
    val rowsUpdated = toolContext.context.contentResolver.update(eventUri, values, null, null)
    if (rowsUpdated <= 0) {
      return PhoneToolResult.Failure("not_found", "Calendar event $eventId was not found.")
    }

    return PhoneToolResult.Success(
      text = "Updated calendar event $eventId.",
      data = mapOf("id" to eventId.toString(), "updated" to true),
    )
  }

  private fun deleteEvent(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    if (!toolContext.hasPermission(Manifest.permission.WRITE_CALENDAR)) {
      return PhoneToolResult.Failure("permission_denied", "Calendar write permission is required.")
    }

    val eventId = ToolArgs.long(args, "eventId", "id")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing or invalid eventId.")

    val eventUri = ContentUris.withAppendedId(CalendarContract.Events.CONTENT_URI, eventId)
    val rowsDeleted = toolContext.context.contentResolver.delete(eventUri, null, null)
    if (rowsDeleted <= 0) {
      return PhoneToolResult.Failure("not_found", "Calendar event $eventId was not found.")
    }

    return PhoneToolResult.Success(
      text = "Deleted calendar event $eventId.",
      data = mapOf("id" to eventId.toString(), "deleted" to true),
    )
  }

  private fun findPrimaryWritableCalendarId(toolContext: PhoneToolContext): Long? {
    val projection = arrayOf(
      CalendarContract.Calendars._ID,
      CalendarContract.Calendars.IS_PRIMARY,
      CalendarContract.Calendars.VISIBLE,
      CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL,
    )
    val selection = "${CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL} >= ?"
    val selectionArgs = arrayOf(CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR.toString())

    var bestId: Long? = null
    var bestScore = -1
    toolContext.context.contentResolver.query(
      CalendarContract.Calendars.CONTENT_URI,
      projection,
      selection,
      selectionArgs,
      null,
    )?.use { cursor ->
      while (cursor.moveToNext()) {
        val id = cursor.getLong(0)
        val isPrimary = cursor.getInt(1) == 1
        val isVisible = cursor.getInt(2) == 1
        val accessLevel = cursor.getInt(3)
        val score = (if (isPrimary) 10 else 0) +
          (if (isVisible) 4 else 0) +
          (if (accessLevel >= CalendarContract.Calendars.CAL_ACCESS_OWNER) 2 else 0)
        if (score > bestScore) {
          bestScore = score
          bestId = id
        }
      }
    }
    return bestId
  }
}
