package expo.modules.pulpodevicetools

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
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
    "apps_list",
    "call_start",
    "share_text",
    "camera_open",
  )

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    return when (tool) {
      "maps_navigate" -> mapsNavigate(args, toolContext)
      "call_prepare" -> callPrepare(args, toolContext)
      "message_draft" -> messageDraft(args, toolContext)
      "open_url" -> openUrl(args, toolContext)
      "app_open" -> openApp(args, toolContext)
      "apps_list" -> listApps(args, toolContext)
      "call_start" -> callStart(args, toolContext)
      "share_text" -> shareText(args, toolContext)
      "camera_open" -> cameraOpen(args, toolContext)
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

  private fun callStart(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val phone = ToolArgs.string(args, "phoneNumber", "phone", "number")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: phoneNumber.")
    val contactName = ToolArgs.string(args, "contactName", "name")
    val sanitized = phone.replace(Regex("[^0-9+*#,]"), "")
    if (sanitized.isBlank()) {
      return PhoneToolResult.Failure("invalid_arguments", "Phone number contains no dialable digits.")
    }
    val callee = if (contactName != null) "$contactName ($sanitized)" else sanitized
    val telUri = Uri.parse("tel:${Uri.encode(sanitized)}")

    // ACTION_CALL places the call directly once the user granted CALL_PHONE. Android itself sends
    // emergency numbers to the dialer instead of calling them.
    if (toolContext.hasPermission(Manifest.permission.CALL_PHONE)) {
      val call = Intent(Intent.ACTION_CALL, telUri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      val placed = runCatching {
        toolContext.context.startActivity(call)
        true
      }.getOrDefault(false)
      if (placed) {
        return PhoneToolResult.Success(
          text = "Calling $callee.",
          data = buildMap {
            put("phone", sanitized)
            put("placed", true)
            if (contactName != null) put("contactName", contactName)
          },
        )
      }
    }

    val dial = Intent(Intent.ACTION_DIAL, telUri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    if (dial.resolveActivity(toolContext.context.packageManager) == null) {
      return PhoneToolResult.Failure("unavailable", "No dialer app is available on this device.")
    }
    toolContext.context.startActivity(dial)
    return PhoneToolResult.Success(
      text = "Opened the dialer with $callee. Direct calling isn't enabled for Pulpo on this phone, so the user needs to tap Call.",
      data = buildMap {
        put("phone", sanitized)
        put("placed", false)
        if (contactName != null) put("contactName", contactName)
      },
    )
  }

  private fun shareText(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val text = ToolArgs.rawString(args, "text", "message", "body")?.takeIf { it.isNotBlank() }
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: text.")
    val appKey = ToolArgs.string(args, "app")?.lowercase() ?: "any"
    val target = SHARE_TARGETS[appKey]
    if (appKey != "any" && target == null) {
      return PhoneToolResult.Failure(
        "invalid_arguments",
        "Unsupported app \"$appKey\". Use whatsapp, telegram, signal, messenger, or any.",
      )
    }
    val context = toolContext.context

    // WhatsApp click-to-chat opens that person's chat with the text ready to send.
    val phoneNumber = ToolArgs.string(args, "phoneNumber", "phone")
    if (appKey == "whatsapp" && phoneNumber != null) {
      val digits = phoneNumber.filter { it.isDigit() }
      if (digits.isEmpty()) {
        return PhoneToolResult.Failure("invalid_arguments", "phoneNumber contains no digits.")
      }
      val uri = Uri.parse("https://wa.me/$digits?text=${Uri.encode(text)}")
      val installed = WHATSAPP_PACKAGES.firstOrNull { isPackageInstalled(context, it) }
      val intent = Intent(Intent.ACTION_VIEW, uri).apply {
        if (installed != null) setPackage(installed)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      val opened = runCatching {
        context.startActivity(intent)
        true
      }.getOrDefault(false)
      if (!opened) {
        return PhoneToolResult.Failure("unavailable", "No app can open WhatsApp chats on this device.")
      }
      return PhoneToolResult.Success(
        text = if (installed != null) {
          "Opened a WhatsApp chat with +$digits with the message ready. The user taps send."
        } else {
          "WhatsApp isn't installed, so I opened the WhatsApp chat link with +$digits in the browser."
        },
        data = mapOf("app" to "whatsapp", "phone" to digits, "opened" to (installed ?: "browser")),
      )
    }

    val send = Intent(Intent.ACTION_SEND).apply {
      type = "text/plain"
      putExtra(Intent.EXTRA_TEXT, text)
    }
    val installed = target?.packages?.firstOrNull { isPackageInstalled(context, it) }
    if (target != null && installed != null) {
      send.setPackage(installed)
      send.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      val opened = runCatching {
        context.startActivity(send)
        true
      }.getOrDefault(false)
      if (opened) {
        return PhoneToolResult.Success(
          text = "Opened ${target.label} with the message ready. The user picks who to send it to and sends it.",
          data = mapOf("app" to appKey, "package" to installed),
        )
      }
    }

    val chooser = Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    val opened = runCatching {
      context.startActivity(chooser)
      true
    }.getOrDefault(false)
    if (!opened) {
      return PhoneToolResult.Failure("unavailable", "No app can share text on this device.")
    }
    val prefix = if (target != null) "${target.label} isn't installed, so I opened the share sheet instead. " else "Opened the share sheet. "
    return PhoneToolResult.Success(
      text = "${prefix}The user picks an app and recipient and sends it.",
      data = mapOf("app" to "any", "requestedApp" to appKey),
    )
  }

  private fun cameraOpen(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val video = ToolArgs.string(args, "mode")?.lowercase() == "video"
    val intent = Intent(
      if (video) MediaStore.INTENT_ACTION_VIDEO_CAMERA else MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA,
    ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    val opened = runCatching {
      toolContext.context.startActivity(intent)
      true
    }.getOrDefault(false)
    if (!opened) {
      return PhoneToolResult.Failure("unavailable", "No camera app is available on this device.")
    }
    val mode = if (video) "video" else "photo"
    return PhoneToolResult.Success(
      text = if (video) "Opened the camera in video mode. The user records the video." else "Opened the camera. The user takes the photo.",
      data = mapOf("mode" to mode),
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

  private data class InstalledApp(val label: String, val packageName: String)

  private fun queryLaunchableApps(pm: PackageManager): List<InstalledApp> {
    val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
    val resolved = pm.queryIntentActivities(launcher, 0)
    val seen = HashSet<String>()
    return resolved.mapNotNull { info ->
      val pkg = info.activityInfo?.packageName ?: return@mapNotNull null
      if (!seen.add(pkg)) return@mapNotNull null
      val label = runCatching { info.loadLabel(pm).toString().trim() }.getOrNull()
        ?.takeIf { it.isNotEmpty() } ?: pkg
      InstalledApp(label = label, packageName = pkg)
    }.sortedBy { it.label.lowercase() }
  }

  private fun listApps(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val query = ToolArgs.string(args, "query")?.lowercase()
    val limit = (ToolArgs.int(args, "limit") ?: 50).coerceIn(1, 200)
    val all = queryLaunchableApps(toolContext.context.packageManager)
    val matching = if (query != null) {
      all.filter { it.label.lowercase().contains(query) || it.packageName.lowercase().contains(query) }
    } else {
      all
    }
    val shown = matching.take(limit)
    if (shown.isEmpty()) {
      return PhoneToolResult.Success(
        text = if (query != null) "No installed apps matched \"$query\"." else "No launchable apps found.",
        data = mapOf("apps" to emptyList<Any>(), "total" to 0),
      )
    }
    val lines = shown.joinToString("\n") { "- ${it.label} (${it.packageName})" }
    val more = if (matching.size > shown.size) " (showing first ${shown.size})" else ""
    return PhoneToolResult.Success(
      text = "${matching.size} installed app(s)$more:\n$lines",
      data = mapOf(
        "apps" to shown.map { mapOf("name" to it.label, "package" to it.packageName) },
        "total" to matching.size,
      ),
    )
  }

  private fun openApp(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val rawApp = ToolArgs.string(args, "app", "name", "category")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: app.")
    val appKey = rawApp.lowercase()
    val pm = toolContext.context.packageManager

    val categoryIntent: Intent? = when (appKey) {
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
      else -> null
    }

    if (categoryIntent != null) {
      categoryIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      val launched = runCatching {
        toolContext.context.startActivity(categoryIntent)
        true
      }.getOrDefault(false)
      if (launched) {
        return PhoneToolResult.Success(
          text = "Opened $rawApp.",
          data = mapOf("app" to rawApp),
        )
      }
    }

    val installed = queryLaunchableApps(pm)
    val match = installed.firstOrNull { it.packageName.equals(rawApp, ignoreCase = true) }
      ?: installed.firstOrNull { it.label.equals(rawApp, ignoreCase = true) }
      ?: installed.firstOrNull { it.label.lowercase().startsWith(appKey) }
      ?: installed.firstOrNull { it.label.lowercase().contains(appKey) || it.packageName.lowercase().contains(appKey) }
      ?: return PhoneToolResult.Failure(
        "not_found",
        "No installed app matched \"$rawApp\". Use apps_list to check installed app names.",
      )

    val launchIntent = pm.getLaunchIntentForPackage(match.packageName)
      ?: return PhoneToolResult.Failure("unavailable", "Could not launch \"${match.label}\" (${match.packageName}).")
    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    val launched = runCatching {
      toolContext.context.startActivity(launchIntent)
      true
    }.getOrDefault(false)
    if (!launched) {
      return PhoneToolResult.Failure("unavailable", "Could not open \"${match.label}\".")
    }

    return PhoneToolResult.Success(
      text = "Opened ${match.label}.",
      data = mapOf("app" to match.label, "package" to match.packageName),
    )
  }

  private data class ShareTarget(val label: String, val packages: List<String>)

  private fun isPackageInstalled(context: Context, packageName: String): Boolean =
    try {
      context.packageManager.getPackageInfo(packageName, 0)
      true
    } catch (_: PackageManager.NameNotFoundException) {
      false
    }

  private companion object {
    val WHATSAPP_PACKAGES = listOf("com.whatsapp", "com.whatsapp.w4b")

    // Every package here needs a matching <package> entry in the module's AndroidManifest <queries>.
    val SHARE_TARGETS = mapOf(
      "whatsapp" to ShareTarget("WhatsApp", WHATSAPP_PACKAGES),
      "telegram" to ShareTarget("Telegram", listOf("org.telegram.messenger")),
      "signal" to ShareTarget("Signal", listOf("org.thoughtcrime.securesms")),
      "messenger" to ShareTarget("Messenger", listOf("com.facebook.orca")),
    )
  }
}
