package expo.modules.pulpodevicetools

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.location.Address
import android.location.Geocoder
import android.location.Location
import android.location.LocationManager
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.KeyEvent
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.roundToInt

class DevicePlugin(private val appContext: Context) : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf(
    "device_status",
    "device_control",
    "location_get",
    "clipboard_read",
    "clipboard_write",
  )

  private val torchEnabled = AtomicBoolean(false)
  private var torchCallbackRegistered = false
  private val torchCallback = object : CameraManager.TorchCallback() {
    override fun onTorchModeChanged(cameraId: String, enabled: Boolean) {
      torchEnabled.set(enabled)
    }

    override fun onTorchModeUnavailable(cameraId: String) {
      torchEnabled.set(false)
    }
  }

  init {
    registerTorchCallback()
  }

  private fun registerTorchCallback() {
    if (torchCallbackRegistered) return
    val cameraManager = appContext.getSystemService(Context.CAMERA_SERVICE) as? CameraManager ?: return
    runCatching {
      cameraManager.registerTorchCallback(torchCallback, Handler(Looper.getMainLooper()))
      torchCallbackRegistered = true
    }
  }

  fun destroy() {
    if (!torchCallbackRegistered) return
    val cameraManager = appContext.getSystemService(Context.CAMERA_SERVICE) as? CameraManager ?: return
    runCatching { cameraManager.unregisterTorchCallback(torchCallback) }
    torchCallbackRegistered = false
  }

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    return when (tool) {
      "device_status" -> getDeviceStatus(toolContext)
      "device_control" -> controlDevice(args, toolContext)
      "location_get" -> getLocation(args, toolContext)
      "clipboard_read" -> readClipboard(toolContext)
      "clipboard_write" -> writeClipboard(args, toolContext)
      else -> PhoneToolResult.Failure("unsupported", "Unsupported device tool: $tool")
    }
  }

  private fun getDeviceStatus(toolContext: PhoneToolContext): PhoneToolResult {
    val context = toolContext.context

    // Battery
    val batteryIntent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
    val level = batteryIntent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
    val scale = batteryIntent?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
    val batteryPct = if (level >= 0 && scale > 0) ((level * 100f) / scale).roundToInt() else -1
    val status = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
    val isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL

    // Audio volumes
    val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    val mediaVol = volumePercent(audioManager, AudioManager.STREAM_MUSIC)
    val ringVol = volumePercent(audioManager, AudioManager.STREAM_RING)
    val alarmVol = volumePercent(audioManager, AudioManager.STREAM_ALARM)
    val ringerMode = when (audioManager?.ringerMode) {
      AudioManager.RINGER_MODE_SILENT -> "silent"
      AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
      else -> "normal"
    }

    // Do Not Disturb
    val notificationManager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
    val dndPolicyGranted = notificationManager?.isNotificationPolicyAccessGranted == true
    val dndMode = when (notificationManager?.currentInterruptionFilter) {
      NotificationManager.INTERRUPTION_FILTER_PRIORITY -> "priority"
      NotificationManager.INTERRUPTION_FILTER_NONE -> "total_silence"
      NotificationManager.INTERRUPTION_FILTER_ALARMS -> "alarms_only"
      NotificationManager.INTERRUPTION_FILTER_ALL -> "off"
      else -> "unknown"
    }

    // Network
    val networkType = detectNetworkType(context)

    // Flashlight
    val hasFlash = findBackFlashCameraId(context) != null
    val flashlightOn = torchEnabled.get()

    val data = mapOf(
      "batteryPercent" to batteryPct,
      "charging" to isCharging,
      "volumes" to mapOf(
        "media" to mediaVol,
        "ring" to ringVol,
        "alarm" to alarmVol,
      ),
      "ringerMode" to ringerMode,
      "dndMode" to dndMode,
      "dndPolicyAccessGranted" to dndPolicyGranted,
      "networkType" to networkType,
      "flashlightSupported" to hasFlash,
      "flashlightOn" to flashlightOn,
    )

    val summary = buildString {
      append("Battery: ")
      append(if (batteryPct >= 0) "$batteryPct%" else "unknown")
      if (isCharging) append(" (charging)")
      append(" | Volumes: media $mediaVol%, ring $ringVol%, alarm $alarmVol% ($ringerMode)")
      append(" | DND: $dndMode")
      append(" | Network: $networkType")
      if (hasFlash) append(" | Flashlight: ${if (flashlightOn) "on" else "off"}")
    }

    return PhoneToolResult.Success(text = summary, data = data)
  }

  private fun controlDevice(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val action = ToolArgs.string(args, "action", "control")?.lowercase()
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: action (set_volume, flashlight, dnd, media, ringer, brightness, auto_rotate).")

    return when (action) {
      "set_volume", "volume" -> setVolume(args, toolContext)
      "flashlight", "torch" -> setFlashlight(args, toolContext)
      "dnd", "do_not_disturb" -> setDnd(args, toolContext)
      "media" -> controlMedia(args, toolContext)
      "ringer", "ringer_mode" -> setRingerMode(args, toolContext)
      "brightness" -> setBrightness(args, toolContext)
      "auto_rotate", "rotation" -> setAutoRotate(args, toolContext)
      else -> PhoneToolResult.Failure("invalid_arguments", "Unknown device control action: $action.")
    }
  }

  private fun setVolume(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val audioManager = toolContext.context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
      ?: return PhoneToolResult.Failure("unavailable", "Audio manager is unavailable.")

    val streamName = ToolArgs.string(args, "stream")?.lowercase() ?: "media"
    val streamType = when (streamName) {
      "media", "music" -> AudioManager.STREAM_MUSIC
      "ring", "ringer" -> AudioManager.STREAM_RING
      "alarm" -> AudioManager.STREAM_ALARM
      "notification" -> AudioManager.STREAM_NOTIFICATION
      else -> return PhoneToolResult.Failure("invalid_arguments", "Unsupported audio stream: $streamName.")
    }

    val rawLevel = ToolArgs.double(args, "levelPercent", "percent", "level", "volume")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: levelPercent (0-100).")
    val percent = if (rawLevel in 0.0..1.0 && !args.containsKey("percent") && !args.containsKey("levelPercent") && rawLevel != 0.0 && rawLevel != 1.0) {
      (rawLevel * 100.0).roundToInt()
    } else {
      rawLevel.roundToInt()
    }.coerceIn(0, 100)

    val maxVolume = audioManager.getStreamMaxVolume(streamType)
    val minVolume = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      audioManager.getStreamMinVolume(streamType)
    } else {
      0
    }
    val targetIndex = (minVolume + ((maxVolume - minVolume) * (percent / 100.0)).roundToInt())
      .coerceIn(minVolume, maxVolume)

    audioManager.setStreamVolume(streamType, targetIndex, 0)
    val actualPercent = volumePercent(audioManager, streamType)
    return PhoneToolResult.Success(
      text = "Set $streamName volume to $actualPercent%.",
      data = mapOf("stream" to streamName, "percent" to actualPercent),
    )
  }

  private fun setFlashlight(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val enabled = ToolArgs.bool(args, "enabled", "on", "value")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required boolean argument: enabled.")
    val cameraManager = toolContext.context.getSystemService(Context.CAMERA_SERVICE) as? CameraManager
      ?: return PhoneToolResult.Failure("unavailable", "Camera service is unavailable.")
    val cameraId = findBackFlashCameraId(toolContext.context)
      ?: return PhoneToolResult.Failure("unsupported", "This device does not have a controllable flashlight.")

    cameraManager.setTorchMode(cameraId, enabled)
    torchEnabled.set(enabled)
    return PhoneToolResult.Success(
      text = "Turned flashlight ${if (enabled) "on" else "off"}.",
      data = mapOf("enabled" to enabled),
    )
  }

  private fun setDnd(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val notificationManager = toolContext.context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
      ?: return PhoneToolResult.Failure("unavailable", "Notification service is unavailable.")

    if (!notificationManager.isNotificationPolicyAccessGranted) {
      return PhoneToolResult.Failure(
        "permission_denied",
        "Do Not Disturb policy access has not been granted. Open Do Not Disturb settings to allow Pulpo.",
      )
    }

    val enabledArg = ToolArgs.bool(args, "enabled", "on")
    val modeArg = ToolArgs.string(args, "mode")?.lowercase()
    val filter = when {
      modeArg == "off" || modeArg == "all" || enabledArg == false -> NotificationManager.INTERRUPTION_FILTER_ALL
      modeArg == "total_silence" || modeArg == "none" -> NotificationManager.INTERRUPTION_FILTER_NONE
      modeArg == "alarms" || modeArg == "alarms_only" -> NotificationManager.INTERRUPTION_FILTER_ALARMS
      modeArg == "priority" || enabledArg == true -> NotificationManager.INTERRUPTION_FILTER_PRIORITY
      else -> return PhoneToolResult.Failure("invalid_arguments", "Provide enabled (true/false) or mode (off, priority, alarms_only, total_silence).")
    }

    notificationManager.setInterruptionFilter(filter)
    val label = when (filter) {
      NotificationManager.INTERRUPTION_FILTER_ALL -> "off"
      NotificationManager.INTERRUPTION_FILTER_NONE -> "total_silence"
      NotificationManager.INTERRUPTION_FILTER_ALARMS -> "alarms_only"
      else -> "priority"
    }
    return PhoneToolResult.Success(
      text = "Set Do Not Disturb to $label.",
      data = mapOf("mode" to label, "enabled" to (filter != NotificationManager.INTERRUPTION_FILTER_ALL)),
    )
  }

  private fun setRingerMode(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val audioManager = toolContext.context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
      ?: return PhoneToolResult.Failure("unavailable", "Audio manager is unavailable.")
    val modeName = ToolArgs.string(args, "ringerMode", "mode")?.lowercase()
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: ringerMode (normal, vibrate, silent).")
    val mode = when (modeName) {
      "normal", "ring", "sound" -> AudioManager.RINGER_MODE_NORMAL
      "vibrate" -> AudioManager.RINGER_MODE_VIBRATE
      "silent", "mute" -> AudioManager.RINGER_MODE_SILENT
      else -> return PhoneToolResult.Failure("invalid_arguments", "Unsupported ringerMode: $modeName. Use normal, vibrate, or silent.")
    }
    val label = when (mode) {
      AudioManager.RINGER_MODE_SILENT -> "silent"
      AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
      else -> "normal"
    }

    // Android treats silent as Do Not Disturb, so entering or leaving it needs DND access.
    val notificationManager = toolContext.context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
    val policyGranted = notificationManager?.isNotificationPolicyAccessGranted == true
    val touchesSilent = mode == AudioManager.RINGER_MODE_SILENT || audioManager.ringerMode == AudioManager.RINGER_MODE_SILENT
    val ringerDenied = PhoneToolResult.Failure(
      "permission_denied",
      "Changing the ringer to or from silent needs Do Not Disturb access. Allow Pulpo under Do Not Disturb access in system settings.",
    )
    if (touchesSilent && !policyGranted) return ringerDenied

    try {
      audioManager.ringerMode = mode
    } catch (_: SecurityException) {
      return ringerDenied
    }
    val actual = when (audioManager.ringerMode) {
      AudioManager.RINGER_MODE_SILENT -> "silent"
      AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
      else -> "normal"
    }
    return PhoneToolResult.Success(
      text = if (actual == label) "Set the ringer to $label." else "Asked for $label, but the ringer is now $actual.",
      data = mapOf("ringerMode" to actual),
    )
  }

  private fun writeSettingsDenied(what: String) = PhoneToolResult.Failure(
    "permission_denied",
    "Changing $what needs the \"Modify system settings\" permission. Allow it for Pulpo in system settings.",
  )

  private fun setBrightness(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val context = toolContext.context
    if (!Settings.System.canWrite(context)) return writeSettingsDenied("screen brightness")
    val percent = ToolArgs.double(args, "levelPercent", "percent", "level")?.roundToInt()?.coerceIn(0, 100)
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: levelPercent (0-100).")

    val resolver = context.contentResolver
    val value = ((percent / 100.0) * 255).roundToInt().coerceIn(0, 255)
    return try {
      Settings.System.putInt(resolver, Settings.System.SCREEN_BRIGHTNESS_MODE, Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL)
      Settings.System.putInt(resolver, Settings.System.SCREEN_BRIGHTNESS, value)
      PhoneToolResult.Success(
        text = "Set screen brightness to $percent% and turned off adaptive brightness.",
        data = mapOf("levelPercent" to percent, "value" to value, "adaptive" to false),
      )
    } catch (_: SecurityException) {
      writeSettingsDenied("screen brightness")
    }
  }

  private fun setAutoRotate(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val context = toolContext.context
    if (!Settings.System.canWrite(context)) return writeSettingsDenied("auto-rotate")
    val enabled = ToolArgs.bool(args, "enabled", "on", "value")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required boolean argument: enabled.")
    return try {
      Settings.System.putInt(context.contentResolver, Settings.System.ACCELEROMETER_ROTATION, if (enabled) 1 else 0)
      PhoneToolResult.Success(
        text = "Turned auto-rotate ${if (enabled) "on" else "off"}.",
        data = mapOf("enabled" to enabled),
      )
    } catch (_: SecurityException) {
      writeSettingsDenied("auto-rotate")
    }
  }

  private fun controlMedia(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val audioManager = toolContext.context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
      ?: return PhoneToolResult.Failure("unavailable", "Audio manager is unavailable.")

    val command = ToolArgs.string(args, "mediaCommand", "command", "mediaAction")?.lowercase()
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: command (play_pause, play, pause, next, previous, stop).")

    val keyCode = when (command) {
      "play_pause", "toggle" -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
      "play" -> KeyEvent.KEYCODE_MEDIA_PLAY
      "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE
      "next", "skip" -> KeyEvent.KEYCODE_MEDIA_NEXT
      "previous", "prev", "back" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
      "stop" -> KeyEvent.KEYCODE_MEDIA_STOP
      else -> return PhoneToolResult.Failure("invalid_arguments", "Unsupported media command: $command.")
    }

    audioManager.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, keyCode))
    audioManager.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, keyCode))
    return PhoneToolResult.Success(
      text = "Sent media command: $command.",
      data = mapOf("command" to command),
    )
  }

  @SuppressLint("MissingPermission")
  private fun getLocation(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val hasFine = toolContext.hasPermission(Manifest.permission.ACCESS_FINE_LOCATION)
    val hasCoarse = toolContext.hasPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
    if (!hasFine && !hasCoarse) {
      return PhoneToolResult.Failure("permission_denied", "Location permission is required.")
    }

    val locationManager = toolContext.context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
      ?: return PhoneToolResult.Failure("unavailable", "Location service is unavailable.")

    val providers = buildList {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) add(LocationManager.FUSED_PROVIDER)
      if (hasFine) add(LocationManager.GPS_PROVIDER)
      add(LocationManager.NETWORK_PROVIDER)
      add(LocationManager.PASSIVE_PROVIDER)
    }.filter { provider ->
      runCatching { locationManager.isProviderEnabled(provider) }.getOrDefault(false)
    }

    var location: Location? = null

    // Try a fresh location fix on API 30+ (bounded to 5 seconds)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && providers.isNotEmpty()) {
      val preferred = providers.first()
      val latch = CountDownLatch(1)
      val ref = AtomicReference<Location?>(null)
      val signal = CancellationSignal()
      val executor = Executors.newSingleThreadExecutor()
      try {
        locationManager.getCurrentLocation(preferred, signal, executor) { loc ->
          ref.set(loc)
          latch.countDown()
        }
        if (!latch.await(5, TimeUnit.SECONDS)) {
          signal.cancel()
        }
        location = ref.get()
      } catch (_: Throwable) {
        signal.cancel()
      } finally {
        executor.shutdownNow()
      }
    }

    // Fallback to freshest last-known location
    if (location == null) {
      val candidates = providers.mapNotNull { provider ->
        runCatching { locationManager.getLastKnownLocation(provider) }.getOrNull()
      }
      location = candidates.maxByOrNull { it.time }
    }

    if (location == null) {
      return PhoneToolResult.Failure("unavailable", "Unable to determine device location right now. Make sure location services are enabled.")
    }

    val includeAddress = ToolArgs.bool(args, "includeAddress") ?: true
    val address = if (includeAddress) reverseGeocode(toolContext.context, location.latitude, location.longitude) else null

    val data = buildMap<String, Any?> {
      put("latitude", location.latitude)
      put("longitude", location.longitude)
      put("accuracyMeters", location.accuracy.toDouble())
      put("timestamp", ToolArgs.formatIso(location.time))
      if (location.hasAltitude()) put("altitudeMeters", location.altitude)
      if (address != null) put("address", address)
    }

    val summary = buildString {
      append(String.format(Locale.US, "Location: %.5f, %.5f (±%.0fm)", location.latitude, location.longitude, location.accuracy))
      if (address != null) append(" — $address")
    }

    return PhoneToolResult.Success(text = summary, data = data)
  }

  private fun readClipboard(toolContext: PhoneToolContext): PhoneToolResult {
    val text = runOnMainSync {
      val manager = toolContext.context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        ?: return@runOnMainSync null
      if (!manager.hasPrimaryClip()) return@runOnMainSync ""
      val clip = manager.primaryClip ?: return@runOnMainSync ""
      if (clip.itemCount <= 0) return@runOnMainSync ""
      clip.getItemAt(0)?.coerceToText(toolContext.context)?.toString() ?: ""
    } ?: return PhoneToolResult.Failure("unavailable", "Clipboard service is unavailable.")

    return PhoneToolResult.Success(
      text = if (text.isEmpty()) "Clipboard is empty." else text,
      data = mapOf("text" to text, "isEmpty" to text.isEmpty()),
    )
  }

  private fun writeClipboard(args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val text = ToolArgs.rawString(args, "text", "content", "value")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: text.")
    val label = ToolArgs.string(args, "label") ?: "Pulpo"

    val written = runOnMainSync {
      val manager = toolContext.context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
        ?: return@runOnMainSync false
      manager.setPrimaryClip(ClipData.newPlainText(label, text))
      true
    } ?: false

    if (!written) {
      return PhoneToolResult.Failure("unavailable", "Clipboard service is unavailable.")
    }

    return PhoneToolResult.Success(
      text = "Copied ${text.length} character(s) to clipboard.",
      data = mapOf("length" to text.length),
    )
  }

  private fun reverseGeocode(context: Context, lat: Double, lng: Double): String? {
    if (!Geocoder.isPresent()) return null
    val geocoder = Geocoder(context, Locale.getDefault())
    val addresses: List<Address> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val latch = CountDownLatch(1)
      val ref = AtomicReference<List<Address>>(emptyList())
      runCatching {
        geocoder.getFromLocation(lat, lng, 1) { result ->
          ref.set(result)
          latch.countDown()
        }
        latch.await(3, TimeUnit.SECONDS)
      }
      ref.get()
    } else {
      @Suppress("DEPRECATION")
      runCatching { geocoder.getFromLocation(lat, lng, 1) }.getOrNull().orEmpty()
    }
    val addr = addresses.firstOrNull() ?: return null
    return (0..addr.maxAddressLineIndex)
      .mapNotNull { idx -> addr.getAddressLine(idx)?.takeIf { it.isNotBlank() } }
      .joinToString(", ")
      .ifBlank { listOfNotNull(addr.locality, addr.adminArea, addr.countryName).joinToString(", ").ifBlank { null } }
  }

  private fun volumePercent(audioManager: AudioManager?, streamType: Int): Int {
    if (audioManager == null) return 0
    val max = audioManager.getStreamMaxVolume(streamType)
    if (max <= 0) return 0
    val current = audioManager.getStreamVolume(streamType)
    return ((current * 100f) / max).roundToInt().coerceIn(0, 100)
  }

  private fun detectNetworkType(context: Context): String {
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return "unknown"
    val network = cm.activeNetwork ?: return "none"
    val caps = cm.getNetworkCapabilities(network) ?: return "none"
    return when {
      caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
      caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
      else -> "other"
    }
  }

  private fun findBackFlashCameraId(context: Context): String? {
    val cameraManager = context.getSystemService(Context.CAMERA_SERVICE) as? CameraManager ?: return null
    return runCatching {
      cameraManager.cameraIdList.firstOrNull { id ->
        val chars = cameraManager.getCameraCharacteristics(id)
        val hasFlash = chars.get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
        val facing = chars.get(CameraCharacteristics.LENS_FACING)
        hasFlash && facing == CameraCharacteristics.LENS_FACING_BACK
      } ?: cameraManager.cameraIdList.firstOrNull { id ->
        cameraManager.getCameraCharacteristics(id).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
      }
    }.getOrNull()
  }

  private fun <T> runOnMainSync(block: () -> T): T? {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      return block()
    }
    val latch = CountDownLatch(1)
    val result = AtomicReference<T?>(null)
    Handler(Looper.getMainLooper()).post {
      try {
        result.set(block())
      } finally {
        latch.countDown()
      }
    }
    latch.await(3, TimeUnit.SECONDS)
    return result.get()
  }
}
