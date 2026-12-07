package expo.modules.pulpodevicetools

import android.content.Intent
import android.net.Uri
import android.provider.AlarmClock
import android.provider.MediaStore
import android.provider.Settings

class ActionsPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf(
    "maps_navigate",
    "call_prepare",
    "message_draft",
    "open_url",
    "app_open",
  )

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    return when (tool) {
      "maps_navigate" -> mapsNavigate(args, toolContext)
      "call_prepare" -> callPrepare(args, toolContext)
      "message_draft" -> messageDraft(args, toolContext)
      "open_url" -> openUrl(args, toolContext)
      "app_open" -> openApp(args, toolContext)
      else -> PhoneToolResult.Failure("unsupported", "Unsupported action tool: $tool")
    }
  }

  private fun mapsNavigate(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val destination = ToolArgs.string(args, "destination", "query", "address")
    val lat = ToolArgs.double(args, "latitude", "lat")
    val lng = ToolArgs.double(args, "longitude", "lng", "lon")

    val target = destination ?: if (lat != null && lng != null) "$lat,$lng" else null
    if (target == null) {
      return PhoneToolResult.Failure("invalid_arguments", "Provide a destination address/place or latitude and longitude.")
    }

    val modeParam = when (ToolArgs.string(args, "mode", "travelMode")?.lowercase()) {
      "w", "walk", "walking" -> "w"
      "b", "bike", "bicycle", "bicycling" -> "b"
      "t", "transit", "public_transit" -> "t"
      "d", "drive", "driving" -> "d"
      else -> null
    }

    val encoded = Uri.encode(target)
    val navUri = Uri.parse(
      if (modeParam != null) "google.navigation:q=$encoded&mode=$modeParam" else "google.navigation:q=$encoded",
    )
    val navIntent = Intent(Intent.ACTION_VIEW, navUri).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    val pm = toolContext.context.packageManager
    if (navIntent.resolveActivity(pm) != null) {
      toolContext.context.startActivity(navIntent)
      return PhoneToolResult.Success(
        text = "Started navigation to \"$target\".",
        data = mapOf("destination" to target, "uri" to navUri.toString()),
      )
    }

    val geoUri = Uri.parse("geo:0,0?q=$encoded")
    val geoIntent = Intent(Intent.ACTION_VIEW, geoUri).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    if (geoIntent.resolveActivity(pm) != null) {
      toolContext.context.startActivity(geoIntent)
      return PhoneToolResult.Success(
        text = "Opened maps for \"$target\".",
        data = mapOf("destination" to target, "uri" to geoUri.toString()),
      )
    }

    return PhoneToolResult.Failure("unavailable", "No maps or navigation app is available on this device.")
  }

  private fun callPrepare(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val phone = ToolArgs.string(args, "phone", "number", "phoneNumber")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: phone.")

    val sanitized = phone.replace(Regex("[^0-9+*#,]"), "")
    if (sanitized.isBlank()) {
      return PhoneToolResult.Failure("invalid_arguments", "Phone number contains no dialable digits.")
    }

    // Play Store safe: ACTION_DIAL opens the system dialer without calling CALL_PHONE.
    val intent = Intent(Intent.ACTION_DIAL, Uri.parse("tel:${Uri.encode(sanitized)}")).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    if (intent.resolveActivity(toolContext.context.packageManager) == null) {
      return PhoneToolResult.Failure("unavailable", "No dialer app is available on this device.")
    }

    toolContext.context.startActivity(intent)
    return PhoneToolResult.Success(
      text = "Prepared dialer with $sanitized.",
      data = mapOf("phone" to sanitized),
    )
  }

  private fun messageDraft(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val recipient = ToolArgs.string(args, "to", "recipient", "phone", "email")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: to.")
    val channel = ToolArgs.string(args, "channel", "type")?.lowercase()
      ?: if (recipient.contains("@")) "email" else "sms"
    val body = ToolArgs.rawString(args, "body", "message", "text") ?: ""
    val subject = ToolArgs.string(args, "subject")

    val intent = when (channel) {
      "email", "mail" -> Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:${Uri.encode(recipient)}")).apply {
        putExtra(Intent.EXTRA_EMAIL, arrayOf(recipient))
        if (subject != null) putExtra(Intent.EXTRA_SUBJECT, subject)
        if (body.isNotEmpty()) putExtra(Intent.EXTRA_TEXT, body)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      "sms", "text", "message" -> Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:${Uri.encode(recipient)}")).apply {
        if (body.isNotEmpty()) putExtra("sms_body", body)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      else -> return PhoneToolResult.Failure("invalid_arguments", "Unsupported message channel: $channel. Use sms or email.")
    }

    if (intent.resolveActivity(toolContext.context.packageManager) == null) {
      return PhoneToolResult.Failure("unavailable", "No $channel app is available to draft a message.")
    }

    toolContext.context.startActivity(intent)
    return PhoneToolResult.Success(
      text = "Opened $channel draft to $recipient.",
      data = mapOf("channel" to channel, "to" to recipient),
    )
  }

  private fun openUrl(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val rawUrl = ToolArgs.string(args, "url", "href")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: url.")

    val uri = runCatching { Uri.parse(rawUrl) }.getOrNull()
    val scheme = uri?.scheme?.lowercase()
    if (uri == null || (scheme != "https" && scheme != "http") || uri.host.isNullOrBlank()) {
      return PhoneToolResult.Failure("invalid_arguments", "Only valid http:// and https:// URLs are allowed.")
    }

    val intent = Intent(Intent.ACTION_VIEW, uri).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    if (intent.resolveActivity(toolContext.context.packageManager) == null) {
      return PhoneToolResult.Failure("unavailable", "No browser app is available to open URLs.")
    }

    toolContext.context.startActivity(intent)
    return PhoneToolResult.Success(
      text = "Opened $rawUrl.",
      data = mapOf("url" to rawUrl),
    )
  }

  private fun openApp(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val appKey = ToolArgs.string(args, "app", "name", "category")?.lowercase()
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: app.")

    // Curated Play Store–compliant intents only; never uses QUERY_ALL_PACKAGES.
    val intent: Intent = when (appKey) {
      "maps" -> Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_MAPS)
      "calendar" -> Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_CALENDAR)
      "clock", "alarms" -> Intent(AlarmClock.ACTION_SHOW_ALARMS)
      "camera" -> Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA)
      "settings" -> Intent(Settings.ACTION_SETTINGS)
      "music" -> Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_MUSIC)
      "browser" -> Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER)
      "email", "mail" -> Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_EMAIL)
      "messages", "sms" -> Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_MESSAGING)
      "phone", "dialer" -> Intent(Intent.ACTION_DIAL)
      "contacts" -> Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_CONTACTS)
      "calculator" -> Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_CALCULATOR)
      else -> return PhoneToolResult.Failure(
        "unsupported",
        "Unsupported app target \"$appKey\". Supported targets: maps, calendar, clock, camera, settings, music, browser, email, messages, phone, contacts, calculator.",
      )
    }.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    val launched = runCatching {
      toolContext.context.startActivity(intent)
      true
    }.getOrDefault(false)

    if (!launched) {
      return PhoneToolResult.Failure("unavailable", "No installed app can handle \"$appKey\".")
    }

    return PhoneToolResult.Success(
      text = "Opened $appKey.",
      data = mapOf("app" to appKey),
    )
  }
}
