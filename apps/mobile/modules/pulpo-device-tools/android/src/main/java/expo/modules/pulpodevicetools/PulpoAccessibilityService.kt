package expo.modules.pulpodevicetools

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ComponentName
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Path
import android.os.Build
import android.provider.Settings
import android.util.Base64
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Opt-in AccessibilityService used only when the user enables Screen Control in
 * Settings → Assistant & Phone and turns on Pulpo under Android Accessibility settings.
 * It does nothing passively in the background; tools call into [connected] on demand.
 */
class PulpoAccessibilityService : AccessibilityService() {
  private val screenshotExecutorLock = Any()
  private var screenshotExecutor: ExecutorService? = null
  private var destroyed = false

  private fun getScreenshotExecutor(): ExecutorService? = synchronized(screenshotExecutorLock) {
    if (destroyed) return null
    screenshotExecutor ?: Executors.newSingleThreadExecutor { runnable ->
      Thread(runnable, "pulpo-screenshot").apply { isDaemon = true }
    }.also { screenshotExecutor = it }
  }

  override fun onServiceConnected() {
    super.onServiceConnected()
    connected = this
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    // On-demand only: screen inspection happens when a phone_screen_* tool runs.
  }

  override fun onInterrupt() {
    // Nothing to interrupt.
  }

  override fun onUnbind(intent: android.content.Intent?): Boolean {
    if (connected === this) connected = null
    return super.onUnbind(intent)
  }

  override fun onDestroy() {
    if (connected === this) connected = null
    synchronized(screenshotExecutorLock) {
      destroyed = true
      screenshotExecutor?.shutdownNow()
      screenshotExecutor = null
    }
    super.onDestroy()
  }

  data class CapturedScreenshot(
    val base64Jpeg: String,
    val width: Int,
    val height: Int,
    val displayWidth: Int,
    val displayHeight: Int,
  )

  /**
   * Returns the root node of the active application window, preferring a non-Pulpo app window
   * when Pulpo's own assistant overlay is open on top of another app.
   */
  fun targetRootNode(): AccessibilityNodeInfo? {
    val active = rootInActiveWindow
    val activePkg = active?.packageName?.toString()
    if (active != null && activePkg != null && activePkg != packageName) {
      return active
    }
    val candidates = runCatching { windows }.getOrNull().orEmpty()
    val preferred = candidates
      .filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
      .sortedByDescending { it.layer }
      .firstNotNullOfOrNull { win ->
        val root = win.root
        if (root != null && root.packageName?.toString() != packageName) root else null
      }
    return preferred ?: active
  }

  /**
   * Captures the default display on Android 11+ (API 30+) and downscales it to fit within
   * [maxEdge] pixels. Returns null on older Android versions or if capture fails (e.g. FLAG_SECURE).
   */
  fun captureScreenshot(maxEdge: Int = 1080): CapturedScreenshot? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
    val executor = getScreenshotExecutor() ?: return null
    val latch = CountDownLatch(1)
    val resultRef = AtomicReference<CapturedScreenshot?>(null)

    try {
      takeScreenshot(
        Display.DEFAULT_DISPLAY,
        executor,
        object : TakeScreenshotCallback {
          override fun onSuccess(screenshot: ScreenshotResult) {
            try {
              val hardwareBuffer = screenshot.hardwareBuffer
              val colorSpace = screenshot.colorSpace
              try {
                val hwBitmap = Bitmap.wrapHardwareBuffer(hardwareBuffer, colorSpace)
                if (hwBitmap != null) {
                  val displayW = hwBitmap.width
                  val displayH = hwBitmap.height
                  val swBitmap = hwBitmap.copy(Bitmap.Config.ARGB_8888, false)
                  hwBitmap.recycle()
                  if (swBitmap != null) {
                    val longest = max(displayW, displayH)
                    val scale = if (longest > maxEdge) maxEdge.toFloat() / longest.toFloat() else 1f
                    val outW = max(1, (displayW * scale).roundToInt())
                    val outH = max(1, (displayH * scale).roundToInt())
                    val scaled = if (outW != displayW || outH != displayH) {
                      Bitmap.createScaledBitmap(swBitmap, outW, outH, true).also {
                        if (it !== swBitmap) swBitmap.recycle()
                      }
                    } else {
                      swBitmap
                    }
                    val stream = ByteArrayOutputStream()
                    scaled.compress(Bitmap.CompressFormat.JPEG, 70, stream)
                    scaled.recycle()
                    val encoded = Base64.encodeToString(stream.toByteArray(), Base64.NO_WRAP)
                    resultRef.set(
                      CapturedScreenshot(
                        base64Jpeg = encoded,
                        width = outW,
                        height = outH,
                        displayWidth = displayW,
                        displayHeight = displayH,
                      ),
                    )
                  }
                }
              } finally {
                hardwareBuffer.close()
              }
            } catch (_: Throwable) {
              // Fall back to UI-tree-only response if bitmap conversion fails.
            } finally {
              latch.countDown()
            }
          }

          override fun onFailure(errorCode: Int) {
            latch.countDown()
          }
        },
      )
    } catch (_: Throwable) {
      return null
    }

    latch.await(SCREENSHOT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
    return resultRef.get()
  }

  fun dispatchTap(x: Float, y: Float, longPress: Boolean): Boolean {
    val path = Path().apply { moveTo(x, y) }
    val duration = if (longPress) 700L else 60L
    val stroke = GestureDescription.StrokeDescription(path, 0L, duration)
    return dispatchSingleGesture(GestureDescription.Builder().addStroke(stroke).build())
  }

  fun dispatchSwipe(fromX: Float, fromY: Float, toX: Float, toY: Float, durationMs: Long): Boolean {
    val path = Path().apply {
      moveTo(fromX, fromY)
      lineTo(toX, toY)
    }
    val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs.coerceIn(50L, 2_000L))
    return dispatchSingleGesture(GestureDescription.Builder().addStroke(stroke).build())
  }

  private fun dispatchSingleGesture(gesture: GestureDescription): Boolean {
    val latch = CountDownLatch(1)
    val completed = AtomicBoolean(false)
    val accepted = dispatchGesture(
      gesture,
      object : GestureResultCallback() {
        override fun onCompleted(gestureDescription: GestureDescription?) {
          completed.set(true)
          latch.countDown()
        }

        override fun onCancelled(gestureDescription: GestureDescription?) {
          completed.set(false)
          latch.countDown()
        }
      },
      null,
    )
    if (!accepted) return false
    latch.await(GESTURE_TIMEOUT_MS, TimeUnit.MILLISECONDS)
    return completed.get()
  }

  companion object {
    private const val SCREENSHOT_TIMEOUT_MS = 4_000L
    private const val GESTURE_TIMEOUT_MS = 3_000L

    @Volatile
    var connected: PulpoAccessibilityService? = null
      private set

    fun componentName(context: Context): ComponentName =
      ComponentName(context, PulpoAccessibilityService::class.java)

    /** Whether the user has enabled Pulpo's AccessibilityService in system settings. */
    fun isEnabled(context: Context): Boolean {
      if (connected != null) return true
      val enabled = runCatching {
        Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
      }.getOrNull().orEmpty()
      if (enabled.isBlank()) return false
      val target = componentName(context)
      val full = target.flattenToString()
      val shortName = target.flattenToShortString()
      return enabled.split(':').any { entry ->
        val trimmed = entry.trim()
        trimmed.equals(full, ignoreCase = true) || trimmed.equals(shortName, ignoreCase = true)
      }
    }
  }
}
