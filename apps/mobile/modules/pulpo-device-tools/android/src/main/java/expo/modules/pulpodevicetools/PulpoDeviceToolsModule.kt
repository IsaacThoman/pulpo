package expo.modules.pulpodevicetools

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PulpoDeviceToolsModule : Module() {
  private var devicePlugin: DevicePlugin? = null
  private var toolRegistry: PhoneToolRegistry? = null

  private val reactContext: Context
    get() = appContext.reactContext
      ?: throw IllegalStateException("React context is not available.")

  private fun ensureRegistry(): PhoneToolRegistry {
    toolRegistry?.let { return it }
    val ctx = reactContext.applicationContext
    val device = DevicePlugin(ctx)
    devicePlugin = device
    return PhoneToolRegistry(
      listOf(
        CalendarPlugin(),
        ClockPlugin(),
        ContactsPlugin(),
        device,
        ActionsPlugin(),
        RemindersPlugin(),
        CustomShortcutPlugin(),
      )
    ).also { toolRegistry = it }
  }

  override fun definition() = ModuleDefinition {
    Name("PulpoDeviceTools")

    OnDestroy {
      devicePlugin?.destroy()
      devicePlugin = null
      toolRegistry = null
    }

    AsyncFunction("executeTool") { tool: String, args: Map<String, Any?> ->
      val toolContext = PhoneToolContext(
        context = reactContext,
        activityProvider = { appContext.currentActivity },
      )
      ensureRegistry().execute(tool, args, toolContext).toMap()
    }

    AsyncFunction("getCapabilityStatuses") { promise: Promise ->
      resolveCapabilityStatuses(promise)
    }

    AsyncFunction("requestCapabilityPermission") { capability: String, promise: Promise ->
      requestPermissionForCapability(capability, promise)
    }

    AsyncFunction("isDeviceLocked") {
      val keyguard = reactContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
      keyguard?.isKeyguardLocked == true
    }

    AsyncFunction("openSystemPermissionSettings") { capability: String? ->
      openSettings(capability)
    }
  }

  private fun permissionsForCapability(capability: String): Array<String> = when (capability) {
    "calendar" -> arrayOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)
    "contacts" -> arrayOf(Manifest.permission.READ_CONTACTS)
    "location", "device" -> arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION)
    "notifications", "reminders" -> {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        arrayOf(Manifest.permission.POST_NOTIFICATIONS)
      } else {
        emptyArray()
      }
    }
    else -> emptyArray()
  }

  private fun resolveCapabilityStatuses(promise: Promise) {
    val ctx = appContext.reactContext
    if (ctx == null) {
      promise.resolve(emptyMap<String, Any>())
      return
    }

    val notificationManager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
    val dndGranted = notificationManager?.isNotificationPolicyAccessGranted == true

    val runtimeCapabilities = listOf("calendar", "contacts", "location", "device", "notifications", "reminders")
    val allRuntimePerms = runtimeCapabilities
      .flatMap { permissionsForCapability(it).toList() }
      .distinct()
      .toTypedArray()

    fun buildStatuses(permMap: Map<String, String>): Map<String, Map<String, Any>> {
      fun aggregatePermission(capability: String): String {
        val required = permissionsForCapability(capability)
        if (required.isEmpty()) return "not_required"
        if (capability == "location" || capability == "device") {
          val states = required.map { permMap[it] ?: fallbackPermissionState(ctx, it) }
          return when {
            states.any { it == "granted" } -> "granted"
            states.all { it == "denied" } -> "denied"
            else -> "undetermined"
          }
        }
        val states = required.map { permMap[it] ?: fallbackPermissionState(ctx, it) }
        return when {
          states.all { it == "granted" } -> "granted"
          states.any { it == "denied" } -> "denied"
          else -> "undetermined"
        }
      }

      return mapOf(
        "calendar" to mapOf("supported" to true, "permission" to aggregatePermission("calendar")),
        "reminders" to mapOf("supported" to true, "permission" to aggregatePermission("reminders")),
        "clock" to mapOf("supported" to true, "permission" to "not_required"),
        "contacts" to mapOf("supported" to true, "permission" to aggregatePermission("contacts")),
        "location" to mapOf("supported" to true, "permission" to aggregatePermission("location")),
        "device" to mapOf("supported" to true, "permission" to aggregatePermission("device")),
        "clipboard" to mapOf("supported" to true, "permission" to "not_required"),
        "actions" to mapOf("supported" to true, "permission" to "not_required"),
        "shortcuts" to mapOf("supported" to true, "permission" to "not_required"),
        "dnd" to mapOf("supported" to true, "permission" to if (dndGranted) "granted" else "denied"),
        "notifications" to mapOf("supported" to true, "permission" to aggregatePermission("notifications")),
      )
    }

    val permissionsManager = appContext.permissions
    if (permissionsManager == null || allRuntimePerms.isEmpty()) {
      promise.resolve(buildStatuses(emptyMap()))
      return
    }

    permissionsManager.getPermissions(
      { response ->
        val mapped = response.mapValues { (_, permResponse) ->
          when (permResponse.status) {
            PermissionsStatus.GRANTED -> "granted"
            PermissionsStatus.DENIED -> "denied"
            PermissionsStatus.UNDETERMINED -> "undetermined"
          }
        }
        promise.resolve(buildStatuses(mapped))
      },
      *allRuntimePerms,
    )
  }

  private fun requestPermissionForCapability(capability: String, promise: Promise) {
    val ctx = appContext.reactContext
    if (ctx == null) {
      promise.resolve("denied")
      return
    }

    if (capability == "dnd") {
      val notificationManager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
      if (notificationManager?.isNotificationPolicyAccessGranted == true) {
        promise.resolve("granted")
      } else {
        openSettings("dnd")
        promise.resolve("denied")
      }
      return
    }

    val required = permissionsForCapability(capability)
    if (required.isEmpty()) {
      promise.resolve("not_required")
      return
    }

    val permissionsManager = appContext.permissions
    if (permissionsManager == null) {
      val granted = if (capability == "location") {
        required.any { ContextCompat.checkSelfPermission(ctx, it) == PackageManager.PERMISSION_GRANTED }
      } else {
        required.all { ContextCompat.checkSelfPermission(ctx, it) == PackageManager.PERMISSION_GRANTED }
      }
      promise.resolve(if (granted) "granted" else "denied")
      return
    }

    permissionsManager.askForPermissions(
      { response ->
        val granted = if (capability == "location") {
          required.any { response[it]?.status == PermissionsStatus.GRANTED }
        } else {
          required.all { response[it]?.status == PermissionsStatus.GRANTED }
        }
        promise.resolve(if (granted) "granted" else "denied")
      },
      *required,
    )
  }

  private fun fallbackPermissionState(context: Context, permission: String): String {
    return if (ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED) {
      "granted"
    } else {
      "undetermined"
    }
  }

  private fun openSettings(capability: String?) {
    val ctx = reactContext
    val intent = when (capability) {
      "dnd" -> Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS)
      "notifications", "reminders" -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
      }
      else -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.fromParts("package", ctx.packageName, null)
      }
    }.apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    runCatching { ctx.startActivity(intent) }.onFailure {
      val fallback = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.fromParts("package", ctx.packageName, null)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      ctx.startActivity(fallback)
    }
  }
}
