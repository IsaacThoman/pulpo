package expo.modules.pulpoassistant

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.util.Log
import androidx.core.content.ContextCompat
import java.util.Locale

internal enum class SpeechMode {
  ON_DEVICE,
  SYSTEM,
}

internal data class SpeechRetryStep(
  val mode: SpeechMode,
  val delayMs: Long,
)

internal data class RecognizerCandidate(
  val packageName: String,
  val className: String,
  val isSystem: Boolean,
)

/** Shared Android `SpeechRecognizer` helpers used by the JS-facing API and the native panel. */
internal object SpeechSupport {
  private const val TAG = "PulpoAssistant"

  /** `SpeechRecognizer.ERROR_TOO_MANY_REQUESTS` / `ERROR_SERVER_DISCONNECTED` (API 31). */
  internal const val ERROR_TOO_MANY_REQUESTS = 10
  internal const val ERROR_SERVER_DISCONNECTED = 11
  /** `SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED` / `ERROR_LANGUAGE_UNAVAILABLE` (API 31). */
  internal const val ERROR_LANGUAGE_NOT_SUPPORTED = 12
  internal const val ERROR_LANGUAGE_UNAVAILABLE = 13

  /** Settle time after tearing down a recognizer so binder unbind doesn't race the next bind. */
  internal const val RETRY_DELAY_MS = 200L
  internal const val RECREATE_SETTLE_MS = 150L
  internal const val MAX_RECOVERY_ATTEMPTS = 2

  /**
   * Android System Intelligence's recognition service is intended for on-device recognition and
   * often fails with `ERROR_CLIENT` when bound directly via `createSpeechRecognizer(ctx, component)`.
   */
  internal const val ON_DEVICE_INTELLIGENCE_PACKAGE = "com.google.android.as"

  fun hasMicPermission(context: Context): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

  /** Packages whose recognizers are preferred when the configured default is Pulpo itself. */
  private val PREFERRED_RECOGNIZER_PACKAGES = listOf(
    "com.google.android.tts",
    "com.google.android.googlequicksearchbox",
    ON_DEVICE_INTELLIGENCE_PACKAGE,
  )

  /** Hidden but `@Readable` Settings.Secure key holding the device's default recognizer. */
  private const val VOICE_RECOGNITION_SERVICE_SETTING = "voice_recognition_service"

