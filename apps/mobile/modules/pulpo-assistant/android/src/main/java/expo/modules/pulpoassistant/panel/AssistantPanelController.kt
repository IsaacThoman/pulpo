package expo.modules.pulpoassistant.panel

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.accessibility.AccessibilityManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import expo.modules.pulpoassistant.AssistContextStore
import expo.modules.pulpoassistant.ListeningAudioFocus
import expo.modules.pulpoassistant.PanelSpeechRecognizer
import expo.modules.pulpoassistant.PulpoAssistantModule
import expo.modules.pulpoassistant.PulpoPhotoPickerActivity
import expo.modules.pulpoassistant.SpeechSupport
import java.io.File
import java.lang.ref.WeakReference

/** Something that is currently showing the Compose panel (voice session or assist activity). */
interface AssistantPanelHost {
  /** Context used to start activities from the panel (links, opening the app). */
  val hostContext: Context

  /** Hide/finish the host. It must call [AssistantPanelController.onHostHidden] when done. */
  fun dismissPanel()

  /**
   * Starts an activity that has to show above the panel (the photo picker) without ending the
   * panel session. Returns false when it couldn't be started.
   */
  fun startActivityAbovePanel(intent: Intent): Boolean = runCatching {
    hostContext.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    true
  }.getOrDefault(false)

  /** Hides the panel while such an activity is in front (and shows it again), keeping the session. */
  fun setPanelObscured(obscured: Boolean) = Unit
}

/** Everything the panel UI can do. Implemented by [AssistantPanelController]; previews use no-ops. */
internal interface AssistantPanelActions {
  fun dismiss()
  fun updateInput(value: TextFieldValue)
  fun submitInput()
  fun startListening()
  /** Tap on the listening orb: submit what was heard so far. */
  fun finishListening()
  /** Switch from listening to the keyboard. */
  fun cancelListening()
  fun sendIntent(json: String)
  fun openExternalUrl(url: String)
  /** Opens Pulpo without JS (used when the JS controller never came up). */
  fun openAppDirectly()
  /** Opens the system photo picker; the chosen image is attached to the next message. */
  fun pickPhoto()
  /** The user is reading or typing, so the session must not end as idle. */
  fun keepAlive()
}

internal data class PendingEcho(
  val text: String,
  val withScreen: Boolean,
  val withPhoto: Boolean = false,
  /** Number of turns with the same `userText` when this was submitted. */
  val baseline: Int,
  val createdAt: Long,
)

/** Compose-observable UI model: the latest JS snapshot plus native-only state. */
internal class PanelUiModel(initial: AssistantPanelState = AssistantPanelState()) {
  var panel by mutableStateOf(initial)
  var listening by mutableStateOf(false)
  var partialTranscript by mutableStateOf("")
  var level by mutableFloatStateOf(0f)
  var localNotice by mutableStateOf<PanelNotice?>(null)
  var bootFailed by mutableStateOf(false)
  var echoes by mutableStateOf<List<PendingEcho>>(emptyList())
  var input by mutableStateOf(TextFieldValue(""))
  var focusInputRequest by mutableIntStateOf(0)
  /** Incremented per session so the sheet re-runs its entry animation and resets scroll. */
  var sessionKey by mutableIntStateOf(0)
}

/**
 * Main-thread singleton that owns the native assistant panel session:
 * - holds the latest `AssistantPanelState` snapshot from JS (stale revisions ignored),
 * - queues `AssistantPanelIntent`s until the JS controller attaches, then flushes in order,
 * - starts the `PulpoAssistantSession` headless task, owns speech capture, persists `config`.
 */
