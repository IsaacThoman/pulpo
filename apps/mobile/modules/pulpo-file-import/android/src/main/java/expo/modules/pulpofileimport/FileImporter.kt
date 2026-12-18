package expo.modules.pulpofileimport

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.util.Locale
import java.util.UUID

/** Its message is shown to the user. */
internal class FileImportException(message: String) : Exception(message)

/** Copies a file another app shared into storage the app owns, while the app may still read it. */
internal object FileImporter {
  const val UNREADABLE = "Pulpo couldn’t read this file. Save a copy to Files, then share that copy with Pulpo."
  /** Matches MAX_CONFIGURABLE_ATTACHMENT_BYTES in @pulpo/contracts when the server limit is not yet known. */
  internal const val MAX_COPY_BYTES = 1_000L * 1024L * 1024L
  private const val MAX_NAME_BYTES = 200
  private const val BYTES_PER_MB = 1024L * 1024L

  private data class ProviderMetadata(val displayName: String?, val sizeBytes: Long?)

  fun import(context: Context, source: Uri, maxBytes: Long? = null): Map<String, Any> {
    // Only content another app offers: never a path, and never the app's own private files
    // named by another app through one of the app's own providers.
    if (source.scheme != ContentResolver.SCHEME_CONTENT || isOwnProvider(context, source)) {
      throw FileImportException(UNREADABLE)
    }
    val limit = resolveMaxBytes(maxBytes)
    val resolver = context.contentResolver
    val metadata = queryMetadata(resolver, source)
    if (metadata.sizeBytes != null && metadata.sizeBytes > limit) {
      throw FileImportException(sizeLimitMessage(limit))
    }
    val mimeType = resolver.getType(source) ?: mimeTypeFromName(source.lastPathSegment)
    // A provider that won't name the file leaves its address, whose last part may be a row id.
    val name = fileName(metadata.displayName ?: source.lastPathSegment?.takeUnless { it.all(Char::isDigit) }, mimeType)
    val directory = File(File(context.filesDir, "incoming-files"), UUID.randomUUID().toString())
    if (!directory.mkdirs()) throw FileImportException(UNREADABLE)
    var completed = false
    try {
      val destination = File(directory, name)
      val input = resolver.openInputStream(source) ?: throw FileImportException(UNREADABLE)
      val size = input.use { stream -> destination.outputStream().use { copyLimited(stream, it, limit) } }
      if (size <= 0L) throw FileImportException("Attachment is empty")
      completed = true
      return mapOf(
        "uri" to Uri.fromFile(destination).toString(),
        "name" to name,
        "mimeType" to (mimeType ?: mimeTypeFromName(name) ?: "application/octet-stream"),
        "size" to size.toDouble(),
      )
    } finally {
      if (!completed) directory.deleteRecursively()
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

  internal fun copyLimited(input: InputStream, output: OutputStream, maxBytes: Long): Long {
    val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
    var total = 0L
    while (true) {
      val read = input.read(buffer)
      if (read < 0) return total
      if (read == 0) continue
      if (read.toLong() > maxBytes - total) {
        throw FileImportException(sizeLimitMessage(maxBytes))
      }
      output.write(buffer, 0, read)
      total += read.toLong()
    }
  }

  private fun isOwnProvider(context: Context, uri: Uri): Boolean {
    val authority = uri.authority ?: return true
    return context.packageManager.resolveContentProvider(authority, 0)?.packageName == context.packageName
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
    // Providers need not answer metadata queries; the address still names the file.
    ProviderMetadata(null, null)
  }

  private fun mimeTypeFromName(name: String?): String? {
    val extension = name?.substringAfterLast('.', "")?.lowercase().orEmpty()
    return if (extension.isEmpty()) null else MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
  }

  /** A name that is safe as one path component, with an extension when the type has one. */
  private fun fileName(raw: String?, mimeType: String?): String {
    val cleaned = raw.orEmpty()
      .substringAfterLast('/')
      .substringAfterLast('\\')
      .filterNot(Char::isISOControl)
      .trim()
      .take(255)
    val base = if (cleaned.isEmpty() || cleaned.startsWith(".")) unnamed(mimeType) else cleaned
    val extension = mimeType?.let(MimeTypeMap.getSingleton()::getExtensionFromMimeType)
    val named = if (base.contains('.') || extension.isNullOrEmpty()) base else "$base.$extension"
    return fit(named)
  }

  private fun unnamed(mimeType: String?): String = when {
    mimeType?.startsWith("image/") == true -> "Photo"
    mimeType?.startsWith("video/") == true -> "Video"
    else -> "file"
  }

  private fun fit(name: String): String {
    val dot = name.lastIndexOf('.')
    val extension = if (dot > 0 && name.length - dot <= 16) name.substring(dot) else ""
    var stem = name.removeSuffix(extension)
    while (stem.length > 1 && (stem + extension).toByteArray().size > MAX_NAME_BYTES) stem = stem.dropLast(1)
    return stem + extension
  }
}