  fun isOnDeviceAvailable(context: Context): Boolean =
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
      runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }.getOrDefault(false)

  /**
   * Creates the best available recognizer: on-device (private, fast) on API 31+ when available,
   * otherwise the device's real recognition service. Must be called on the main thread.
   * Returns the recognizer and whether it is the on-device one.
   */
  fun createBest(context: Context, preferOnDevice: Boolean = true): Pair<SpeechRecognizer, Boolean>? {
    if (preferOnDevice && isOnDeviceAvailable(context)) {
      val onDevice = createForMode(context, SpeechMode.ON_DEVICE)
      if (onDevice != null) return onDevice.first to true
    }
    val standard = createForMode(context, SpeechMode.SYSTEM) ?: return null
    return standard.first to false
  }

  /**
   * Creates a recognizer for the requested [mode]. Must be called on the main thread.
   * Returns the recognizer and the explicit component (null for on-device).
   */
  fun createForMode(
    context: Context,
    mode: SpeechMode,
    preferNonIntelligence: Boolean = false,
  ): Pair<SpeechRecognizer, ComponentName?>? {
    if (mode == SpeechMode.ON_DEVICE) {
      if (!isOnDeviceAvailable(context)) return null
      val onDevice = runCatching { SpeechRecognizer.createOnDeviceSpeechRecognizer(context) }.getOrNull()
      return onDevice?.let { it to null }
    }
    val component = systemRecognizerComponent(context, preferNonIntelligence = preferNonIntelligence) ?: return null
    val standard = runCatching { SpeechRecognizer.createSpeechRecognizer(context, component) }.getOrNull()
    return standard?.let { it to component }
  }

  /**
   * The installed recognition service to use instead of the implicit default, which becomes
   * [PulpoRecognitionService] once Pulpo is the default assistant on some devices. Prefers the
   * configured default when it isn't Pulpo, then Google's recognizers, then system apps.
   */
  fun systemRecognizerComponent(
    context: Context,
    preferNonIntelligence: Boolean = false,
  ): ComponentName? {
    val services = runCatching {
      context.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0)
    }.getOrNull().orEmpty()
      .mapNotNull { it.serviceInfo }
      .filter { it.packageName != context.packageName && it.exported }
    if (services.isEmpty()) return null
    val candidates = services.map {
      RecognizerCandidate(
        packageName = it.packageName,
        className = it.name,
        isSystem = (it.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0,
      )
    }
    val configured = runCatching {
      Settings.Secure.getString(context.contentResolver, VOICE_RECOGNITION_SERVICE_SETTING)
    }.getOrNull()?.let(ComponentName::unflattenFromString)
    val selected = selectSystemRecognizer(
      candidates = candidates,
      configuredPackage = configured?.packageName,
      configuredClass = configured?.className,
      preferNonIntelligence = preferNonIntelligence,
    ) ?: return null
    return ComponentName(selected.packageName, selected.className)
  }

  /** Pure ranking logic for [systemRecognizerComponent], separated for JVM unit testing. */
  internal fun selectSystemRecognizer(
    candidates: List<RecognizerCandidate>,
    configuredPackage: String?,
    configuredClass: String?,
    preferNonIntelligence: Boolean = false,
  ): RecognizerCandidate? {
    if (candidates.isEmpty()) return null
    val pool = if (preferNonIntelligence) {
      candidates.filter { it.packageName != ON_DEVICE_INTELLIGENCE_PACKAGE }.ifEmpty { candidates }
    } else {
      candidates
    }
    if (configuredPackage != null && configuredClass != null) {
      pool.firstOrNull { it.packageName == configuredPackage && it.className == configuredClass }?.let { return it }
    }
    PREFERRED_RECOGNIZER_PACKAGES.forEach { pkg ->
      pool.firstOrNull { it.packageName == pkg }?.let { return it }
    }
    return pool.firstOrNull { it.isSystem } ?: pool.first()
  }

  fun recognizerIntent(context: Context, locale: String?): Intent {
    val languageTag = locale?.takeIf { it.isNotBlank() } ?: Locale.getDefault().toLanguageTag()
    return Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
      putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      putExtra(RecognizerIntent.EXTRA_LANGUAGE, languageTag)
      putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
      putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
    }
  }

  fun isLanguageError(code: Int): Boolean =
    code == ERROR_LANGUAGE_NOT_SUPPORTED || code == ERROR_LANGUAGE_UNAVAILABLE

  /**
   * Transient IPC / binder / service-startup errors that commonly happen when a remote on-device
   * recognition service was cold-killed in the background or an unbind races with the next bind.
   */
  fun isTransientError(code: Int): Boolean =
    code == SpeechRecognizer.ERROR_CLIENT ||
      code == ERROR_TOO_MANY_REQUESTS ||
      code == ERROR_SERVER_DISCONNECTED

  /**
   * Chooses the next automatic recovery step when a recognizer fails before any speech was heard,
   * or null when the error should be surfaced to the user.
   */
  internal fun nextRecoveryStep(
    currentMode: SpeechMode,
    error: Int,
    hasSystemRecognizer: Boolean,
    recoveryAttemptsUsed: Int,
    onDeviceRetried: Boolean,
    systemTried: Boolean,
    systemRetried: Boolean,
  ): SpeechRetryStep? {
    if (recoveryAttemptsUsed >= MAX_RECOVERY_ATTEMPTS) return null
    if (!isLanguageError(error) && !isTransientError(error)) return null
    return when (currentMode) {
      SpeechMode.ON_DEVICE -> when {
        isLanguageError(error) ->
          if (hasSystemRecognizer && !systemTried) SpeechRetryStep(SpeechMode.SYSTEM, RETRY_DELAY_MS) else null
        error == ERROR_SERVER_DISCONNECTED -> when {
          // A cold-killed on-device service often reconnects cleanly on a second bind.
          !onDeviceRetried -> SpeechRetryStep(SpeechMode.ON_DEVICE, RETRY_DELAY_MS)
          hasSystemRecognizer && !systemTried -> SpeechRetryStep(SpeechMode.SYSTEM, RETRY_DELAY_MS)
          else -> null
        }
        // ERROR_CLIENT / ERROR_TOO_MANY_REQUESTS: prefer switching to the standard recognizer
        // after a brief settle delay; retry on-device once if no separate system recognizer exists.
        hasSystemRecognizer && !systemTried -> SpeechRetryStep(SpeechMode.SYSTEM, RETRY_DELAY_MS)
        !onDeviceRetried -> SpeechRetryStep(SpeechMode.ON_DEVICE, RETRY_DELAY_MS)
        else -> null
      }
      SpeechMode.SYSTEM ->
        if (isTransientError(error) && !systemRetried) SpeechRetryStep(SpeechMode.SYSTEM, RETRY_DELAY_MS) else null
    }
  }

  /** Technical message used by logs and the legacy JS `onSpeechError` event. */
  fun technicalMessage(code: Int): String = when (code) {
    SpeechRecognizer.ERROR_AUDIO -> "Audio recording error."
    SpeechRecognizer.ERROR_CLIENT -> "Speech recognition client error."
    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Microphone permission is required."
    SpeechRecognizer.ERROR_NETWORK -> "Network error during speech recognition."
    SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Speech recognition network timeout."
    SpeechRecognizer.ERROR_NO_MATCH -> "No speech recognized."
    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "Speech recognizer is busy."
    SpeechRecognizer.ERROR_SERVER -> "Speech recognition server error."
    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "No speech input detected."
    ERROR_TOO_MANY_REQUESTS -> "Too many speech recognition requests."
    ERROR_SERVER_DISCONNECTED -> "Speech recognition service disconnected."
    ERROR_LANGUAGE_NOT_SUPPORTED -> "Speech recognition language is not supported."
    ERROR_LANGUAGE_UNAVAILABLE -> "Speech recognition language is unavailable."
    else -> "Speech recognition failed (code $code)."
  }

  /** User-facing message shown in the assistant panel. */
  fun friendlyMessage(code: Int): String = when (code) {
    SpeechRecognizer.ERROR_NO_MATCH,
    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> NO_MATCH_MESSAGE
    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> MIC_PERMISSION_MESSAGE
    SpeechRecognizer.ERROR_NETWORK,
    SpeechRecognizer.ERROR_NETWORK_TIMEOUT,
    SpeechRecognizer.ERROR_SERVER -> "Speech recognition needs a connection right now. Try typing instead."
    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "The microphone is busy. Try again in a moment."
    SpeechRecognizer.ERROR_AUDIO -> "Couldn't use the microphone. Try again or type instead."
    ERROR_LANGUAGE_NOT_SUPPORTED,
    ERROR_LANGUAGE_UNAVAILABLE -> "Speech isn't available for this language yet. Try typing instead."
    else -> "Couldn't listen just now. Tap the mic to try again."
  }

  const val NO_MATCH_MESSAGE = "Didn't catch that. Tap the mic to try again."
  const val MIC_PERMISSION_MESSAGE = "Allow microphone access in Pulpo to talk to it."
  const val UNAVAILABLE_MESSAGE = "Speech recognition isn't available on this device. Try typing instead."

  internal fun logWarn(message: String, cause: Throwable? = null) {
    if (cause != null) Log.w(TAG, message, cause) else Log.w(TAG, message)
  }

  internal fun logInfo(message: String) {
    Log.i(TAG, message)
  }
}

