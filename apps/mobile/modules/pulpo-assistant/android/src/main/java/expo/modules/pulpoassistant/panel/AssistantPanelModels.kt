package expo.modules.pulpoassistant.panel

import androidx.compose.runtime.Immutable
import org.json.JSONArray
import org.json.JSONObject

/**
 * Kotlin mirror of `AssistantPanelState` in `modules/pulpo-assistant/src/panel.ts`.
 * Parsed with org.json; every optional field tolerates being missing or `null`.
 */
@Immutable
data class AssistantPanelState(
  val revision: Long = -1,
  val phase: String = PHASE_STARTING,
  val turns: List<PanelTurn> = emptyList(),
  val draft: String? = null,
  val screenContext: PanelScreenContext = PanelScreenContext(),
  val chat: PanelChat = PanelChat(),
  val modelName: String? = null,
  val speaking: Boolean = false,
  /** Photo attached for the next message, or null. */
  val photo: PanelPhoto? = null,
  /** JS asking for the user's answer (see `replyRequest` in panel.ts); acted on once per id. */
  val replyRequest: PanelReplyRequest? = null,
  val notice: PanelNotice? = null,
  val config: PanelConfig = PanelConfig(),
) {
  val isResponding: Boolean get() = phase == PHASE_RESPONDING

  companion object {
    const val PHASE_STARTING = "starting"
    const val PHASE_SIGNED_OUT = "signed_out"
    const val PHASE_READY = "ready"
    const val PHASE_SENDING = "sending"
    const val PHASE_RESPONDING = "responding"

    fun parse(json: String): AssistantPanelState? = runCatching {
      val obj = JSONObject(json)
      AssistantPanelState(
        revision = obj.optLong("revision", 0L),
        phase = obj.optStringOrNull("phase") ?: PHASE_STARTING,
        turns = obj.optJSONArray("turns").mapObjects(PanelTurn::parse),
        draft = obj.optStringOrNull("draft"),
        screenContext = obj.optJSONObject("screenContext")?.let(PanelScreenContext::parse) ?: PanelScreenContext(),
        chat = obj.optJSONObject("chat")?.let(PanelChat::parse) ?: PanelChat(),
        modelName = obj.optStringOrNull("modelName")?.takeIf { it.isNotBlank() },
        speaking = obj.optBoolean("speaking", false),
        photo = obj.optJSONObject("photo")?.let(PanelPhoto::parse),
        replyRequest = obj.optJSONObject("replyRequest")?.let(PanelReplyRequest::parse),
        notice = obj.optJSONObject("notice")?.let(PanelNotice::parse),
        config = obj.optJSONObject("config")?.let(PanelConfig::parse) ?: PanelConfig(),
      )
    }.getOrNull()
  }
}

@Immutable
data class PanelTurn(
  val id: String,
  val userText: String,
  val withScreen: Boolean = false,
  val withPhoto: Boolean = false,
  val status: String = "completed",
  val text: String = "",
  val activities: List<PanelActivity> = emptyList(),
  val confirmation: PanelConfirmation? = null,
  val costLimit: PanelCostLimit? = null,
  val error: String? = null,
) {
  /** Status values where the reply hasn't produced output yet and a typing indicator makes sense. */
  val isPending: Boolean get() = status == "sending" || status == "queued" || status == "in_progress"

  companion object {
    fun parse(obj: JSONObject) = PanelTurn(
      id = obj.optStringOrNull("id") ?: "",
      userText = obj.optStringOrNull("userText") ?: "",
      withScreen = obj.optBoolean("withScreen", false),
      withPhoto = obj.optBoolean("withPhoto", false),
      status = obj.optStringOrNull("status") ?: "completed",
      text = obj.optStringOrNull("text") ?: "",
      activities = obj.optJSONArray("activities").mapObjects(PanelActivity::parse),
      confirmation = obj.optJSONObject("confirmation")?.let(PanelConfirmation::parse),
      costLimit = obj.optJSONObject("costLimit")?.let(PanelCostLimit::parse),
      error = obj.optStringOrNull("error")?.takeIf { it.isNotBlank() },
    )
  }
}

@Immutable
data class PanelActivity(
  val id: String,
  val label: String,
  val icon: String,
  val state: String,
) {
  companion object {
    const val RUNNING = "running"
    const val DONE = "done"
    const val FAILED = "failed"

    fun parse(obj: JSONObject) = PanelActivity(
      id = obj.optStringOrNull("id") ?: "",
      label = obj.optStringOrNull("label") ?: "",
      icon = obj.optStringOrNull("icon") ?: "tool",
      state = obj.optStringOrNull("state") ?: RUNNING,
    )
  }
}

@Immutable
data class PanelConfirmation(
  val id: String,
  val title: String,
  val detail: String? = null,
  val allowLabel: String = "Allow",
  val denyLabel: String = "Deny",
  val expiresAt: Long = Long.MAX_VALUE,
  val busy: Boolean = false,
) {
  companion object {
    fun parse(obj: JSONObject) = PanelConfirmation(
      id = obj.optStringOrNull("id") ?: "",
      title = obj.optStringOrNull("title") ?: "",
      detail = obj.optStringOrNull("detail")?.takeIf { it.isNotBlank() },
      allowLabel = obj.optStringOrNull("allowLabel") ?: "Allow",
      denyLabel = obj.optStringOrNull("denyLabel") ?: "Deny",
      expiresAt = if (obj.has("expiresAt") && !obj.isNull("expiresAt")) obj.optDouble("expiresAt").toLong() else Long.MAX_VALUE,
      busy = obj.optBoolean("busy", false),
    )
  }
}

