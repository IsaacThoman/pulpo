package expo.modules.pulpoandroidfiles

import android.content.ContentValues
import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.annotation.RequiresApi
import expo.modules.kotlin.exception.CodedException
import java.io.IOException

/** Its message is shown to the user. */
internal class FileSaveException(message: String, cause: Throwable? = null) :
  CodedException("ERR_FILE_SAVE", message, cause)

/** Copies the app's files into shared storage, where the gallery and file managers find them. */
internal object SavedFiles {
  private const val ALBUM = "Pulpo"
  private const val UNREADABLE = "The file is no longer available. Open it again, then save it."

  /** Adds a photo or video to the gallery, in a Pulpo album. Apps add to their own media without a permission on Android 10+. */
  @RequiresApi(Build.VERSION_CODES.Q)
  fun saveToGallery(context: Context, source: Uri, name: String, mimeType: String): Uri {
    val type = mediaType(context, source, name, mimeType)
      ?: throw FileSaveException("Only photos and videos can be saved to the gallery.")
    val (collection, directory) = if (type.startsWith("video/")) {
      MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to Environment.DIRECTORY_MOVIES
    } else {
      MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to Environment.DIRECTORY_PICTURES
    }
    return insert(context, collection, source, name, type, "$directory/$ALBUM")
  }

  /** Adds a file to Downloads, renamed by the system when the name is taken. */
  @RequiresApi(Build.VERSION_CODES.Q)
  fun saveToDownloads(context: Context, source: Uri, name: String, mimeType: String): Uri =
    insert(
      context,
      MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
      source,
      name,
      FileTypes.resolve(name, mimeType),
      Environment.DIRECTORY_DOWNLOADS,
    )

  /** Fills [destination], a document the user just created, and removes it again when that fails. */
  fun copyToDocument(context: Context, source: Uri, destination: Uri) {
    try {
      copy(context, source, destination)
    } catch (error: Exception) {
      runCatching { DocumentsContract.deleteDocument(context.contentResolver, destination) }
      if (error is FileSaveException) throw error
      throw FileSaveException("The file couldn’t be saved there. Choose another place.", error)
    }
  }

  private fun copy(context: Context, source: Uri, destination: Uri) {
    val resolver = context.contentResolver
    val input = try {
      resolver.openInputStream(source)
    } catch (error: IOException) {
      throw FileSaveException(UNREADABLE, error)
    } ?: throw FileSaveException(UNREADABLE)
    input.use { stream ->
      val output = resolver.openOutputStream(destination, "w")
        ?: throw FileSaveException("The file couldn’t be written there. Choose another place.")
      output.use { stream.copyTo(it) }
    }
  }

  @RequiresApi(Build.VERSION_CODES.Q)
  private fun insert(context: Context, collection: Uri, source: Uri, name: String, mimeType: String, relativePath: String): Uri {
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, FileTypes.safeName(name))
      put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
      put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
      // Hidden from other apps until the bytes are all there.
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val item = try {
      resolver.insert(collection, values)
    } catch (error: IllegalArgumentException) {
      // The collection refuses the type, such as an SVG for the gallery.
      throw FileSaveException("Android doesn’t accept this type of file there.", error)
    } ?: throw FileSaveException("Your phone’s storage didn’t accept the file. Check that there is free space.")
    try {
      copy(context, source, item)
      resolver.update(item, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
    } catch (error: Exception) {
      runCatching { resolver.delete(item, null, null) }
      if (error is FileSaveException) throw error
      throw FileSaveException("The file couldn’t be saved. Check that there is free space.", error)
    }
    return item
  }

  /** The photo or video type to save as: the given one, the name's, or for an image the one its bytes show. */
  private fun mediaType(context: Context, source: Uri, name: String, mimeType: String): String? {
    val type = FileTypes.resolve(name, mimeType)
    if (type.startsWith("image/") || type.startsWith("video/")) return type
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    runCatching {
      context.contentResolver.openInputStream(source)?.use { BitmapFactory.decodeStream(it, null, bounds) }
    }
    return bounds.outMimeType?.takeIf { it.startsWith("image/") }
  }
}

internal object FileTypes {
  private const val GENERIC = "application/octet-stream"

  /** [mimeType] when it says something, otherwise the type the name's extension implies. */
  fun resolve(name: String, mimeType: String): String {
    val given = mimeType.trim().lowercase()
    if (given.isNotEmpty() && given != GENERIC && given != "*/*") return given
    val extension = name.substringAfterLast('.', "").lowercase()
    return MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: GENERIC
  }

  /** The name as one path component. */
  fun safeName(name: String): String {
    val cleaned = name.replace('/', '_').replace('\\', '_').filterNot(Char::isISOControl).trim()
    return if (cleaned.isEmpty() || cleaned.startsWith(".")) "file$cleaned" else cleaned
  }
}
