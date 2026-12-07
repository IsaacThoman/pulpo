package expo.modules.pulpodevicetools

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings

/**
 * `settings_panel`: apps can't flip connectivity toggles themselves, so this opens the system
 * panel (an inline sheet on Android 10+) or the settings screen for the user to tap.
 */
class SettingsPanelPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf("settings_panel")

  private data class Panel(
    val label: String,
    /** Whether the panel holds an on/off toggle the user has to tap. */
    val toggle: Boolean,
    val intents: (Context) -> List<Intent>,
  )

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val key = ToolArgs.string(args, "panel")?.lowercase()
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: panel.")
    val panel = PANELS[key]
      ?: return PhoneToolResult.Failure(
        "invalid_arguments",
        "Unknown settings panel \"$key\". Supported panels: ${PANELS.keys.joinToString(", ")}.",
      )

    val context = toolContext.context
    // startActivity isn't limited by package visibility, so try each candidate in order rather
    // than resolving them first.
    for (intent in panel.intents(context)) {
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      val opened = runCatching {
        context.startActivity(intent)
        true
      }.getOrDefault(false)
      if (opened) {
        val text = if (panel.toggle) {
          "Opened ${panel.label}. The user turns it on or off there; Pulpo can't change it directly."
        } else {
          "Opened ${panel.label}."
        }
        return PhoneToolResult.Success(text = text, data = mapOf("panel" to key, "action" to intent.action))
      }
    }
    return PhoneToolResult.Failure("unavailable", "This phone has no ${panel.label} screen Pulpo can open.")
  }

  private companion object {
    fun panelOr(panelAction: String, fallback: String): List<Intent> = buildList {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) add(Intent(panelAction))
      add(Intent(fallback))
    }

    // Hidden Settings.ACTION_TETHER_SETTINGS; most phones still handle it.
    const val ACTION_TETHER_SETTINGS = "android.settings.TETHER_SETTINGS"

    val PANELS: Map<String, Panel> = mapOf(
      "internet" to Panel("the internet panel (Wi-Fi and mobile data)", true) {
        panelOr(Settings.Panel.ACTION_INTERNET_CONNECTIVITY, Settings.ACTION_WIRELESS_SETTINGS)
      },
      "wifi" to Panel("the Wi-Fi panel", true) {
        panelOr(Settings.Panel.ACTION_WIFI, Settings.ACTION_WIFI_SETTINGS)
      },
      "bluetooth" to Panel("Bluetooth settings", true) {
        listOf(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
      },
      "nfc" to Panel("the NFC panel", true) {
        panelOr(Settings.Panel.ACTION_NFC, Settings.ACTION_NFC_SETTINGS) + Intent(Settings.ACTION_WIRELESS_SETTINGS)
      },
      "volume" to Panel("the volume panel", false) {
        panelOr(Settings.Panel.ACTION_VOLUME, Settings.ACTION_SOUND_SETTINGS)
      },
      "airplane_mode" to Panel("airplane mode settings", true) {
        listOf(Intent(Settings.ACTION_AIRPLANE_MODE_SETTINGS), Intent(Settings.ACTION_WIRELESS_SETTINGS))
      },
      "location" to Panel("location settings", true) {
        listOf(Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS))
      },
      "battery_saver" to Panel("battery saver settings", true) {
        listOf(Intent(Settings.ACTION_BATTERY_SAVER_SETTINGS))
      },
      "hotspot" to Panel("hotspot and tethering settings", true) {
        listOf(Intent(ACTION_TETHER_SETTINGS), Intent(Settings.ACTION_WIRELESS_SETTINGS))
      },
      "display" to Panel("display settings", false) {
        listOf(Intent(Settings.ACTION_DISPLAY_SETTINGS))
      },
      "sound" to Panel("sound settings", false) {
        listOf(Intent(Settings.ACTION_SOUND_SETTINGS))
      },
      "app_notifications" to Panel("Pulpo's notification settings", false) { context ->
        listOf(
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
          appDetails(context),
        )
      },
      "app_details" to Panel("Pulpo's app info", false) { context ->
        listOf(appDetails(context))
      },
    )

    fun appDetails(context: Context): Intent =
      Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
  }
}
