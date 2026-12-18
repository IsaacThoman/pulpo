package expo.modules.pulpofileclipboard

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.Locale
import java.util.UUID

/** Thrown when a pasted item exceeds the attachment size limit. */
internal class PastedFileLimitException(val fileName: String, message: String) : IOException(message)

/** Saves pasted items as files the composer can upload. */
internal object PastedFiles {
  /** Matches MAX_CONFIGURABLE_ATTACHMENT_BYTES in @pulpo/contracts when the server limit is not yet known. */
  internal const val MAX_COPY_BYTES = 1_000L * 1024L * 1024L
  private const val MAX_NAME_BYTES = 200
  private const val BYTES_PER_MB = 1024L * 1024L

  private data class ProviderMetadata(val displayName: String?, val sizeBytes: Long?)

  /** [suffix] tells apart the unnamed items of one paste. */
  fun save(context: Context, source: Uri, suffix: String, maxBytes: Long? = null): Map<String, Any> {
    val limit = resolveMaxBytes(maxBytes)
    val resolver = context.contentResolver
    val mimeType = resolver.getType(source) ?: "application/octet-stream"
    val kind = if (mimeType.startsWith("image/")) "image" else "file"
    val metadata = queryMetadata(resolver, source)
    val name = fileName(metadata.displayName, mimeType, "$kind-${System.currentTimeMillis()}$suffix")
    if (metadata.sizeBytes != null && metadata.sizeBytes > limit) {
      throw PastedFileLimitException(name, sizeLimitMessage(limit))
    }
    // Like the document picker's copies: the draft keeps these until they upload. Each file
    // gets its own folder, so pasted files keep their names.
    val directory = File(File(context.cacheDir, "pasted-files"), UUID.randomUUID().toString())
    if (!directory.mkdirs()) throw IOException("Could not create ${directory.path}")
    var saved = false
    try {
      val destination = File(directory, name)
      val input = resolver.openInputStream(source) ?: throw IOException("Could not open $source")
      val size = input.use { stream -> destination.outputStream().use { copyLimited(stream, it, limit, name) } }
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

  internal fun resolveMaxBytes(maxBytes: Long?): Long =
    if (maxBytes != null && maxBytes >= 0L) minOf(maxBytes, MAX_COPY_BYTES) else MAX_COPY_BYTES

  internal fun formatSizeLimit(sizeBytes: Long): String {
    val formatted = if (sizeBytes % BYTES_PER_MB == 0L) {
      (sizeBytes / BYTES_PER_MB).toString()
    } else {
      String.format(Locale.US, "%.1f", sizeBytes.toDouble() / BYTES_PER_MB.toDouble())
    }
    return "$formatted MB"
  }

  internal fun sizeLimitMessage(maxBytes: Long): String =
    "Attachment exceeds the ${formatSizeLimit(maxBytes)} limit"

  internal fun copyLimited(input: InputStream, output: OutputStream, maxBytes: Long, fileName: String): Long {
    val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
    var total = 0L
    while (true) {
      val read = input.read(buffer)
      if (read < 0) return total
      if (read == 0) continue
      if (read.toLong() > maxBytes - total) {
        throw PastedFileLimitException(fileName, sizeLimitMessage(maxBytes))
      }
      output.write(buffer, 0, read)
      total += read.toLong()
    }
  }

  private fun queryMetadata(resolver: ContentResolver, uri: Uri): ProviderMetadata = try {
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
      if (!cursor.moveToFirst()) return ProviderMetadata(null, null)
      val nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
      val sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE)
      val name = if (nameColumn >= 0 && !cursor.isNull(nameColumn)) cursor.getString(nameColumn) else null
      val size = if (sizeColumn >= 0 && !cursor.isNull(sizeColumn)) cursor.getLong(sizeColumn).takeIf { it >= 0L } else null
      ProviderMetadata(name, size)
    } ?: ProviderMetadata(null, null)
  } catch (_: Exception) {
    // Keyboards and clipboards often name nothing; the fallback name is used.
    ProviderMetadata(null, null)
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
