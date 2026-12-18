package expo.modules.pulpodevicetools

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.provider.Settings
import androidx.core.content.ContextCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.health.connect.client.HealthConnectClient
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineName
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.android.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

class PulpoDeviceToolsModule : Module() {
  private var devicePlugin: DevicePlugin? = null
  private var toolRegistry: PhoneToolRegistry? = null
  private var healthPermissionsLauncher: AppContextActivityResultLauncher<HashSet<String>, Set<String>>? = null
  private var darkNavigationBar: Boolean? = null

  // Phone tools wait on location fixes, Health Connect, SMS delivery and screen settling for seconds
  // at a time. They run one at a time on their own thread, so Expo's shared async queue stays free
  // for every other module (dictation, pickers, secure storage).
  private val toolThread = HandlerThread("pulpo.devicetools.ToolQueue").apply { start() }
  private val toolQueue = CoroutineScope(
    Handler(toolThread.looper).asCoroutineDispatcher() +
      SupervisorJob() +
      CoroutineName("pulpo.devicetools.ToolQueue")
  )

  // Permission status reads include a Health Connect round trip; they must not wait behind a tool.
  private val permissionQueue = CoroutineScope(
    Dispatchers.IO +
      SupervisorJob() +
      CoroutineName("pulpo.devicetools.PermissionQueue")
  )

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
        SettingsPanelPlugin(),
        MediaPlugin(),
        HealthPlugin(),
        ScreenTimePlugin(),
        NotificationsPlugin(),
        SmsCallsPlugin(),
        ScreenControlPlugin(),
      )
    ).also { toolRegistry = it }
  }

  override fun definition() = ModuleDefinition {
    Name("PulpoDeviceTools")

    RegisterActivityContracts {
      healthPermissionsLauncher = registerForActivityResult(HealthPermissionsContract())
    }

    OnDestroy {
      toolQueue.cancel()
      permissionQueue.cancel()
      toolThread.quitSafely()
      devicePlugin?.destroy()
      devicePlugin = null
      toolRegistry = null
    }

    // React Native styles the navigation bar whenever the activity is created, from the system theme.
    OnActivityEntersForeground {
      applyNavigationBarTheme()
    }

    AsyncFunction("executeTool") { tool: String, args: Map<String, Any?> ->
      val toolContext = PhoneToolContext(
        context = reactContext,
        activityProvider = { appContext.currentActivity },
      )
      ensureRegistry().execute(tool, args, toolContext).toMap()
    }.runOnQueue(toolQueue)

    AsyncFunction("getCapabilityStatuses") { promise: Promise ->
      resolveCapabilityStatuses(promise)
    }.runOnQueue(permissionQueue)

    AsyncFunction("requestCapabilityPermission") { capability: String, promise: Promise ->
      requestPermissionForCapability(capability, promise)
    }.runOnQueue(permissionQueue)

    AsyncFunction("setNavigationBarTheme") { dark: Boolean ->
      darkNavigationBar = dark
      applyNavigationBarTheme()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("getInstallerPackageName") {
      installerPackageName()
    }

    AsyncFunction("isDeviceLocked") {
      val keyguard = reactContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
      keyguard?.isKeyguardLocked == true
    }

    AsyncFunction("openSystemPermissionSettings") { capability: String? ->
      openSettings(capability)
    }
  }

  /**
   * Makes the navigation bar buttons follow the app theme. The app paints its own surface under
   * the bar, so Android 10+ drops the system contrast scrim; older versions have no transparent
   * bar and take the matching translucent color instead.
   */
  @Suppress("DEPRECATION")
  private fun applyNavigationBarTheme() {
    val dark = darkNavigationBar ?: return
    val window = appContext.currentActivity?.window ?: return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isNavigationBarContrastEnforced = false
    } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      window.navigationBarColor = if (dark) DARK_NAVIGATION_BAR_COLOR else LIGHT_NAVIGATION_BAR_COLOR
    }
    WindowInsetsControllerCompat(window, window.decorView).isAppearanceLightNavigationBars = !dark
  }

  /** The store or app that installed Pulpo (`com.android.vending` for Google Play); null when unknown. */
  @Suppress("DEPRECATION")
  private fun installerPackageName(): String? {
    val ctx = reactContext
    return runCatching {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        ctx.packageManager.getInstallSourceInfo(ctx.packageName).installingPackageName
      } else {
        ctx.packageManager.getInstallerPackageName(ctx.packageName)
      }
    }.getOrNull()
  }

  private fun permissionsForCapability(capability: String): Array<String> = when (capability) {
    "calendar" -> arrayOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)
    "contacts" -> arrayOf(Manifest.permission.READ_CONTACTS)
    "location", "device" -> arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION)
    "calls" -> arrayOf(Manifest.permission.CALL_PHONE)
    "sms_calls" -> arrayOf(
      Manifest.permission.SEND_SMS,
      Manifest.permission.READ_SMS,
      Manifest.permission.READ_CALL_LOG,
    )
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

    val runtimeCapabilities = listOf("calendar", "contacts", "location", "device", "notifications", "reminders", "calls", "sms_calls")
    val specialAccess = specialAccessStatuses(ctx)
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
        "calls" to mapOf("supported" to true, "permission" to aggregatePermission("calls")),
        "sms_calls" to mapOf("supported" to true, "permission" to aggregatePermission("sms_calls")),
        "media" to mapOf("supported" to true, "permission" to "not_required"),
        "smart_home" to mapOf("supported" to true, "permission" to "not_required"),
      ) + specialAccess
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

    when (capability) {
      "write_settings" -> {
        resolveSpecialAccess(promise, Settings.System.canWrite(ctx), capability)
        return
      }
      "screen_time" -> {
        resolveSpecialAccess(promise, ScreenTimePlugin.hasUsageAccess(ctx), capability)
        return
      }
      "notification_access" -> {
        resolveSpecialAccess(promise, PulpoNotificationListener.isAccessEnabled(ctx), capability)
        return
      }
      "screen_control" -> {
        resolveSpecialAccess(promise, PulpoAccessibilityService.isEnabled(ctx), capability)
        return
      }
      "health" -> {
        requestHealthPermissions(ctx, promise)
        return
      }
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

  /**
   * Special-access keys (Settings toggles, not runtime dialogs) and Health Connect. Special access
   * is `granted` or `denied`; requesting it opens the matching settings screen.
   */
  private fun specialAccessStatuses(ctx: Context): Map<String, Map<String, Any>> {
    fun grantedOrDenied(granted: Boolean) = if (granted) "granted" else "denied"
    return mapOf(
      "write_settings" to mapOf("supported" to true, "permission" to grantedOrDenied(Settings.System.canWrite(ctx))),
      "screen_time" to mapOf("supported" to true, "permission" to grantedOrDenied(ScreenTimePlugin.hasUsageAccess(ctx))),
      "notification_access" to mapOf(
        "supported" to true,
        "permission" to grantedOrDenied(PulpoNotificationListener.isAccessEnabled(ctx)),
      ),
      "screen_control" to mapOf(
        "supported" to true,
        "permission" to grantedOrDenied(PulpoAccessibilityService.isEnabled(ctx)),
      ),
      "health" to healthStatus(ctx),
    )
  }

  private fun healthStatus(ctx: Context): Map<String, Any> {
    return when (HealthPlugin.sdkStatus(ctx)) {
      HealthConnectClient.SDK_AVAILABLE -> {
        val granted = HealthPlugin.grantedReadPermissions(ctx)
        val permission = when {
          granted.containsAll(HealthPlugin.READ_PERMISSIONS) -> "granted"
          healthPreferences(ctx).getBoolean(HEALTH_REQUESTED_KEY, false) -> "denied"
          else -> "undetermined"
        }
        mapOf("supported" to true, "permission" to permission)
      }
      // Installed but outdated, or not installed on Android 13 and lower: settings opens the Play Store.
      HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> mapOf("supported" to true, "permission" to "denied")
      else -> mapOf("supported" to false, "permission" to "not_required")
    }
  }

  private fun healthPreferences(ctx: Context) =
    ctx.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)

  private fun requestHealthPermissions(ctx: Context, promise: Promise) {
    when (HealthPlugin.sdkStatus(ctx)) {
      HealthConnectClient.SDK_AVAILABLE -> Unit
      HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> {
        openSettings("health")
        promise.resolve("denied")
        return
      }
      else -> {
        promise.resolve("denied")
        return
      }
    }
    if (HealthPlugin.grantedReadPermissions(ctx).containsAll(HealthPlugin.READ_PERMISSIONS)) {
      promise.resolve("granted")
      return
    }
    val launcher = healthPermissionsLauncher
    if (launcher == null) {
      openSettings("health")
      promise.resolve("denied")
      return
    }
    healthPreferences(ctx).edit().putBoolean(HEALTH_REQUESTED_KEY, true).apply()
    appContext.mainQueue.launch {
      try {
        launcher.launch(HashSet(HealthPlugin.READ_PERMISSIONS)) { granted ->
          promise.resolve(if (granted.containsAll(HealthPlugin.READ_PERMISSIONS)) "granted" else "denied")
        }
      } catch (t: Throwable) {
        // No activity to launch from (or Health Connect refused the request): fall back to its settings.
        openSettings("health")
        promise.resolve("denied")
      }
    }
  }

  private fun resolveSpecialAccess(promise: Promise, granted: Boolean, capability: String) {
    if (!granted) openSettings(capability)
    promise.resolve(if (granted) "granted" else "denied")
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
    val appDetails = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
      data = Uri.fromParts("package", ctx.packageName, null)
    }
    val candidates: List<Intent> = when (capability) {
      "dnd" -> listOf(Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS))
      "notifications", "reminders" -> listOf(
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
          putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
        },
      )
      "write_settings" -> listOf(
        Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, Uri.fromParts("package", ctx.packageName, null)),
      )
      "screen_time" -> listOf(
        Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS, Uri.fromParts("package", ctx.packageName, null)),
        Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS),
      )
      "notification_access" -> buildList {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          add(
            Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS).putExtra(
              Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
              PulpoNotificationListener.componentName(ctx).flattenToString(),
            ),
          )
        }
        add(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
      }
      "health" -> HealthPlugin.settingsIntents(ctx)
      "screen_control" -> listOf(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
      else -> emptyList()
    } + appDetails

    for (intent in candidates) {
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      if (runCatching { ctx.startActivity(intent) }.isSuccess) return
    }
  }

  private companion object {
    const val PREFERENCES_NAME = "pulpo_device_tools"
    const val HEALTH_REQUESTED_KEY = "health_permissions_requested"
    // React Native's edge-to-edge navigation bar colors for Android 8 and 9.
    val LIGHT_NAVIGATION_BAR_COLOR = Color.argb(0xe6, 0xFF, 0xFF, 0xFF)
    val DARK_NAVIGATION_BAR_COLOR = Color.argb(0x80, 0x1b, 0x1b, 0x1b)
  }
}
