package expo.modules.pulpoassistant

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import expo.modules.pulpoassistant.panel.AssistantPanelController
import java.io.File
import java.util.UUID
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Invisible trampoline that runs the system Photo Picker for the assistant panel. The panel lives
 * in a `VoiceInteractionSession` (or a translucent activity), which can't receive activity results
 * itself, so this activity does: it reads the chosen image while it still holds the read grant,
 * shows the panel again, and finishes. [PhotoImport] then prepares a downscaled JPEG off the main
 * thread and hands its path to [AssistantPanelController.onPhotoImported]. No storage permission
 * is needed: the picker (or its `ACTION_OPEN_DOCUMENT` fallback) grants access to the one image.
 */
class PulpoPhotoPickerActivity : ComponentActivity() {
  private var closed = false

  private val picker = registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
    onPicked(uri)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (savedInstanceState != null) return
    val launched = runCatching {
      picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
    }.onFailure { Log.w(TAG, "Photo picker unavailable", it) }.isSuccess
    if (!launched) {
      close()
      AssistantPanelController.onPhotoImported(null)
    }
  }

  private fun onPicked(uri: Uri?) {
    if (uri == null) {
      close()
      return
    }
    val app = applicationContext
    val main = Handler(Looper.getMainLooper())
    // Anything sent before the photo is ready waits for it, so the photo goes with that message.
    AssistantPanelController.onPhotoImportStarted()
    Thread({
      // Copy while this activity still holds the grant (a document fallback grant ends with it).
      val raw = runCatching { PhotoImport.copyToCache(app, uri) }
        .onFailure { Log.w(TAG, "Couldn't read the picked photo", it) }
        .getOrNull()
      main.post { close() }
      val prepared = raw?.let { file ->
        runCatching { PhotoImport.prepare(app, file) }
          .onFailure { Log.w(TAG, "Couldn't prepare the picked photo", it) }
          .getOrNull()
          .also { file.delete() }
      }
      main.post { AssistantPanelController.onPhotoImported(prepared?.absolutePath) }
    }, "PulpoPhotoImport").start()
  }

  private fun close() {
    if (closed) return
    closed = true
    AssistantPanelController.onPhotoPickerClosed()
    if (!isFinishing) finish()
  }

  override fun onDestroy() {
    // Closed some other way (e.g. the system reclaimed it): don't leave the panel hidden.
    if (!isChangingConfigurations && isFinishing && !closed) {
      closed = true
      AssistantPanelController.onPhotoPickerClosed()
    }
    super.onDestroy()
  }

  override fun finish() {
    super.finish()
    @Suppress("DEPRECATION")
    overridePendingTransition(0, 0)
  }

  private companion object {
    const val TAG = "PulpoAssistant"
  }
}

/** Turns a picked image into a JPEG the assistant can upload: oriented upright, at most [MAX_SIDE]. */
internal object PhotoImport {
  private const val DIR = "pulpo-assistant-photos"
  private const val MAX_SIDE = 2048
  private const val QUALITY = 85
  private const val KEEP_MS = 24 * 60 * 60 * 1000L

  private fun dir(context: android.content.Context): File =
    File(context.cacheDir, DIR).apply { mkdirs() }

  fun copyToCache(context: android.content.Context, uri: Uri): File {
    val target = File(dir(context), "picked-${UUID.randomUUID()}.tmp")
    val input = context.contentResolver.openInputStream(uri) ?: error("No content for $uri")
    input.use { source -> target.outputStream().use { source.copyTo(it) } }
    return target
  }

  fun prepare(context: android.content.Context, source: File): File {
    val folder = dir(context)
    // Photos from earlier sessions are no longer needed.
    val cutoff = System.currentTimeMillis() - KEEP_MS
    folder.listFiles()?.forEach { if (it.lastModified() < cutoff) it.delete() }

    val decoded = decode(source)
    val opaque = if (decoded.hasAlpha()) {
      // JPEG has no transparency; flatten onto white instead of black.
      Bitmap.createBitmap(decoded.width, decoded.height, Bitmap.Config.ARGB_8888).also { flat ->
        Canvas(flat).apply {
          drawColor(Color.WHITE)
          drawBitmap(decoded, 0f, 0f, null)
        }
        decoded.recycle()
      }
    } else {
      decoded
    }
    val target = File(folder, "photo-${UUID.randomUUID()}.jpg")
    target.outputStream().use { out ->
      check(opaque.compress(Bitmap.CompressFormat.JPEG, QUALITY, out)) { "JPEG encoding failed" }
    }
    opaque.recycle()
    return target
  }

  private fun decode(file: File): Bitmap {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      // ImageDecoder applies EXIF orientation and reads HEIF.
      return ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val width = info.size.width
        val height = info.size.height
        val scale = MAX_SIDE.toFloat() / max(width, height)
        if (scale < 1f) {
          decoder.setTargetSize((width * scale).roundToInt().coerceAtLeast(1), (height * scale).roundToInt().coerceAtLeast(1))
        }
      }
    }
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.absolutePath, bounds)
    require(bounds.outWidth > 0 && bounds.outHeight > 0) { "Not an image" }
    var sample = 1
    while (max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MAX_SIDE) sample *= 2
    val sampled = BitmapFactory.decodeFile(file.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample })
      ?: error("Couldn't decode the image")
    val rotation = when (runCatching { ExifInterface(file.absolutePath).getAttributeInt(ExifInterface.TAG_ORIENTATION, 0) }.getOrDefault(0)) {
      ExifInterface.ORIENTATION_ROTATE_90 -> 90f
      ExifInterface.ORIENTATION_ROTATE_180 -> 180f
      ExifInterface.ORIENTATION_ROTATE_270 -> 270f
      else -> 0f
    }
    val scale = minOf(1f, MAX_SIDE.toFloat() / max(sampled.width, sampled.height))
    if (rotation == 0f && scale >= 1f) return sampled
    val matrix = Matrix().apply {
      postScale(scale, scale)
      postRotate(rotation)
    }
    return Bitmap.createBitmap(sampled, 0, 0, sampled.width, sampled.height, matrix, true).also {
      if (it !== sampled) sampled.recycle()
    }
  }
}