internal object AssistantPanelController : AssistantPanelActions, PanelSpeechRecognizer.Callbacks {
  private const val TAG = "PulpoAssistant"
  private const val PREFS = "pulpo_assistant_panel"
  private const val BOOT_TIMEOUT_MS = 8_000L
  private const val ASSIST_DATA_WAIT_MS = 1_200L
  private const val ECHO_FALLBACK_MS = 4_000L
  private const val MAX_QUEUE = 64
  private const val RECENT_CAPTURE_MS = 2_000L
  /** How long a tap on the orb waits for the recognizer's final result before sending the last partial. */
  private const val FINISH_FALLBACK_MS = 700L
  /** With TalkBack on, the panel opens the microphone only after TalkBack has announced it. */
  private const val SCREEN_READER_LISTEN_DELAY_MS = 1_500L
  private const val KEEP_ALIVE_INTERVAL_MS = 30_000L

  const val BOOT_FAILED_MESSAGE = "Pulpo couldn't start. Open the app and try again."
  private const val PHOTO_FAILED_MESSAGE = "Couldn't attach that photo. Try another one."
  private const val PHOTO_PICKER_UNAVAILABLE_MESSAGE = "Couldn't open your photos."

  val model = PanelUiModel()

  private val main = Handler(Looper.getMainLooper())
  private var appContext: Context? = null
  private var persistedConfig: PanelConfig? = null

  private var host: AssistantPanelHost? = null
  private var sessionActive = false
  private var sessionSource = ""

  private val queue = ArrayDeque<String>()
  private var attachedModule: WeakReference<PulpoAssistantModule>? = null
  private var attachedAt = 0L
  private var sessionStartDelivered = false
  private var replaySessionStart = false
  private var holdDelivery = false

  private var lastRevision = -1L
  private var lastDraftRevision = Long.MIN_VALUE
  private var speech: PanelSpeechRecognizer? = null
  private var listeningFocus: ListeningAudioFocus? = null
  /** The orb was tapped: the recognizer is finishing and its final result is sent. */
  private var finishing = false
  private var lastKeepAliveAt = 0L

  // `replyRequest` from JS: each id is acted on once, after read-aloud has ended.
  private var pendingReplyRequest: PanelReplyRequest? = null
  private var handledReplyRequestId: String? = null
  /** The current listening was opened by a reply request (silence then ends it quietly). */
  private var requestedListening = false

  /** The photo picker is in front of the panel; hosts must not end the session meanwhile. */
  var pickingPhoto = false
    private set

  /** Reference count for callers (such as screen-control tools) temporarily hiding the overlay. */
  private var externalObscureCount = 0

  /** The panel is temporarily hidden for a picker or tool; hosts must not finish on stop. */
  val keepAliveInBackground: Boolean
    get() = pickingPhoto || externalObscureCount > 0

  /** A picked photo is still being prepared; messages sent meanwhile wait for it. */
  private var importingPhoto = false
  private val heldSubmits = mutableListOf<Pair<String, Boolean>>()

  private val bootTimeout = Runnable {
    if (sessionActive && !isAttached) {
      Log.w(TAG, "JS assistant controller did not attach within ${BOOT_TIMEOUT_MS}ms")
      stopSpeech()
      model.bootFailed = true
    }
  }

  private val releaseHold = Runnable {
    holdDelivery = false
    flush()
  }

  /** The final result did not arrive in time: send what was heard so far. */
  private val finishFallback = Runnable {
    if (!finishing || !model.listening) return@Runnable
    val heard = model.partialTranscript.trim()
    // Nothing heard: the recognizer still ends with a result or a no-match error.
    if (heard.isEmpty()) return@Runnable
    stopSpeech()
    submit(heard, voice = true)
  }

  private val delayedAutoListen = Runnable {
    if (!sessionActive || host == null || model.listening || model.bootFailed) return@Runnable
    if (model.panel.phase == AssistantPanelState.PHASE_SIGNED_OUT || model.input.text.isNotBlank()) return@Runnable
    startListening()
  }

  private val isAttached: Boolean get() = attachedModule?.get() != null

  // region Host lifecycle

