package expo.modules.pulpofileimport

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File
import java.util.UUID

/** Its message is shown to the user. */
internal class FileImportException(message: String) : Exception(message)

/** Copies a file another app shared into storage the app owns, while the app may still read it. */
internal object FileImporter {
  const val UNREADABLE = "Pulpo couldn’t read this file. Save a copy to Files, then share that copy with Pulpo."
  private const val MAX_NAME_BYTES = 200

  fun import(context: Context, source: Uri): Map<String, Any> {
    // Only content another app offers: never a path, and never the app's own private files
    // named by another app through one of the app's own providers.
    if (source.scheme != ContentResolver.SCHEME_CONTENT || isOwnProvider(context, source)) {
      throw FileImportException(UNREADABLE)
    }
    val resolver = context.contentResolver
    val mimeType = resolver.getType(source) ?: mimeTypeFromName(source.lastPathSegment)
    // A provider that won't name the file leaves its address, whose last part may be a row id.
    val name = fileName(displayName(resolver, source) ?: source.lastPathSegment?.takeUnless { it.all(Char::isDigit) }, mimeType)
    val directory = File(File(context.filesDir, "incoming-files"), UUID.randomUUID().toString())
    if (!directory.mkdirs()) throw FileImportException(UNREADABLE)
    var completed = false
    try {
      val destination = File(directory, name)
      val input = resolver.openInputStream(source) ?: throw FileImportException(UNREADABLE)
      val size = input.use { stream -> destination.outputStream().use { stream.copyTo(it) } }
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

  private fun isOwnProvider(context: Context, uri: Uri): Boolean {
    val authority = uri.authority ?: return true
    return context.packageManager.resolveContentProvider(authority, 0)?.packageName == context.packageName
  }

  private fun displayName(resolver: ContentResolver, uri: Uri): String? = try {
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
      val column = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
      if (column >= 0 && cursor.moveToFirst()) cursor.getString(column) else null
    }
  } catch (_: Exception) {
    // Providers need not answer metadata queries; the address still names the file.
    null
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
