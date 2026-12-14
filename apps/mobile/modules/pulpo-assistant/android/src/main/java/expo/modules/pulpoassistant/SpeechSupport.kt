package expo.modules.pulpoassistant

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.content.ContextCompat
import java.util.Locale

/** Shared Android `SpeechRecognizer` helpers used by the JS-facing API and the native panel. */
internal object SpeechSupport {
  /** `SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED` / `ERROR_LANGUAGE_UNAVAILABLE` (API 31). */
  private const val ERROR_LANGUAGE_NOT_SUPPORTED = 12
  private const val ERROR_LANGUAGE_UNAVAILABLE = 13

  fun hasMicPermission(context: Context): Boolean =
    ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

  /** Packages whose recognizers are preferred when the configured default is Pulpo itself. */
  private val PREFERRED_RECOGNIZER_PACKAGES = listOf(
    "com.google.android.googlequicksearchbox",
    "com.google.android.as",
    "com.google.android.tts",
  )

  /** Hidden but `@Readable` Settings.Secure key holding the device's default recognizer. */
  private const val VOICE_RECOGNITION_SERVICE_SETTING = "voice_recognition_service"

  /**
   * Creates the best available recognizer: on-device (private, fast) on API 31+ when available,
   * otherwise the device's real recognition service. Must be called on the main thread.
   * Returns the recognizer and whether it is the on-device one.
   */
  fun createBest(context: Context, preferOnDevice: Boolean = true): Pair<SpeechRecognizer, Boolean>? {
    if (preferOnDevice &&
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
      SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
    ) {
      val onDevice = runCatching { SpeechRecognizer.createOnDeviceSpeechRecognizer(context) }.getOrNull()
      if (onDevice != null) return onDevice to true
    }
    val component = systemRecognizerComponent(context) ?: return null
    val standard = runCatching { SpeechRecognizer.createSpeechRecognizer(context, component) }.getOrNull()
    return standard?.let { it to false }
  }

  /**
   * The installed recognition service to use instead of the implicit default, which becomes
   * [PulpoRecognitionService] once Pulpo is the default assistant on some devices. Prefers the
   * configured default when it isn't Pulpo, then Google's recognizers, then system apps.
   */
  fun systemRecognizerComponent(context: Context): ComponentName? {
    val services = runCatching {
      context.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0)
    }.getOrNull().orEmpty()
      .mapNotNull { it.serviceInfo }
      .filter { it.packageName != context.packageName && it.exported }
    if (services.isEmpty()) return null
    val components = services.map { ComponentName(it.packageName, it.name) }
    val configured = runCatching {
      Settings.Secure.getString(context.contentResolver, VOICE_RECOGNITION_SERVICE_SETTING)
    }.getOrNull()?.let(ComponentName::unflattenFromString)
    if (configured != null && configured in components) return configured
    PREFERRED_RECOGNIZER_PACKAGES.forEach { pkg ->
      components.firstOrNull { it.packageName == pkg }?.let { return it }
    }
    val systemService = services.firstOrNull {
      (it.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0
    }
    return systemService?.let { ComponentName(it.packageName, it.name) } ?: components.first()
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

  /** Technical message used by the legacy JS `onSpeechError` event. */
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
}

/**
 * Small main-thread wrapper around one `SpeechRecognizer` session for the native panel.
 * Retries once with the standard recognizer when the on-device one lacks the requested language.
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

  private var recognizer: SpeechRecognizer? = null
  private var generation = 0
  private var lastPartial = ""

  val isActive: Boolean get() = recognizer != null

  /** Returns false when no recognizer is available on this device. */
  fun start(locale: String?, preferOnDevice: Boolean = true): Boolean {
    destroy()
    val (created, onDevice) = SpeechSupport.createBest(context, preferOnDevice) ?: return false
    val myGeneration = ++generation
    recognizer = created
    lastPartial = ""
    created.setRecognitionListener(object : RecognitionListener {
      private fun current() = myGeneration == generation && recognizer === created

      override fun onReadyForSpeech(params: Bundle?) {
        if (current()) callbacks.onSpeechReady()
      }

      override fun onBeginningOfSpeech() = Unit

      override fun onRmsChanged(rmsdB: Float) {
        if (!current()) return
        // RMS is roughly -2..10 dB on most devices; normalize to 0..1 for the level ring.
        callbacks.onSpeechLevel(((rmsdB + 2f) / 12f).coerceIn(0f, 1f))
      }

      override fun onBufferReceived(buffer: ByteArray?) = Unit
      override fun onEndOfSpeech() = Unit

      override fun onError(error: Int) {
        if (!current()) return
        if (onDevice && SpeechSupport.isLanguageError(error)) {
          // The on-device model doesn't have this language; fall back to the system recognizer.
          if (start(locale, preferOnDevice = false)) return
        }
        val partial = lastPartial
        destroy()
        if (partial.isNotBlank() && (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT)) {
          callbacks.onSpeechFinal(partial)
        } else {
          callbacks.onSpeechError(error)
        }
      }

      override fun onResults(results: Bundle?) {
        if (!current()) return
        val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
        val finalText = text.ifBlank { lastPartial }
        destroy()
        callbacks.onSpeechFinal(finalText)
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
    }.getOrElse {
      destroy()
      false
    }
  }

  /** Stop capturing audio; the recognizer still delivers final results. */
  fun stop() {
    runCatching { recognizer?.stopListening() }
  }

  /** Cancel and release; no further callbacks are delivered. */
  fun destroy() {
    val existing = recognizer ?: return
    recognizer = null
    generation++
    runCatching { existing.cancel() }
    runCatching { existing.destroy() }
  }
}