@Immutable
data class PanelCostLimit(
  val id: String,
  val label: String,
  val busy: Boolean = false,
) {
  companion object {
    fun parse(obj: JSONObject) = PanelCostLimit(
      id = obj.optStringOrNull("id") ?: "",
      label = obj.optStringOrNull("label") ?: "",
      busy = obj.optBoolean("busy", false),
    )
  }
}

@Immutable
data class PanelScreenContext(
  val available: Boolean = false,
  val included: Boolean = false,
  val label: String? = null,
  val hasScreenshot: Boolean = false,
) {
  companion object {
    fun parse(obj: JSONObject) = PanelScreenContext(
      available = obj.optBoolean("available", false),
      included = obj.optBoolean("included", false),
      label = obj.optStringOrNull("label")?.takeIf { it.isNotBlank() },
      hasScreenshot = obj.optBoolean("hasScreenshot", false),
    )
  }
}

@Immutable
data class PanelPhoto(val path: String) {
  companion object {
    fun parse(obj: JSONObject): PanelPhoto? =
      obj.optStringOrNull("path")?.takeIf { it.isNotBlank() }?.let(::PanelPhoto)
  }
}

@Immutable
data class PanelReplyRequest(
  val id: String,
  val mode: String = MODE_VOICE,
) {
  companion object {
    const val MODE_VOICE = "voice"
    const val MODE_KEYBOARD = "keyboard"

    fun parse(obj: JSONObject): PanelReplyRequest? {
      val id = obj.optStringOrNull("id")?.takeIf { it.isNotBlank() } ?: return null
      val mode = if (obj.optStringOrNull("mode") == MODE_KEYBOARD) MODE_KEYBOARD else MODE_VOICE
      return PanelReplyRequest(id, mode)
    }
  }
}

@Immutable
data class PanelChat(
  val id: String? = null,
  val temporary: Boolean = false,
  val saved: Boolean = false,
  val saving: Boolean = false,
) {
  companion object {
    fun parse(obj: JSONObject) = PanelChat(
      id = obj.optStringOrNull("id")?.takeIf { it.isNotBlank() },
      temporary = obj.optBoolean("temporary", false),
      saved = obj.optBoolean("saved", false),
      saving = obj.optBoolean("saving", false),
    )
  }
}

@Immutable
data class PanelNotice(
  val message: String,
  val tone: String = TONE_INFO,
) {
  val isError: Boolean get() = tone == TONE_ERROR

  companion object {
    const val TONE_ERROR = "error"
    const val TONE_INFO = "info"

    fun parse(obj: JSONObject): PanelNotice? {
      val message = obj.optStringOrNull("message")?.takeIf { it.isNotBlank() } ?: return null
      return PanelNotice(message, obj.optStringOrNull("tone") ?: TONE_INFO)
    }
  }
}

@Immutable
data class PanelConfig(
  val autoListen: Boolean = true,
  val speechLocale: String? = null,
  val theme: String = THEME_SYSTEM,
) {
  companion object {
    const val THEME_SYSTEM = "system"
    const val THEME_LIGHT = "light"
    const val THEME_DARK = "dark"

    fun parse(obj: JSONObject) = PanelConfig(
      autoListen = obj.optBoolean("autoListen", true),
      speechLocale = obj.optStringOrNull("speechLocale")?.takeIf { it.isNotBlank() },
      theme = when (obj.optStringOrNull("theme")) {
        THEME_LIGHT -> THEME_LIGHT
        THEME_DARK -> THEME_DARK
        else -> THEME_SYSTEM
      },
    )
  }
}

/** Builders for `AssistantPanelIntent` JSON payloads (see panel.ts). */
object PanelIntents {
  fun sessionStart(source: String) = json("session_start") { put("source", source) }
  fun sessionEnd() = json("session_end")
  fun submit(text: String, voice: Boolean) = json("submit") {
    put("text", text)
    put("voice", voice)
  }
  fun listeningStarted() = json("listening_started")
  fun listeningFailed(message: String) = json("listening_failed") { put("message", message) }
  fun attachPhoto(path: String) = json("attach_photo") { put("path", path) }
  fun removePhoto() = json("remove_photo")
  fun toggleScreenContext() = json("toggle_screen_context")
  fun confirm(id: String, allow: Boolean) = json("confirm") {
    put("id", id)
    put("decision", if (allow) "allow" else "deny")
  }
  fun costLimit(id: String, proceed: Boolean) = json("cost_limit") {
    put("id", id)
    put("action", if (proceed) "continue" else "cancel")
  }
  fun stopResponse() = json("stop_response")
  fun stopSpeaking() = json("stop_speaking")
  fun saveChat() = json("save_chat")
  fun newChat() = json("new_chat")
  fun openInApp() = json("open_in_app")
  fun openSettings() = json("open_settings")
  fun openApp() = json("open_app")
  fun keepAlive() = json("keep_alive")

  fun typeOf(json: String): String? = runCatching { JSONObject(json).optString("type") }.getOrNull()

  private inline fun json(type: String, block: JSONObject.() -> Unit = {}): String =
    JSONObject().put("type", type).apply(block).toString()
}

internal fun JSONObject.optStringOrNull(key: String): String? =
  if (has(key) && !isNull(key)) optString(key) else null

internal inline fun <T> JSONArray?.mapObjects(transform: (JSONObject) -> T): List<T> {
  if (this == null) return emptyList()
  val out = ArrayList<T>(length())
  for (i in 0 until length()) {
    val item = optJSONObject(i) ?: continue
    out.add(transform(item))
  }
  return out
}
