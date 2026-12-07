package expo.modules.pulpodevicetools

import android.content.Intent
import android.net.Uri
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

class CustomShortcutPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf("custom_shortcut_run")

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val template = ToolArgs.string(args, "urlTemplate", "url")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: urlTemplate.")

    val params = ToolArgs.map(args, "params", "parameters") ?: emptyMap()
    val resolvedUrl = PLACEHOLDER_REGEX.replace(template) { match ->
      val key = match.groupValues[1].trim()
      val rawValue = params[key]?.toString().orEmpty()
      URLEncoder.encode(rawValue, StandardCharsets.UTF_8.name()).replace("+", "%20")
    }

    val uri = runCatching { Uri.parse(resolvedUrl) }.getOrNull()
    val scheme = uri?.scheme?.lowercase()
    if (uri == null || scheme.isNullOrBlank()) {
      return PhoneToolResult.Failure("invalid_arguments", "Shortcut URL must include a valid scheme.")
    }
    if (scheme in BLOCKED_SCHEMES) {
      return PhoneToolResult.Failure("invalid_arguments", "URL scheme \"$scheme:\" is not permitted for custom shortcuts.")
    }

    val intent = Intent(Intent.ACTION_VIEW, uri).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    val launched = runCatching {
      toolContext.context.startActivity(intent)
      true
    }.getOrDefault(false)

    if (!launched) {
      return PhoneToolResult.Failure("unavailable", "No app on this device can open \"$scheme:\" links.")
    }

    return PhoneToolResult.Success(
      text = "Launched shortcut URL.",
      data = mapOf("url" to resolvedUrl, "scheme" to scheme),
    )
  }

  companion object {
    private val PLACEHOLDER_REGEX = Regex("\\{\\{\\s*([a-zA-Z0-9_.-]+)\\s*\\}\\}")
    private val BLOCKED_SCHEMES = setOf(
      "javascript",
      "file",
      "content",
      "data",
      "vbscript",
      "about",
      "blob",
    )
  }
}
