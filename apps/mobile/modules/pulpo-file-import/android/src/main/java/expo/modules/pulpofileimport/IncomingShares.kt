package expo.modules.pulpofileimport

import android.app.Activity
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.IntentCompat
import java.security.MessageDigest

/** What another app sent to Pulpo: shared text, shared files, or a file to open. */
internal data class IncomingShare(val text: String?, val uris: List<String>) {
  fun toMap(): Map<String, Any?> = mapOf("text" to text, "uris" to uris)

  companion object {
    /** Reads a share or "Open with" intent; null for every other intent, and for one that carries nothing. */
    fun from(intent: Intent): IncomingShare? = try {
      when (intent.action) {
        Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> {
          val uris = streams(intent)
          val text = text(intent, hasFiles = uris.isNotEmpty())
          if (text == null && uris.isEmpty()) null else IncomingShare(text, uris)
        }
        Intent.ACTION_VIEW -> intent.data?.takeIf(::isContent)?.let { IncomingShare(null, listOf(it.toString())) }
        else -> null
      }
    } catch (_: RuntimeException) {
      // Extras from another app that cannot be unparcelled.
      null
    }

    private fun isContent(uri: Uri) = uri.scheme == ContentResolver.SCHEME_CONTENT

    // Only EXTRA_STREAM is the shared content. The intent's ClipData can also name a preview
    // thumbnail (as Chrome's does for a shared page), which must not become an attachment.
    private fun streams(intent: Intent): List<String> {
      val single = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
      val several = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
      return (listOfNotNull(single) + several.orEmpty().filterNotNull())
        .filter(::isContent)
        .map(Uri::toString)
        .distinct()
    }

    private fun text(intent: Intent, hasFiles: Boolean): String? {
      val body = (
        intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
          ?: intent.getCharSequenceArrayListExtra(Intent.EXTRA_TEXT)?.joinToString("\n")
        )?.trim().orEmpty()
      val subject = intent.getStringExtra(Intent.EXTRA_SUBJECT)?.trim().orEmpty()
      return when {
        // A subject alone titles the files it came with; it is not a message.
        body.isEmpty() -> subject.takeIf { it.isNotEmpty() && !hasFiles }
        // A shared page arrives as its address with the title as subject.
        subject.isEmpty() || body.contains(subject) -> body
        else -> "$subject\n$body"
      }
    }
  }
}

/** Shares waiting for JavaScript, which may still be starting when they arrive. */
internal object IncomingShares {
  private const val CAPACITY = 16
  private val pending = ArrayList<IncomingShare>()

  @Volatile
  var observer: PulpoFileImportModule? = null

  fun add(share: IncomingShare) {
    synchronized(pending) {
      pending.add(share)
      if (pending.size > CAPACITY) pending.removeAt(0)
    }
    observer?.notifyShare()
  }

  /** Each share is handed over once. */
  fun take(): List<IncomingShare> = synchronized(pending) {
    val taken = pending.toList()
    pending.clear()
    taken
  }
}

/**
 * Android hands a recreated activity the intent it was first started with, so a share that
 * started the app would be imported again each time the activity came back. The share that
 * started this task is remembered, across process death too, and taken once.
 */
internal object LaunchShareLedger {
  private const val PREFERENCES = "pulpo_file_import"
  private const val KEY = "launchShare"

  fun claim(activity: Activity, intent: Intent, share: IncomingShare): Boolean {
    // Reopened from Recents after the activity was closed: the share was taken long ago.
    if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false
    val preferences = activity.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    val entry = "${activity.taskId}:${fingerprint(intent, share)}"
    if (preferences.getString(KEY, null) == entry) return false
    preferences.edit().putString(KEY, entry).apply()
    return true
  }

  /** The activity was closed for good, so the same content shared again is a new share. */
  fun release(activity: Activity) {
    activity.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).edit().remove(KEY).apply()
  }

  private fun fingerprint(intent: Intent, share: IncomingShare): String {
    val parts = listOf(intent.action.orEmpty(), intent.type.orEmpty(), share.text.orEmpty()) + share.uris
    val digest = MessageDigest.getInstance("SHA-256").digest(parts.joinToString("\u0000").toByteArray())
    return digest.joinToString("") { "%02x".format(it) }
  }
}