/**
 * Small main-thread wrapper around one `SpeechRecognizer` session for the native panel.
 * Automatically recovers from transient remote service disconnects / client startup races and
 * falls back from the on-device recognizer to the system recognizer when needed.
 * Callbacks from a recognizer that was cancelled or replaced are ignored.
 */
internal class PanelSpeechRecognizer(
  private val context: Context,
  private val callbacks: Callbacks,
) {
  interface Callbacks {
    fun onSpeechReady()
    fun onSpeechLevel(level: Float)
    fun onSpeechPartial(text: String)
    fun onSpeechFinal(text: String)
    fun onSpeechError(code: Int)
  }

  private val main = Handler(Looper.getMainLooper())
  private var recognizer: SpeechRecognizer? = null
  private var pendingStart: Runnable? = null
  private var sessionGeneration = 0
  private var recognizerGeneration = 0
  private var lastPartial = ""
  private var speechBegun = false
  private var stopping = false
  private var active = false
  private var inStart = false
  private var lastDestroyedAt = 0L

  // Per-session recovery state, reset on every public start().
  private var recoveryAttemptsUsed = 0
  private var onDeviceRetried = false
  private var systemTried = false
  private var systemRetried = false
  private var startedWithOnDevice = false

  val isActive: Boolean get() = active

  /**
   * Starts listening. Returns false when no recognizer is available on this device.
   * When [deferToNextFrame] is true (e.g. during `VoiceInteractionSession.onShow`), binding is
   * posted to the next main-looper turn so the assistant window finishes showing first.
   */
  fun start(locale: String?, preferOnDevice: Boolean = true, deferToNextFrame: Boolean = false): Boolean {
    destroy()
    val useOnDevice = preferOnDevice && SpeechSupport.isOnDeviceAvailable(context)
    val initialMode = when {
      useOnDevice -> SpeechMode.ON_DEVICE
      SpeechSupport.systemRecognizerComponent(context) != null -> SpeechMode.SYSTEM
      else -> return false
    }

    val mySession = ++sessionGeneration
    active = true
    stopping = false
    speechBegun = false
    lastPartial = ""
    recoveryAttemptsUsed = 0
    onDeviceRetried = false
    systemTried = initialMode == SpeechMode.SYSTEM
    systemRetried = false
    startedWithOnDevice = initialMode == SpeechMode.ON_DEVICE

    val sinceDestroy = if (lastDestroyedAt == 0L) Long.MAX_VALUE else SystemClock.elapsedRealtime() - lastDestroyedAt
    val settleDelay = (SpeechSupport.RECREATE_SETTLE_MS - sinceDestroy).coerceAtLeast(0L)
    if (settleDelay > 0L || deferToNextFrame) {
      scheduleLaunch(mySession, locale, initialMode, settleDelay)
      return true
    }
    inStart = true
    return try {
      launchAttempt(mySession, locale, initialMode, suppressTerminalCallback = true)
    } finally {
      inStart = false
    }
  }

  /** Stop capturing audio; the recognizer still delivers final results. */
  fun stop() {
    stopping = true
    if (pendingStart != null && recognizer == null) {
      // The user tapped to finish during the brief settle/retry gap before audio capture began.
      destroy()
      callbacks.onSpeechError(SpeechRecognizer.ERROR_NO_MATCH)
      return
    }
    runCatching { recognizer?.stopListening() }
  }

  /** Cancel and release; no further callbacks are delivered. */
  fun destroy() {
    active = false
    stopping = false
    speechBegun = false
    sessionGeneration++
    cancelPendingStart()
    releaseRecognizer()
  }

  private fun scheduleLaunch(session: Int, locale: String?, mode: SpeechMode, delayMs: Long) {
    cancelPendingStart()
    val runnable = Runnable {
      pendingStart = null
      if (session != sessionGeneration || !active || stopping) return@Runnable
      launchAttempt(session, locale, mode, suppressTerminalCallback = false)
    }
    pendingStart = runnable
    if (delayMs > 0L) main.postDelayed(runnable, delayMs) else main.post(runnable)
  }

  /**
   * Creates a recognizer for [mode] and starts listening. Returns false only when
   * [suppressTerminalCallback] is true and this attempt failed with no recovery scheduled.
   */
  private fun launchAttempt(
    session: Int,
    locale: String?,
    mode: SpeechMode,
    suppressTerminalCallback: Boolean,
  ): Boolean {
    releaseRecognizer()
    val preferNonIntelligence = mode == SpeechMode.SYSTEM && startedWithOnDevice
    val pair = SpeechSupport.createForMode(context, mode, preferNonIntelligence = preferNonIntelligence)
    if (pair == null) {
      SpeechSupport.logWarn("SpeechRecognizer creation returned null for mode=$mode")
      return handleFailure(
        session = session,
        locale = locale,
        mode = mode,
        component = null,
        error = SpeechRecognizer.ERROR_CLIENT,
        suppressTerminalCallback = suppressTerminalCallback,
      )
    }
    val (created, component) = pair
    val myRecognizer = ++recognizerGeneration
    recognizer = created
    created.setRecognitionListener(object : RecognitionListener {
      private fun current() =
        session == sessionGeneration && myRecognizer == recognizerGeneration && recognizer === created

      override fun onReadyForSpeech(params: Bundle?) {
        if (current()) callbacks.onSpeechReady()
      }

      override fun onBeginningOfSpeech() {
        if (current()) speechBegun = true
      }

      override fun onRmsChanged(rmsdB: Float) {
        if (!current()) return
        // RMS is roughly -2..10 dB on most devices; normalize to 0..1 for the level ring.
        callbacks.onSpeechLevel(((rmsdB + 2f) / 12f).coerceIn(0f, 1f))
      }

      override fun onBufferReceived(buffer: ByteArray?) = Unit
      override fun onEndOfSpeech() = Unit

      override fun onError(error: Int) {
        if (!current()) return
        val deliver = {
          if (current()) {
            SpeechSupport.logWarn(
              "SpeechRecognizer error=$error (${SpeechSupport.technicalMessage(error)}) " +
                "mode=$mode component=${component?.flattenToShortString()} " +
                "speechBegun=$speechBegun partialLen=${lastPartial.length} stopping=$stopping",
            )
            handleFailure(session, locale, mode, component, error, suppressTerminalCallback = false)
          }
        }
        // Guard against OEM recognizers firing onError synchronously inside startListening().
        if (inStart) main.post(deliver) else deliver()
      }

      override fun onResults(results: Bundle?) {
        if (!current()) return
        val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
        val deliver = {
          if (current()) {
            val finalText = text.ifBlank { lastPartial }
            destroy()
            callbacks.onSpeechFinal(finalText)
          }
        }
        if (inStart) main.post(deliver) else deliver()
      }

      override fun onPartialResults(partialResults: Bundle?) {
        if (!current()) return
        val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
        if (text.isNotEmpty()) {
          lastPartial = text
          callbacks.onSpeechPartial(text)
        }
      }

      override fun onEvent(eventType: Int, params: Bundle?) = Unit
    })
    return runCatching {
      created.startListening(SpeechSupport.recognizerIntent(context, locale))
      true
    }.getOrElse { cause ->
      SpeechSupport.logWarn(
        "SpeechRecognizer.startListening threw for mode=$mode component=${component?.flattenToShortString()}",
        cause,
      )
      handleFailure(
        session = session,
        locale = locale,
        mode = mode,
        component = component,
        error = SpeechRecognizer.ERROR_CLIENT,
        suppressTerminalCallback = suppressTerminalCallback,
      )
    }
  }

  /** Returns true if a recovery attempt was scheduled, false if the session terminated. */
  private fun handleFailure(
    session: Int,
    locale: String?,
    mode: SpeechMode,
    component: ComponentName?,
    error: Int,
    suppressTerminalCallback: Boolean,
  ): Boolean {
    if (session != sessionGeneration || !active) return false
    val partial = lastPartial
    if (!stopping && !speechBegun && partial.isBlank()) {
      val hasSystem = SpeechSupport.systemRecognizerComponent(
        context,
        preferNonIntelligence = startedWithOnDevice,
      ) != null
      val step = SpeechSupport.nextRecoveryStep(
        currentMode = mode,
        error = error,
        hasSystemRecognizer = hasSystem,
        recoveryAttemptsUsed = recoveryAttemptsUsed,
        onDeviceRetried = onDeviceRetried,
        systemTried = systemTried,
        systemRetried = systemRetried,
      )
      if (step != null) {
        recoveryAttemptsUsed++
        when (step.mode) {
          SpeechMode.ON_DEVICE -> onDeviceRetried = true
          SpeechMode.SYSTEM -> {
            if (systemTried) systemRetried = true else systemTried = true
          }
        }
        SpeechSupport.logInfo(
          "Recovering speech recognition: mode=$mode (${component?.flattenToShortString()}) " +
            "-> ${step.mode} in ${step.delayMs}ms after error=$error",
        )
        releaseRecognizer()
        scheduleLaunch(session, locale, step.mode, step.delayMs)
        return true
      }
    }
    destroy()
    if (!suppressTerminalCallback) {
      if (partial.isNotBlank() && (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT)) {
        callbacks.onSpeechFinal(partial)
      } else {
        callbacks.onSpeechError(error)
      }
    }
    return false
  }

  private fun cancelPendingStart() {
    val pending = pendingStart ?: return
    pendingStart = null
    main.removeCallbacks(pending)
  }

  private fun releaseRecognizer() {
    val existing = recognizer ?: return
    recognizer = null
    recognizerGeneration++
    lastDestroyedAt = SystemClock.elapsedRealtime()
    runCatching { existing.cancel() }
    runCatching { existing.destroy() }
  }
}