  /**
   * A host became visible. Starts a new panel session unless one is already active (then the new
   * host simply takes over). [waitForAssistData] delays delivering `session_start` (briefly) until
   * the voice session has received the assist structure / screenshot.
   */
  fun onHostShown(
    host: AssistantPanelHost,
    source: String,
    capturesScreen: Boolean = false,
    waitForAssistData: Boolean = false,
  ) {
    ensureInit(host.hostContext)
    val previous = this.host
    this.host = host
    if (sessionActive) {
      if (previous != null && previous !== host) runCatching { previous.dismissPanel() }
      // Re-invoked while already showing (assist gesture / tile again): listen again.
      if (!model.listening && !model.bootFailed && model.panel.phase != AssistantPanelState.PHASE_SIGNED_OUT) {
        maybeAutoListen()
      }
      return
    }

    sessionActive = true
    sessionSource = source
    resetForNewSession()
    // Never offer a previous invocation's screen. The voice session may already have received this
    // invocation's assist data (it can arrive just before onShow), so keep anything very recent.
    if (capturesScreen) {
      AssistContextStore.clearCapturedBefore(System.currentTimeMillis() - RECENT_CAPTURE_MS)
    } else {
      AssistContextStore.clear()
    }

    if (!isAttached) {
      // Anything still queued belongs to a session JS never saw; don't replay it into this one.
      queue.clear()
      sessionStartDelivered = false
      replaySessionStart = false
    }
    if (waitForAssistData) {
      holdDelivery = true
      main.postDelayed(releaseHold, ASSIST_DATA_WAIT_MS)
    }
    enqueue(PanelIntents.sessionStart(source))

    if (!isAttached) {
      main.removeCallbacks(bootTimeout)
      main.postDelayed(bootTimeout, BOOT_TIMEOUT_MS)
    }
    ensureHeadlessTask()
    maybeAutoListen()
  }

  /** The voice session received its assist data; deliver the held `session_start` now. */
  fun onAssistDataReady() {
    if (!holdDelivery) return
    main.removeCallbacks(releaseHold)
    releaseHold.run()
  }

  fun onHostHidden(host: AssistantPanelHost) {
    if (host !== this.host) return
    this.host = null
    if (!sessionActive) return
    sessionActive = false
    stopSpeech()
    pickingPhoto = false
    externalObscureCount = 0
    importingPhoto = false
    heldSubmits.clear()
    pendingReplyRequest = null
    main.removeCallbacks(bootTimeout)
    main.removeCallbacks(releaseHold)
    main.removeCallbacks(delayedAutoListen)
    holdDelivery = false
    enqueue(PanelIntents.sessionEnd())
  }

  /** Called by the module for `dismissAssistantOverlay()`. Returns false when no panel is showing. */
  fun dismissFromJs(): Boolean {
    val current = host ?: return false
    runCatching { current.dismissPanel() }
    return true
  }

  /**
   * Temporarily obscures or restores the active panel from JS (e.g. while screen-control tools
   * inspect or tap the underlying app). Returns true only when an active panel was obscured.
   */
  fun setObscuredFromJs(obscured: Boolean): Boolean {
    if (obscured) {
      if (!sessionActive || host == null) return false
      externalObscureCount++
      syncPanelObscured()
      return true
    }
    if (externalObscureCount > 0) externalObscureCount--
    syncPanelObscured()
    return false
  }

  private fun syncPanelObscured() {
    host?.setPanelObscured(pickingPhoto || externalObscureCount > 0)
  }

