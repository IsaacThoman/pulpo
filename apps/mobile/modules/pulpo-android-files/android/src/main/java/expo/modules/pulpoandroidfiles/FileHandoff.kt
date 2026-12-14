package expo.modules.pulpoandroidfiles

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.exception.CodedException

internal class NoAppException : CodedException("ERR_NO_APP", "No app on this device can open this file.", null)

/**
 * Hands the app's files to other apps. Pulpo itself takes shared files and offers to open
 * files, and it is never offered its own attachments back.
 */
internal object FileHandoff {
  private const val OPEN_WITH_TITLE = "Open with"

  /**
   * Opens [uri] in another app: the user's default for the type, or the only app that can, directly;
   * otherwise a chooser. Throws [NoAppException] when no other app views the type.
   */
  fun open(activity: Activity, uri: Uri, name: String, mimeType: String) {
    val intent = Intent(Intent.ACTION_VIEW)
      .setDataAndType(uri, FileTypes.resolve(name, mimeType))
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    val (own, others) = handlers(activity, intent).partition { it.activityInfo.packageName == activity.packageName }
    if (others.isEmpty()) throw NoAppException()
    val chosen = others.singleOrNull() ?: defaultHandler(activity, intent, others)
    if (chosen != null) {
      activity.startActivity(Intent(intent).setComponent(component(chosen)))
      return
    }
    // The system's "Open with" dialog would list Pulpo, which opens its own files' types.
    activity.startActivity(chooser(intent, OPEN_WITH_TITLE, own))
  }

  /** The share sheet for one file, without Pulpo in it. */
  fun share(activity: Activity, uri: Uri, name: String, mimeType: String) {
    val intent = Intent(Intent.ACTION_SEND)
      .setType(FileTypes.resolve(name, mimeType))
      .putExtra(Intent.EXTRA_STREAM, uri)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // The share sheet previews the file and grants its read access through the clip.
    intent.clipData = ClipData.newRawUri(name, uri)
    val own = handlers(activity, intent).filter { it.activityInfo.packageName == activity.packageName }
    activity.startActivity(chooser(intent, name, own))
  }

  /** The share sheet for several files at once, without Pulpo in it. */
  fun shareMany(activity: Activity, uris: List<Uri>, names: List<String>, mimeTypes: List<String>, title: String) {
    if (uris.isEmpty()) return
    val types = uris.indices.map { FileTypes.resolve(names.getOrElse(it) { "" }, mimeTypes.getOrElse(it) { "" }) }
    val intent = Intent(Intent.ACTION_SEND_MULTIPLE)
      .setType(commonType(types))
      .putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris))
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // As for one file: the clip carries every file's read access to the app chosen.
    val clip = ClipData.newRawUri(names.firstOrNull().orEmpty(), uris.first())
    uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
    intent.clipData = clip
    val own = handlers(activity, intent).filter { it.activityInfo.packageName == activity.packageName }
    activity.startActivity(chooser(intent, title, own))
  }

  /** The one type, or family (such as all images), that all the files share; any type otherwise. */
  private fun commonType(types: List<String>): String {
    val distinct = types.distinct()
    if (distinct.size == 1) return distinct.single()
    val families = distinct.map { it.substringBefore('/') }.distinct()
    return if (families.size == 1) "${families.single()}/*" else "*/*"
  }

  /** Puts the file on the clipboard; apps it is pasted into get to read it. */
  fun copy(context: Context, uri: Uri, name: String) {
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
      ?: throw CodedException("ERR_CLIPBOARD", "The clipboard isn’t available.", null)
    clipboard.setPrimaryClip(ClipData.newUri(context.contentResolver, name, uri))
  }

  private fun chooser(target: Intent, title: String, excluded: List<ResolveInfo>): Intent =
    Intent.createChooser(target, title).apply {
      if (excluded.isNotEmpty()) {
        putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, excluded.map { component(it) }.toTypedArray())
      }
    }

  /** The app the user chose to always open the type with, when that is one of [candidates]. */
  private fun defaultHandler(context: Context, intent: Intent, candidates: List<ResolveInfo>): ResolveInfo? {
    val resolved = resolve(context, intent)?.activityInfo ?: return null
    return candidates.firstOrNull { it.activityInfo.packageName == resolved.packageName && it.activityInfo.name == resolved.name }
  }

  private fun component(info: ResolveInfo) = ComponentName(info.activityInfo.packageName, info.activityInfo.name)

  private fun handlers(context: Context, intent: Intent): List<ResolveInfo> {
    val manager = context.packageManager
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      manager.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong()))
    } else {
      @Suppress("DEPRECATION")
      manager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
    }
  }

  private fun resolve(context: Context, intent: Intent): ResolveInfo? {
    val manager = context.packageManager
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      manager.resolveActivity(intent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong()))
    } else {
      @Suppress("DEPRECATION")
      manager.resolveActivity(intent, PackageManager.MATCH_DEFAULT_ONLY)
    }
  }
}
