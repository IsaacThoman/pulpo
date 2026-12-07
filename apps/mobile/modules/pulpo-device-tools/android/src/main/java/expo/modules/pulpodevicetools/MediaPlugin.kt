package expo.modules.pulpodevicetools

import android.app.SearchManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.MediaStore

/** `media_play`: asks a media app to search for and play something (play-from-search). */
class MediaPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf("media_play")

  private data class MediaApp(
    val label: String,
    val packageName: String,
    /** Aliases matched against the normalized app name (lowercase letters and digits only). */
    val aliases: List<String>,
    /** The app's own search screen, used when it doesn't take play-from-search intents. */
    val searchUri: (String) -> Uri,
  )

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val query = ToolArgs.string(args, "query", "search")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: query.")
    val kind = ToolArgs.string(args, "kind")?.lowercase() ?: "any"
    val appName = ToolArgs.string(args, "app")
    val app = appName?.let { matchApp(it) }
    val context = toolContext.context
    val pm = context.packageManager

    if (app != null && !isInstalled(context, app.packageName)) {
      return PhoneToolResult.Failure("not_found", "${app.label} isn't installed on this phone.")
    }

    val play = playFromSearchIntent(query, kind)
    if (app != null) play.setPackage(app.packageName)
    play.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    val handler = play.resolveActivity(pm)
    if (handler != null && runCatching { context.startActivity(play) }.isSuccess) {
      // "android" is the system chooser, shown when several apps can play and none is the default.
      val target = app?.label
        ?: handler.packageName.takeIf { it != "android" }?.let { labelFor(pm, it) }
        ?: "the media app"
      val unknownApp = if (appName != null && app == null) "Pulpo doesn't know \"$appName\", so it used the default media app. " else ""
      return PhoneToolResult.Success(
        text = "${unknownApp}Asked $target to play \"$query\". Some apps show search results instead of playing right away.",
        data = mapOf("query" to query, "kind" to kind, "package" to handler.packageName),
      )
    }

    if (app != null) {
      val search = Intent(Intent.ACTION_VIEW, app.searchUri(query)).apply {
        setPackage(app.packageName)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      if (runCatching { context.startActivity(search) }.isSuccess) {
        return PhoneToolResult.Success(
          text = "Opened ${app.label} search for \"$query\". The user taps a result to play it.",
          data = mapOf("query" to query, "kind" to kind, "package" to app.packageName, "played" to false),
        )
      }
      val launch = pm.getLaunchIntentForPackage(app.packageName)?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      if (launch != null && runCatching { context.startActivity(launch) }.isSuccess) {
        return PhoneToolResult.Success(
          text = "${app.label} can't search from other apps, so Pulpo opened it. The user searches for \"$query\" there.",
          data = mapOf("query" to query, "kind" to kind, "package" to app.packageName, "played" to false),
        )
      }
    }

    return PhoneToolResult.Failure("not_found", "No media app on this phone can play \"$query\" from a search.")
  }

  private fun playFromSearchIntent(query: String, kind: String): Intent =
    Intent(MediaStore.INTENT_ACTION_MEDIA_PLAY_FROM_SEARCH).apply {
      putExtra(SearchManager.QUERY, query)
      when (kind) {
        "song" -> {
          putExtra(MediaStore.EXTRA_MEDIA_FOCUS, MediaStore.Audio.Media.ENTRY_CONTENT_TYPE)
          putExtra(MediaStore.EXTRA_MEDIA_TITLE, query)
        }
        "artist" -> {
          putExtra(MediaStore.EXTRA_MEDIA_FOCUS, MediaStore.Audio.Artists.ENTRY_CONTENT_TYPE)
          putExtra(MediaStore.EXTRA_MEDIA_ARTIST, query)
        }
        "album" -> {
          putExtra(MediaStore.EXTRA_MEDIA_FOCUS, MediaStore.Audio.Albums.ENTRY_CONTENT_TYPE)
          putExtra(MediaStore.EXTRA_MEDIA_ALBUM, query)
        }
        "playlist" -> {
          putExtra(MediaStore.EXTRA_MEDIA_FOCUS, FOCUS_PLAYLIST)
          putExtra(EXTRA_MEDIA_PLAYLIST, query)
        }
        // No podcast focus exists; an unstructured search lets the app decide.
        else -> putExtra(MediaStore.EXTRA_MEDIA_FOCUS, FOCUS_ANY)
      }
    }

  private fun matchApp(name: String): MediaApp? {
    val normalized = name.lowercase().filter { it.isLetterOrDigit() }
    if (normalized.isEmpty()) return null
    return MEDIA_APPS.firstOrNull { app -> app.aliases.any { it == normalized } }
      ?: MEDIA_APPS.firstOrNull { app -> app.aliases.any { normalized.contains(it) } }
  }

  private fun isInstalled(context: Context, packageName: String): Boolean =
    try {
      context.packageManager.getPackageInfo(packageName, 0)
      true
    } catch (_: PackageManager.NameNotFoundException) {
      false
    }

  private fun labelFor(pm: PackageManager, packageName: String): String? =
    runCatching { pm.getApplicationLabel(pm.getApplicationInfo(packageName, 0)).toString() }.getOrNull()

  private companion object {
    const val FOCUS_ANY = "vnd.android.cursor.item/*"
    // MediaStore.Audio.Playlists.ENTRY_CONTENT_TYPE (deprecated with the class, still the focus apps expect).
    const val FOCUS_PLAYLIST = "vnd.android.cursor.item/playlist"
    // MediaStore.EXTRA_MEDIA_PLAYLIST is hidden in some SDKs; this is its value.
    const val EXTRA_MEDIA_PLAYLIST = "android.intent.extra.playlist"

    fun web(url: String, query: String): Uri = Uri.parse(url + Uri.encode(query))

    // Order matters for loose matching: "youtube music" before any shorter alias could claim it.
    // Every package here needs a matching <package> entry in the module's AndroidManifest <queries>.
    val MEDIA_APPS = listOf(
      MediaApp("Spotify", "com.spotify.music", listOf("spotify")) { Uri.parse("spotify:search:" + Uri.encode(it)) },
      MediaApp("YouTube Music", "com.google.android.apps.youtube.music", listOf("youtubemusic", "ytmusic", "youtube")) {
        web("https://music.youtube.com/search?q=", it)
      },
      MediaApp("Apple Music", "com.apple.android.music", listOf("applemusic", "apple", "itunes")) {
        web("https://music.apple.com/search?term=", it)
      },
      MediaApp("Amazon Music", "com.amazon.mp3", listOf("amazonmusic", "amazon", "primemusic")) {
        web("https://music.amazon.com/search/", it)
      },
      MediaApp("Deezer", "deezer.android.app", listOf("deezer")) { web("https://www.deezer.com/search/", it) },
      MediaApp("SoundCloud", "com.soundcloud.android", listOf("soundcloud")) { web("https://soundcloud.com/search?q=", it) },
    )
  }
}
