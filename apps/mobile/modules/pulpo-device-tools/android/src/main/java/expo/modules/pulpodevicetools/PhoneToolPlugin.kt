package expo.modules.pulpodevicetools

import android.app.Activity
import android.content.Context
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter

sealed class PhoneToolResult {
  data class Success(
    val text: String,
    val data: Map<String, Any?>? = null,
    val image: Map<String, Any?>? = null,
  ) : PhoneToolResult()

  data class Failure(
    val code: String,
    val message: String,
  ) : PhoneToolResult()

  fun toMap(): Map<String, Any?> = when (this) {
    is Success -> buildMap {
      put("ok", true)
      put("text", text)
      if (data != null) put("data", data)
      if (image != null) put("image", image)
    }
    is Failure -> mapOf(
      "ok" to false,
      "code" to code,
      "message" to message,
    )
  }
}

data class PhoneToolContext(
  val context: Context,
  val activityProvider: () -> Activity?,
) {
  fun hasPermission(permission: String): Boolean =
    ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
}

interface PhoneToolPlugin {
  val supportedTools: Set<String>
  fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult
}

class PhoneToolRegistry(plugins: List<PhoneToolPlugin>) {
  private val toolToPlugin: Map<String, PhoneToolPlugin> = buildMap {
    for (plugin in plugins) {
      for (tool in plugin.supportedTools) {
        put(tool, plugin)
      }
    }
  }

  fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val plugin = toolToPlugin[tool]
      ?: return PhoneToolResult.Failure("unsupported", "Unknown or unsupported phone tool: $tool")
    return try {
      plugin.execute(tool, args, toolContext)
    } catch (security: SecurityException) {
      PhoneToolResult.Failure("permission_denied", security.message ?: "Missing required system permission.")
    } catch (t: Throwable) {
      PhoneToolResult.Failure("execution_failed", t.message ?: "Failed to execute $tool.")
    }
  }
}

internal object ToolArgs {
  fun string(args: Map<String, Any?>, vararg keys: String): String? {
    for (key in keys) {
      val value = args[key]
      if (value is String && value.isNotBlank()) return value.trim()
    }
    return null
  }

  fun rawString(args: Map<String, Any?>, vararg keys: String): String? {
    for (key in keys) {
      val value = args[key]
      if (value is String) return value
    }
    return null
  }

  fun int(args: Map<String, Any?>, vararg keys: String): Int? {
    for (key in keys) {
      when (val value = args[key]) {
        is Int -> return value
        is Long -> return value.toInt()
        is Double -> return value.toInt()
        is Float -> return value.toInt()
        is Number -> return value.toInt()
        is String -> value.trim().toIntOrNull()?.let { return it }
      }
    }
    return null
  }

  fun long(args: Map<String, Any?>, vararg keys: String): Long? {
    for (key in keys) {
      when (val value = args[key]) {
        is Long -> return value
        is Int -> return value.toLong()
        is Double -> return value.toLong()
        is Float -> return value.toLong()
        is Number -> return value.toLong()
        is String -> value.trim().toLongOrNull()?.let { return it }
      }
    }
    return null
  }

  fun double(args: Map<String, Any?>, vararg keys: String): Double? {
    for (key in keys) {
      when (val value = args[key]) {
        is Double -> return value
        is Float -> return value.toDouble()
        is Int -> return value.toDouble()
        is Long -> return value.toDouble()
        is Number -> return value.toDouble()
        is String -> value.trim().toDoubleOrNull()?.let { return it }
      }
    }
    return null
  }

  fun bool(args: Map<String, Any?>, vararg keys: String): Boolean? {
    for (key in keys) {
      when (val value = args[key]) {
        is Boolean -> return value
        is String -> when (value.trim().lowercase()) {
          "true", "1", "yes", "on" -> return true
          "false", "0", "no", "off" -> return false
        }
      }
    }
    return null
  }

  fun map(args: Map<String, Any?>, vararg keys: String): Map<String, Any?>? {
    for (key in keys) {
      val value = args[key]
      if (value is Map<*, *>) {
        @Suppress("UNCHECKED_CAST")
        return value.entries
          .filter { it.key is String }
          .associate { (it.key as String) to it.value }
      }
    }
    return null
  }

  fun list(args: Map<String, Any?>, vararg keys: String): List<Any?>? {
    for (key in keys) {
      val value = args[key]
      if (value is List<*>) return value
    }
    return null
  }

  fun parseIsoTimestamp(value: Any?, zone: ZoneId = ZoneId.systemDefault()): Long? {
    if (value == null) return null
    if (value is Number) {
      val num = value.toLong()
      return if (num in 1_000_000_000L..9_999_999_999L) num * 1000L else num
    }
    val text = (value as? String)?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    text.toLongOrNull()?.let { num ->
      return if (num in 1_000_000_000L..9_999_999_999L) num * 1000L else num
    }
    return runCatching { Instant.parse(text).toEpochMilli() }
      .recoverCatching { ZonedDateTime.parse(text).toInstant().toEpochMilli() }
      .recoverCatching { OffsetDateTime.parse(text).toInstant().toEpochMilli() }
      .recoverCatching { LocalDateTime.parse(text).atZone(zone).toInstant().toEpochMilli() }
      .recoverCatching { LocalDate.parse(text).atStartOfDay(zone).toInstant().toEpochMilli() }
      .getOrNull()
  }

  fun formatIso(epochMillis: Long, zone: ZoneId = ZoneId.systemDefault()): String =
    DateTimeFormatter.ISO_OFFSET_DATE_TIME.format(Instant.ofEpochMilli(epochMillis).atZone(zone))
}
