package expo.modules.pulpofileclipboard

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File
import java.io.IOException
import java.util.UUID

/** Saves pasted items as files the composer can upload. */
internal object PastedFiles {
  private const val MAX_NAME_BYTES = 200

  /** [suffix] tells apart the unnamed items of one paste. */
  fun save(context: Context, source: Uri, suffix: String): Map<String, Any> {
    val resolver = context.contentResolver
    val mimeType = resolver.getType(source) ?: "application/octet-stream"
    val kind = if (mimeType.startsWith("image/")) "image" else "file"
    val name = fileName(displayName(resolver, source), mimeType, "$kind-${System.currentTimeMillis()}$suffix")
    // Like the document picker's copies: the draft keeps these until they upload. Each file
    // gets its own folder, so pasted files keep their names.
    val directory = File(File(context.cacheDir, "pasted-files"), UUID.randomUUID().toString())
    if (!directory.mkdirs()) throw IOException("Could not create ${directory.path}")
    var saved = false
    try {
      val destination = File(directory, name)
      val input = resolver.openInputStream(source) ?: throw IOException("Could not open $source")
      val size = input.use { stream -> destination.outputStream().use { stream.copyTo(it) } }
      if (size <= 0L) throw IOException("$source is empty")
      saved = true
      return mapOf(
        "uri" to Uri.fromFile(destination).toString(),
        "name" to name,
        "mimeType" to mimeType,
        "size" to size.toDouble(),
      )
    } finally {
      if (!saved) directory.deleteRecursively()
    }
  }

  private fun displayName(resolver: ContentResolver, uri: Uri): String? = try {
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
      val column = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
      if (column >= 0 && cursor.moveToFirst()) cursor.getString(column) else null
    }
  } catch (_: Exception) {
    // Keyboards and clipboards often name nothing; the fallback name is used.
    null
  }

  /** The provider's name as one safe path component, or [fallback], with the type's extension when it lacks one. */
  private fun fileName(raw: String?, mimeType: String, fallback: String): String {
    val cleaned = raw.orEmpty()
      .substringAfterLast('/')
      .substringAfterLast('\\')
      .filterNot(Char::isISOControl)
      .trim()
      .take(255)
    val base = if (cleaned.isEmpty() || cleaned.startsWith(".")) fallback else cleaned
    val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(mimeType)
    val named = if (base.contains('.') || extension.isNullOrEmpty()) base else "$base.$extension"
    return fit(named)
  }

  private fun fit(name: String): String {
    val dot = name.lastIndexOf('.')
    val extension = if (dot > 0 && name.length - dot <= 16) name.substring(dot) else ""
    var stem = name.removeSuffix(extension)
    while (stem.length > 1 && (stem + extension).toByteArray().size > MAX_NAME_BYTES) stem = stem.dropLast(1)
    return stem + extension
  }
}
