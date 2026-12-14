package expo.modules.pulpoassistant

import android.app.assist.AssistStructure
import android.content.Context
import android.graphics.Bitmap
import android.text.InputType
import java.io.File
import java.io.FileOutputStream
import kotlin.math.max
import kotlin.math.roundToInt

data class PendingAssistContext(
  val text: String? = null,
  val packageName: String? = null,
  val title: String? = null,
  val screenshotPath: String? = null,
  val capturedAt: Long = System.currentTimeMillis(),
) {
  fun toMap(): Map<String, Any?> = buildMap {
    if (!text.isNullOrBlank()) put("text", text)
    if (!packageName.isNullOrBlank()) put("packageName", packageName)
    if (!title.isNullOrBlank()) put("title", title)
    if (!screenshotPath.isNullOrBlank()) put("screenshotPath", screenshotPath)
    put("capturedAt", capturedAt)
  }
}

data class ExtractedAssistData(
  val text: String?,
  val packageName: String?,
  val title: String?,
)

/**
 * Thread-safe ephemeral holder for screen context captured by Android's VoiceInteractionSession.
 * Auto-expires after 2 minutes and deletes any cached screenshot file on expiry, replacement, or clear.
 * Never transmits or uploads anything on its own.
 */
object AssistContextStore {
  private const val TTL_MS = 2L * 60L * 1000L
  private const val MAX_TEXT_CHARS = 6_000
  private const val MAX_SCREENSHOT_EDGE_PX = 1280
  private const val SCREENSHOT_FILENAME = "pulpo-assist-screen.jpg"
  private val WHITESPACE = Regex("\\s+")

  private val lock = Any()
  private var current: PendingAssistContext? = null

  fun updateAssistData(data: ExtractedAssistData) {
    synchronized(lock) {
      val now = System.currentTimeMillis()
      val existing = currentIfValidLocked(now)
      current = PendingAssistContext(
        text = data.text?.take(MAX_TEXT_CHARS) ?: existing?.text,
        packageName = data.packageName ?: existing?.packageName,
        title = data.title ?: existing?.title,
        screenshotPath = existing?.screenshotPath,
        capturedAt = now,
      )
    }
  }

  fun saveScreenshot(context: Context, bitmap: Bitmap): String? {
    val file = File(context.cacheDir, SCREENSHOT_FILENAME)
    val scaled = scaleBitmapDown(bitmap, MAX_SCREENSHOT_EDGE_PX)
    val saved = runCatching {
      if (file.exists()) file.delete()
      FileOutputStream(file).use { out ->
        scaled.compress(Bitmap.CompressFormat.JPEG, 82, out)
      }
      file.absolutePath
    }.getOrNull()

    if (scaled !== bitmap) {
      scaled.recycle()
    }

    if (saved != null) {
      synchronized(lock) {
        val now = System.currentTimeMillis()
        val existing = currentIfValidLocked(now)
        val oldPath = existing?.screenshotPath
        if (oldPath != null && oldPath != saved) {
          deleteFileQuietly(oldPath)
        }
        current = PendingAssistContext(
          text = existing?.text,
          packageName = existing?.packageName,
          title = existing?.title,
          screenshotPath = saved,
          capturedAt = now,
        )
      }
    }
    return saved
  }

  fun get(): PendingAssistContext? {
    synchronized(lock) {
      return currentIfValidLocked(System.currentTimeMillis())
    }
  }

  fun clear() {
    synchronized(lock) {
      current?.screenshotPath?.let(::deleteFileQuietly)
      current = null
    }
  }

  /**
   * Drops context captured before [timestampMs] (a previous assistant invocation), keeping anything
   * the current invocation already delivered.
   */
  fun clearCapturedBefore(timestampMs: Long) {
    synchronized(lock) {
      val existing = current ?: return
      if (existing.capturedAt < timestampMs) {
        existing.screenshotPath?.let(::deleteFileQuietly)
        current = null
      }
    }
  }