  fun openAppUrl(context: Context, url: String) {
    ensureInit(context)
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
      setPackage(context.packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    // Start first: while the panel is visible the app is allowed to start activities.
    launch(intent)
    host?.let { runCatching { it.dismissPanel() } }
  }

  // endregion

  // region JS controller

  fun attach(module: PulpoAssistantModule) {
    attachedModule = WeakReference(module)
    attachedAt = SystemClock.elapsedRealtime()
    lastRevision = -1L
    main.removeCallbacks(bootTimeout)
    model.bootFailed = false
    if (replaySessionStart && sessionActive && queue.none { PanelIntents.typeOf(it) == "session_start" }) {
      queue.addFirst(PanelIntents.sessionStart(sessionSource))
    }
    replaySessionStart = false
    flush()
  }

  fun detach(module: PulpoAssistantModule?) {
    val current = attachedModule?.get()
    if (module != null && current != null && current !== module) return
    attachedModule = null
    if (sessionActive) {
      if (sessionStartDelivered) replaySessionStart = true
      sessionStartDelivered = false
      main.removeCallbacks(bootTimeout)
      main.postDelayed(bootTimeout, BOOT_TIMEOUT_MS)
      ensureHeadlessTask()
    }
  }

  fun setStateJson(json: String) {
    val parsed = AssistantPanelState.parse(json) ?: run {
      Log.w(TAG, "Ignoring malformed panel state")
      return
    }
    setState(parsed)
  }

  fun setState(parsed: AssistantPanelState) {
    if (parsed.revision < lastRevision) return
    lastRevision = parsed.revision
    model.panel = parsed

    if (parsed.draft != null && parsed.revision != lastDraftRevision) {
      lastDraftRevision = parsed.revision
      model.input = TextFieldValue(parsed.draft, TextRange(parsed.draft.length))
    }
    if (parsed.phase == AssistantPanelState.PHASE_SIGNED_OUT && model.listening) {
      stopSpeech()
    }
    parsed.replyRequest?.let { request ->
      if (request.id != handledReplyRequestId && request.id != pendingReplyRequest?.id) pendingReplyRequest = request
    }
    serveReplyRequest()
    if (model.echoes.isNotEmpty()) {
      val now = SystemClock.elapsedRealtime()
      model.echoes = model.echoes.filter { echo ->
        val matched = parsed.turns.count { it.userText.trim() == echo.text } > echo.baseline
        val stale = isAttached && now - maxOf(echo.createdAt, attachedAt) > ECHO_FALLBACK_MS
        !matched && !stale
      }
    }
    persistConfig(parsed.config)
  }

  fun wantsHeadlessTask(): Boolean = sessionActive && !isAttached

  fun onHeadlessTaskFinished() {
    if (wantsHeadlessTask()) ensureHeadlessTask()
  }

  // endregion

  // region Actions (from the Compose UI)

  override fun dismiss() {
    host?.let { runCatching { it.dismissPanel() } }
  }

  override fun updateInput(value: TextFieldValue) {
    if (value.text != model.input.text) {
      if (model.listening) stopSpeech()
      keepAlive()
    }
    model.input = value
  }

  override fun keepAlive() {
    val now = SystemClock.elapsedRealtime()
    if (!sessionActive || now - lastKeepAliveAt < KEEP_ALIVE_INTERVAL_MS) return
    lastKeepAliveAt = now
    enqueue(PanelIntents.keepAlive())
  }

  override fun submitInput() {
    val text = model.input.text.trim()
    if (text.isEmpty()) return
    model.input = TextFieldValue("")
    submit(text, voice = false)
  }

  override fun startListening() = beginListening(requested = false)

  private fun beginListening(requested: Boolean, deferToNextFrame: Boolean = false) {
    val ctx = appContext ?: return
    if (!SpeechSupport.hasMicPermission(ctx)) {
      model.localNotice = PanelNotice(SpeechSupport.MIC_PERMISSION_MESSAGE, PanelNotice.TONE_INFO)
      model.focusInputRequest++
      return
    }
    val recognizer = speech ?: PanelSpeechRecognizer(ctx, this).also { speech = it }
    finishing = false
    main.removeCallbacks(finishFallback)
    model.partialTranscript = ""
    model.level = 0f
    // Media pauses while the user speaks instead of being heard by the recognizer. Taken before the
    // recognizer starts, so a recognizer that takes focus itself stacks on top of it.
    val focus = listeningFocus ?: ListeningAudioFocus(ctx).also { listeningFocus = it }
    focus.acquire()
    if (!recognizer.start(model.panel.config.speechLocale, deferToNextFrame = deferToNextFrame)) {
      focus.release()
      model.listening = false
      model.localNotice = PanelNotice(SpeechSupport.UNAVAILABLE_MESSAGE, PanelNotice.TONE_INFO)
      model.focusInputRequest++
      enqueue(PanelIntents.listeningFailed(SpeechSupport.UNAVAILABLE_MESSAGE))
      return
    }
    model.listening = true
    requestedListening = requested
    model.localNotice = null
    enqueue(PanelIntents.listeningStarted())
  }

  override fun finishListening() {
    if (!model.listening || finishing) return
    finishing = true
    // Stop capturing and send the recognizer's final result, which has the last words that the
    // partial results lag behind; fall back to the last partial if it is slow.
    speech?.stop()
    main.removeCallbacks(finishFallback)
    main.postDelayed(finishFallback, FINISH_FALLBACK_MS)
  }

  override fun cancelListening() {
    stopSpeech()
    model.focusInputRequest++
  }

  override fun sendIntent(json: String) {
    when (PanelIntents.typeOf(json)) {
      "new_chat" -> {
        model.echoes = emptyList()
        model.localNotice = null
        // Messages waiting for a photo belonged to the old conversation.
        heldSubmits.clear()
      }
      // A tap answered the confirmation or spending pause the panel may be listening for.
      "confirm", "cost_limit" -> if (model.listening) stopSpeech()
    }
    enqueue(json)
  }

  override fun pickPhoto() {
    val current = host ?: return
    val ctx = appContext ?: return
    // One photo at a time: a second pick waits until the first one is attached.
    if (pickingPhoto || importingPhoto) return
    stopSpeech()
    pickingPhoto = true
    syncPanelObscured()
    if (!current.startActivityAbovePanel(Intent(ctx, PulpoPhotoPickerActivity::class.java))) {
      pickingPhoto = false
      syncPanelObscured()
      model.localNotice = PanelNotice(PHOTO_PICKER_UNAVAILABLE_MESSAGE, PanelNotice.TONE_INFO)
    }
  }

  /** The picker closed (with or without a choice): show the panel again. */
  fun onPhotoPickerClosed() {
    if (!pickingPhoto) return
    pickingPhoto = false
    syncPanelObscured()
  }

  /** A photo was chosen and is being prepared; [onPhotoImported] follows. */
  fun onPhotoImportStarted() {
    if (sessionActive) importingPhoto = true
  }

  /** The chosen photo was prepared at [path] (a downscaled JPEG in the cache), or failed (null). */
  fun onPhotoImported(path: String?) {
    val wasImporting = importingPhoto
    importingPhoto = false
    if (!sessionActive) {
      path?.let { runCatching { File(it).delete() } }
      return
    }
    if (path == null) {
      model.localNotice = PanelNotice(PHOTO_FAILED_MESSAGE, PanelNotice.TONE_INFO)
    } else {
      model.localNotice = null
      enqueue(PanelIntents.attachPhoto(path))
    }
    if (!wasImporting || heldSubmits.isEmpty()) return
    val held = heldSubmits.toList()
    heldSubmits.clear()
    if (path == null) {
      // The user meant to send these with the photo: give the text back instead of sending without it.
      val text = (held.map { it.first } + model.input.text.trim()).filter { it.isNotEmpty() }.joinToString("\n")
      model.input = TextFieldValue(text, TextRange(text.length))
      return
    }
    // Messages sent while the photo was being prepared go out now, as one message with the photo
    // (the controller takes one send at a time).
    submit(held.joinToString("\n") { it.first }, voice = held.all { it.second }, photoAttached = true)
  }

  override fun openExternalUrl(url: String) {
    val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return
    launch(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    dismiss()
  }

  override fun openAppDirectly() {
    val ctx = appContext ?: return
    val intent = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    launch(intent)
    dismiss()
  }

  // endregion

  // region Speech callbacks

  override fun onSpeechReady() = Unit

  override fun onSpeechLevel(level: Float) {
    model.level = level
  }

  override fun onSpeechPartial(text: String) {
    model.partialTranscript = text
  }

  override fun onSpeechFinal(text: String) {
    val requested = requestedListening
    requestedListening = false
    endListening()
    val trimmed = text.trim()
    if (trimmed.isEmpty()) {
      // Nothing heard after the panel reopened the mic by itself: just go back to idle.
      if (!requested) failListening(SpeechSupport.NO_MATCH_MESSAGE)
    } else {
      submit(trimmed, voice = true)
    }
  }

  override fun onSpeechError(code: Int) {
    val requested = requestedListening
    requestedListening = false
    val heardBeforeTap = if (finishing) model.partialTranscript.trim() else ""
    endListening()
    // The orb was tapped after speaking: a recognizer that fails to finalize still sends what it heard.
    if (heardBeforeTap.isNotEmpty()) {
      submit(heardBeforeTap, voice = true)
      return
    }
    val heardNothing = code == android.speech.SpeechRecognizer.ERROR_NO_MATCH ||
      code == android.speech.SpeechRecognizer.ERROR_SPEECH_TIMEOUT
    if (requested && heardNothing) return
    failListening(SpeechSupport.friendlyMessage(code))
    if (code == android.speech.SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
      model.focusInputRequest++
    }
  }

  // endregion

  // region Internals

  /** Remembers the app context and loads the persisted config. Safe to call repeatedly. */
  fun init(context: Context) = ensureInit(context)

  private fun ensureInit(context: Context) {
    if (appContext == null) appContext = context.applicationContext
    if (persistedConfig == null) {
      persistedConfig = loadConfig(context.applicationContext)
      if (model.panel.revision < 0) model.panel = AssistantPanelState(config = persistedConfig!!)
    }
  }

  private fun resetForNewSession() {
    stopSpeech()
    main.removeCallbacks(delayedAutoListen)
    lastKeepAliveAt = 0L
    pendingReplyRequest = null
    pickingPhoto = false
    externalObscureCount = 0
    importingPhoto = false
    heldSubmits.clear()
    lastRevision = -1L
    lastDraftRevision = Long.MIN_VALUE
    model.panel = AssistantPanelState(config = persistedConfig ?: PanelConfig())
    model.partialTranscript = ""
    model.localNotice = null
    model.bootFailed = false
    model.echoes = emptyList()
    model.input = TextFieldValue("")
    model.focusInputRequest = 0
    model.sessionKey++
  }

  private fun maybeAutoListen() {
    val ctx = appContext ?: return
    val config = model.panel.config
    if (!config.autoListen) {
      model.focusInputRequest++
      return
    }
    if (!SpeechSupport.hasMicPermission(ctx)) {
      model.localNotice = PanelNotice(SpeechSupport.MIC_PERMISSION_MESSAGE, PanelNotice.TONE_INFO)
      model.focusInputRequest++
      return
    }
    val accessibility = ctx.getSystemService(Context.ACCESSIBILITY_SERVICE) as? AccessibilityManager
    if (accessibility?.isTouchExplorationEnabled == true) {
      // TalkBack announces the panel as it opens; recording that would put its words in the query.
      main.removeCallbacks(delayedAutoListen)
      main.postDelayed(delayedAutoListen, SCREEN_READER_LISTEN_DELAY_MS)
      return
    }
    // Wait one looper turn so VoiceInteractionSession.doShow() finishes showing the window
    // before binding the speech recognition service.
    beginListening(requested = false, deferToNextFrame = true)
  }

  private fun submit(text: String, voice: Boolean, photoAttached: Boolean = false) {
    if (importingPhoto) {
      heldSubmits += text to voice
      return
    }
    model.localNotice = null
    // A spoken answer to a confirmation or spending-pause card ("yes") is a decision, not a new
    // message: no echo.
    val last = model.panel.turns.lastOrNull()
    val answersConfirmation = voice && (last?.confirmation != null || last?.costLimit != null)
    if (!answersConfirmation) {
      val baseline = model.panel.turns.count { it.userText.trim() == text }
      model.echoes = model.echoes + PendingEcho(
        text = text,
        withScreen = model.panel.screenContext.available && model.panel.screenContext.included,
        withPhoto = photoAttached || model.panel.photo != null,
        baseline = baseline,
        createdAt = SystemClock.elapsedRealtime(),
      )
    }
    enqueue(PanelIntents.submit(text, voice))
  }

  /**
   * Acts on the latest `replyRequest` once read-aloud has ended: reopens the mic (or focuses the
   * input), unless the user is already listening or typing, or the panel can't take input.
   */
  private fun serveReplyRequest() {
    val request = pendingReplyRequest ?: return
    if (model.panel.speaking) return
    pendingReplyRequest = null
    handledReplyRequestId = request.id
    if (!sessionActive || host == null || keepAliveInBackground || model.bootFailed) return
    if (model.panel.phase == AssistantPanelState.PHASE_SIGNED_OUT) return
    if (model.listening || model.input.text.isNotBlank()) return
    val ctx = appContext ?: return
    if (request.mode == PanelReplyRequest.MODE_KEYBOARD || !SpeechSupport.hasMicPermission(ctx)) {
      model.focusInputRequest++
      return
    }
    beginListening(requested = true)
  }

  private fun failListening(message: String) {
    model.localNotice = PanelNotice(message, PanelNotice.TONE_INFO)
    enqueue(PanelIntents.listeningFailed(message))
  }

  private fun stopSpeech() {
    speech?.destroy()
    requestedListening = false
    endListening()
  }

  private fun endListening() {
    model.listening = false
    model.level = 0f
    finishing = false
    main.removeCallbacks(finishFallback)
    listeningFocus?.release()
  }

  private fun ensureHeadlessTask() {
    val ctx = appContext ?: return
    val started = AssistantHeadlessTask.ensureRunning(ctx, sessionSource)
    if (!started) {
      main.removeCallbacks(bootTimeout)
      main.post(bootTimeout)
    }
  }

  private fun enqueue(json: String) {
    queue.addLast(json)
    while (queue.size > MAX_QUEUE) queue.removeFirst()
    flush()
  }

  private fun flush() {
    if (holdDelivery) return
    val module = attachedModule?.get() ?: return
    while (queue.isNotEmpty()) {
      val next = queue.removeFirst()
      when (PanelIntents.typeOf(next)) {
        "session_start" -> sessionStartDelivered = true
        "session_end" -> sessionStartDelivered = false
      }
      module.emitPanelIntent(next)
    }
  }

  private fun launch(intent: Intent) {
    val ctx = host?.hostContext ?: appContext ?: return
    runCatching { ctx.startActivity(intent) }.onFailure {
      Log.w(TAG, "Failed to start ${intent.data ?: intent.component}", it)
      if (ctx !== appContext) runCatching { appContext?.startActivity(intent) }
    }
  }

  private fun loadConfig(context: Context): PanelConfig {
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    return PanelConfig(
      autoListen = prefs.getBoolean("autoListen", true),
      speechLocale = prefs.getString("speechLocale", null),
      theme = prefs.getString("theme", PanelConfig.THEME_SYSTEM) ?: PanelConfig.THEME_SYSTEM,
    )
  }

  private fun persistConfig(config: PanelConfig) {
    if (config == persistedConfig) return
    persistedConfig = config
    val ctx = appContext ?: return
    ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
      .putBoolean("autoListen", config.autoListen)
      .putString("speechLocale", config.speechLocale)
      .putString("theme", config.theme)
      .apply()
  }

  // endregion
}
