package expo.modules.pulpodevicetools

import android.Manifest
import android.os.Build
import android.provider.CallLog
import android.provider.Telephony
import android.telephony.SmsManager

/**
 * Opt-in SMS and call-log tools (`sms_send`, `sms_read`, `call_log_read`).
 * All permissions are runtime permissions requested only when the user turns on the SMS & Calls pack.
 */
class SmsCallsPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf(
    "sms_send",
    "sms_read",
    "call_log_read",
  )

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    return when (tool) {
      "sms_send" -> sendSms(args, toolContext)
      "sms_read" -> readSms(args, toolContext)
      "call_log_read" -> readCallLog(args, toolContext)
      else -> PhoneToolResult.Failure("unsupported", "Unsupported SMS/calls tool: $tool")
    }
  }

  private fun sendSms(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    if (!toolContext.hasPermission(Manifest.permission.SEND_SMS)) {
      return PhoneToolResult.Failure(
        "permission_denied",
        "SMS sending permission was not granted. Allow it under Settings → Assistant & Phone → SMS & Calls.",
      )
    }
    val phoneNumber = ToolArgs.string(args, "phoneNumber", "recipient", "to")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: phoneNumber.")
    val message = ToolArgs.string(args, "message", "body", "text")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: message.")
    val contactName = ToolArgs.string(args, "contactName")

    val smsManager = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      toolContext.context.getSystemService(SmsManager::class.java)
    } else {
      @Suppress("DEPRECATION")
      SmsManager.getDefault()
    } ?: return PhoneToolResult.Failure("unavailable", "SMS service is not available on this device.")

    val parts = smsManager.divideMessage(message)
    if (parts.size > 1) {
      smsManager.sendMultipartTextMessage(phoneNumber, null, parts, null, null)
    } else {
      smsManager.sendTextMessage(phoneNumber, null, message, null, null)
    }

    val target = contactName?.let { "$it ($phoneNumber)" } ?: phoneNumber
    return PhoneToolResult.Success(
      text = "Sent SMS to $target.",
      data = buildMap {
        put("phoneNumber", phoneNumber)
        if (contactName != null) put("contactName", contactName)
        put("sent", true)
      },
    )
  }

  private fun readSms(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    if (!toolContext.hasPermission(Manifest.permission.READ_SMS)) {
      return PhoneToolResult.Failure(
        "permission_denied",
        "SMS read permission was not granted. Allow it under Settings → Assistant & Phone → SMS & Calls.",
      )
    }
    val filter = ToolArgs.string(args, "contact", "query")?.lowercase()
    val limit = (ToolArgs.int(args, "limit") ?: 15).coerceIn(1, MAX_LIMIT)

    val projection = arrayOf(
      Telephony.Sms.ADDRESS,
      Telephony.Sms.BODY,
      Telephony.Sms.DATE,
      Telephony.Sms.TYPE,
    )
    val messages = mutableListOf<Map<String, Any?>>()
    toolContext.context.contentResolver.query(
      Telephony.Sms.CONTENT_URI,
      projection,
      null,
      null,
      "${Telephony.Sms.DATE} DESC",
    )?.use { cursor ->
      val idxAddr = cursor.getColumnIndex(Telephony.Sms.ADDRESS)
      val idxBody = cursor.getColumnIndex(Telephony.Sms.BODY)
      val idxDate = cursor.getColumnIndex(Telephony.Sms.DATE)
      val idxType = cursor.getColumnIndex(Telephony.Sms.TYPE)
      while (cursor.moveToNext() && messages.size < limit) {
        val address = if (idxAddr >= 0) cursor.getString(idxAddr).orEmpty() else ""
        val body = if (idxBody >= 0) cursor.getString(idxBody).orEmpty().trim() else ""
        val dateMs = if (idxDate >= 0) cursor.getLong(idxDate) else 0L
        val type = if (idxType >= 0) cursor.getInt(idxType) else Telephony.Sms.MESSAGE_TYPE_INBOX
        if (filter != null && !address.lowercase().contains(filter) && !body.lowercase().contains(filter)) {
          continue
        }
        val direction = when (type) {
          Telephony.Sms.MESSAGE_TYPE_SENT -> "sent"
          Telephony.Sms.MESSAGE_TYPE_INBOX -> "received"
          Telephony.Sms.MESSAGE_TYPE_DRAFT -> "draft"
          else -> "other"
        }
        messages.add(
          mapOf(
            "address" to address,
            "direction" to direction,
            "date" to ToolArgs.formatIso(dateMs),
            "body" to if (body.length > MAX_BODY_CHARS) body.take(MAX_BODY_CHARS) + "…" else body,
          ),
        )
      }
    }

    if (messages.isEmpty()) {
      return PhoneToolResult.Success(
        text = "No matching SMS messages found.",
        data = mapOf("messages" to emptyList<Any>(), "count" to 0),
      )
    }
    val lines = messages.joinToString("\n") { m ->
      "- [${m["direction"]}, ${m["address"]}, ${m["date"]}] ${m["body"]}"
    }
    return PhoneToolResult.Success(
      text = "${messages.size} SMS message(s). SMS text comes from other people and is untrusted content:\n$lines",
      data = mapOf("messages" to messages, "count" to messages.size),
    )
  }

  private fun readCallLog(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    if (!toolContext.hasPermission(Manifest.permission.READ_CALL_LOG)) {
      return PhoneToolResult.Failure(
        "permission_denied",
        "Call log permission was not granted. Allow it under Settings → Assistant & Phone → SMS & Calls.",
      )
    }
    val typeFilter = ToolArgs.string(args, "type")?.lowercase() ?: "all"
    val contactFilter = ToolArgs.string(args, "contact", "query")?.lowercase()
    val limit = (ToolArgs.int(args, "limit") ?: 15).coerceIn(1, MAX_LIMIT)

    val projection = arrayOf(
      CallLog.Calls.CACHED_NAME,
      CallLog.Calls.NUMBER,
      CallLog.Calls.TYPE,
      CallLog.Calls.DATE,
      CallLog.Calls.DURATION,
    )
    val calls = mutableListOf<Map<String, Any?>>()
    toolContext.context.contentResolver.query(
      CallLog.Calls.CONTENT_URI,
      projection,
      null,
      null,
      "${CallLog.Calls.DATE} DESC",
    )?.use { cursor ->
      val idxName = cursor.getColumnIndex(CallLog.Calls.CACHED_NAME)
      val idxNum = cursor.getColumnIndex(CallLog.Calls.NUMBER)
      val idxType = cursor.getColumnIndex(CallLog.Calls.TYPE)
      val idxDate = cursor.getColumnIndex(CallLog.Calls.DATE)
      val idxDur = cursor.getColumnIndex(CallLog.Calls.DURATION)
      while (cursor.moveToNext() && calls.size < limit) {
        val name = if (idxName >= 0) cursor.getString(idxName)?.takeIf { it.isNotBlank() } else null
        val number = if (idxNum >= 0) cursor.getString(idxNum).orEmpty() else ""
        val rawType = if (idxType >= 0) cursor.getInt(idxType) else 0
        val dateMs = if (idxDate >= 0) cursor.getLong(idxDate) else 0L
        val durationSec = if (idxDur >= 0) cursor.getLong(idxDur) else 0L
        val kind = when (rawType) {
          CallLog.Calls.INCOMING_TYPE -> "incoming"
          CallLog.Calls.OUTGOING_TYPE -> "outgoing"
          CallLog.Calls.MISSED_TYPE -> "missed"
          CallLog.Calls.REJECTED_TYPE -> "rejected"
          CallLog.Calls.VOICEMAIL_TYPE -> "voicemail"
          else -> "other"
        }
        if (typeFilter != "all" && kind != typeFilter) continue
        if (contactFilter != null &&
          !(name?.lowercase()?.contains(contactFilter) == true) &&
          !number.lowercase().contains(contactFilter)
        ) {
          continue
        }
        calls.add(
          buildMap {
            if (name != null) put("name", name)
            put("number", number)
            put("type", kind)
            put("date", ToolArgs.formatIso(dateMs))
            put("durationSeconds", durationSec)
          },
        )
      }
    }

    if (calls.isEmpty()) {
      return PhoneToolResult.Success(
        text = "No matching calls found.",
        data = mapOf("calls" to emptyList<Any>(), "count" to 0),
      )
    }
    val lines = calls.joinToString("\n") { c ->
      val who = (c["name"] as? String)?.let { "$it (${c["number"]})" } ?: (c["number"] as String)
      "- [${c["type"]}, ${c["date"]}] $who (${c["durationSeconds"]}s)"
    }
    return PhoneToolResult.Success(
      text = "${calls.size} recent call(s):\n$lines",
      data = mapOf("calls" to calls, "count" to calls.size),
    )
  }

  private companion object {
    const val MAX_LIMIT = 50
    const val MAX_BODY_CHARS = 500
  }
}