  /**
   * A human label for the captured screen: the app's name when the package manager can resolve it,
   * else a real window title. Window titles that are just component names ("pkg/.Activity") are dropped.
   */
  fun screenLabel(context: Context, packageName: String?, windowTitle: String?): String? {
    if (!packageName.isNullOrBlank()) {
      runCatching {
        val pm = context.packageManager
        pm.getApplicationLabel(pm.getApplicationInfo(packageName, 0)).toString().trim()
      }.getOrNull()?.takeIf { it.isNotEmpty() && it != packageName }?.let { return it }
    }
    return windowTitle?.trim()?.takeIf { it.isNotEmpty() && !it.contains('/') && it != packageName }
  }

  fun extractFromStructure(structure: AssistStructure?, context: Context? = null): ExtractedAssistData {
    if (structure == null) {
      return ExtractedAssistData(text = null, packageName = null, title = null)
    }

    val packageName = structure.activityComponent?.packageName
    var title: String? = null
    val builder = StringBuilder()
    val seen = HashSet<String>()

    fun appendLine(raw: CharSequence?) {
      if (builder.length >= MAX_TEXT_CHARS) return
      val cleaned = raw?.toString()?.trim()?.replace(WHITESPACE, " ")
      if (cleaned.isNullOrEmpty()) return
      if (!seen.add(cleaned)) return
      if (builder.isNotEmpty()) builder.append('\n')
      val remaining = MAX_TEXT_CHARS - builder.length
      if (remaining > 0) {
        builder.append(cleaned.take(remaining))
      }
    }

    fun walk(node: AssistStructure.ViewNode?) {
      if (node == null || builder.length >= MAX_TEXT_CHARS) return
      if (node.visibility != android.view.View.VISIBLE) return
      if (!isPasswordField(node.inputType)) {
        appendLine(node.text)
        if (node.text.isNullOrBlank()) {
          appendLine(node.contentDescription)
        }
      }
      for (i in 0 until node.childCount) {
        if (builder.length >= MAX_TEXT_CHARS) break
        walk(node.getChildAt(i))
      }
    }

    for (i in 0 until structure.windowNodeCount) {
      val windowNode = structure.getWindowNodeAt(i) ?: continue
      if (title.isNullOrBlank()) {
        title = windowNode.title?.toString()?.trim()?.takeIf { it.isNotEmpty() }
      }
      walk(windowNode.rootViewNode)
      if (builder.length >= MAX_TEXT_CHARS) break
    }

    return ExtractedAssistData(
      text = builder.toString().takeIf { it.isNotBlank() },
      packageName = packageName,
      title = if (context != null) screenLabel(context, packageName, title)
        else title?.takeIf { !it.contains('/') },
    )
  }

  private fun currentIfValidLocked(now: Long): PendingAssistContext? {
    val existing = current ?: return null
    if (now - existing.capturedAt > TTL_MS) {
      existing.screenshotPath?.let(::deleteFileQuietly)
      current = null
      return null
    }
    return existing
  }

  private fun isPasswordField(inputType: Int): Boolean {
    val variation = inputType and InputType.TYPE_MASK_VARIATION
    val clazz = inputType and InputType.TYPE_MASK_CLASS
    return (clazz == InputType.TYPE_CLASS_TEXT && (
      variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
        variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD ||
        variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
      )) || (clazz == InputType.TYPE_CLASS_NUMBER && variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD)
  }

  private fun scaleBitmapDown(bitmap: Bitmap, maxEdge: Int): Bitmap {
    val width = bitmap.width
    val height = bitmap.height
    val longest = max(width, height)
    if (longest <= maxEdge || width <= 0 || height <= 0) return bitmap
    val ratio = maxEdge.toFloat() / longest.toFloat()
    val newWidth = max(1, (width * ratio).roundToInt())
    val newHeight = max(1, (height * ratio).roundToInt())
    return Bitmap.createScaledBitmap(bitmap, newWidth, newHeight, true)
  }

  private fun deleteFileQuietly(path: String) {
    runCatching { File(path).delete() }
  }
}
