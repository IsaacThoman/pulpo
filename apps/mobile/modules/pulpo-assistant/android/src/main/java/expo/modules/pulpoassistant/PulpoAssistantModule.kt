package expo.modules.pulpoassistant

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.service.voice.VoiceInteractionService
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class PulpoAssistantModule : Module() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var speechRecognizer: SpeechRecognizer? = null

  private val reactContext: Context
    get() = appContext.reactContext
      ?: throw IllegalStateException("React context is not available.")

  override fun definition() = ModuleDefinition {
    Name("PulpoAssistant")

    Events(
      "onSpeechPartial",
      "onSpeechResult",
      "onSpeechError",
      "onSpeechEnd",
      "onAssistInvoked",
    )

    OnCreate {
      currentRef = WeakReference(this@PulpoAssistantModule)
    }

    OnDestroy {
      destroyRecognizerOnMain()
      if (currentRef?.get() === this@PulpoAssistantModule) {
        currentRef = null
      }
    }

    AsyncFunction("isDefaultAssistant") {
      checkIsDefaultAssistant()
    }

    AsyncFunction("openDefaultAssistantSettings") {
      openAssistantSettings()
    }

    AsyncFunction("getPendingAssistContext") {
      AssistContextStore.get()?.toMap()
    }

    AsyncFunction("clearPendingAssistContext") {
      AssistContextStore.clear()
    }

    AsyncFunction("startNativeSpeechRecognition") { locale: String? ->
      startSpeechRecognition(locale)
    }

    AsyncFunction("stopNativeSpeechRecognition") {
      stopSpeechRecognition()
    }

    AsyncFunction("dismissAssistantOverlay") {
      dismissOverlay()
    }
  }

  private fun checkIsDefaultAssistant(): Boolean {
    val ctx = appContext.reactContext ?: return false
    val serviceComponent = ComponentName(ctx, PulpoVoiceInteractionService::class.java)
    val isActive = runCatching {
      VoiceInteractionService.isActiveService(ctx, serviceComponent)
    }.getOrDefault(false)
    if (isActive) return true

    val assistantSetting = runCatching {
      Settings.Secure.getString(ctx.contentResolver, "assistant")
    }.getOrNull().orEmpty()
    if (assistantSetting.contains(ctx.packageName)) return true

    val voiceInteractionSetting = runCatching {
      Settings.Secure.getString(ctx.contentResolver, "voice_interaction_service")
    }.getOrNull().orEmpty()
    return voiceInteractionSetting.contains(ctx.packageName)
  }

  private fun openAssistantSettings() {
    val ctx = reactContext
    val candidates = listOf(
      Intent(Settings.ACTION_VOICE_INPUT_SETTINGS),
      Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS),
      Intent(Settings.ACTION_SETTINGS),
    )
    for (intent in candidates) {
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      val opened = runCatching {
        ctx.startActivity(intent)
        true
      }.getOrDefault(false)
      if (opened) return
    }
  }

  private fun startSpeechRecognition(locale: String?): Boolean {
    val ctx = appContext.reactContext ?: return false
    val hasAudioPermission = ContextCompat.checkSelfPermission(
      ctx,
      Manifest.permission.RECORD_AUDIO,
    ) == PackageManager.PERMISSION_GRANTED
    if (!hasAudioPermission) {
      emitEvent(
        "onSpeechError",
        mapOf("code" to SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS, "message" to "Microphone permission is required."),
      )
      return false
    }

    val started = AtomicBoolean(false)
    val latch = CountDownLatch(1)

    mainHandler.post {
      try {
        destroyRecognizerLocked()
        val recognizer = createBestSpeechRecognizer(ctx)
        if (recognizer == null) {
          emitEvent(
            "onSpeechError",
            mapOf("code" to SpeechRecognizer.ERROR_CLIENT, "message" to "Speech recognition is not available on this device."),
          )
          return@post
        }

        speechRecognizer = recognizer
        recognizer.setRecognitionListener(object : RecognitionListener {
          override fun onReadyForSpeech(params: Bundle?) = Unit
          override fun onBeginningOfSpeech() = Unit
          override fun onRmsChanged(rmsdB: Float) = Unit
          override fun onBufferReceived(buffer: ByteArray?) = Unit

          override fun onEndOfSpeech() {
            emitEvent("onSpeechEnd", emptyMap())
          }

          override fun onError(error: Int) {
            emitEvent(
              "onSpeechError",
              mapOf("code" to error, "message" to speechErrorMessage(error)),
            )
            emitEvent("onSpeechEnd", emptyMap())
          }

          override fun onResults(results: Bundle?) {
            val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
            val text = matches?.firstOrNull().orEmpty()
            emitEvent("onSpeechResult", mapOf("text" to text, "isFinal" to true))
            emitEvent("onSpeechEnd", emptyMap())
          }

          override fun onPartialResults(partialResults: Bundle?) {
            val matches = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
            val text = matches?.firstOrNull().orEmpty()
            if (text.isNotEmpty()) {
              emitEvent("onSpeechPartial", mapOf("text" to text))
            }
          }

          override fun onEvent(eventType: Int, params: Bundle?) = Unit
        })

        val languageTag = locale?.takeIf { it.isNotBlank() } ?: Locale.getDefault().toLanguageTag()
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
          putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
          putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
          putExtra(RecognizerIntent.EXTRA_LANGUAGE, languageTag)
          putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
          putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.packageName)
        }
        recognizer.startListening(intent)
        started.set(true)
      } catch (t: Throwable) {
        emitEvent(
          "onSpeechError",
          mapOf("code" to SpeechRecognizer.ERROR_CLIENT, "message" to (t.message ?: "Failed to start speech recognition.")),
        )
      } finally {
        latch.countDown()
      }
    }

    latch.await(3, TimeUnit.SECONDS)
    return started.get()
  }

  private fun stopSpeechRecognition() {
    mainHandler.post {
      runCatching { speechRecognizer?.stopListening() }
      destroyRecognizerLocked()
    }
  }

  private fun dismissOverlay() {
    mainHandler.post {
      runCatching { appContext.currentActivity?.moveTaskToBack(true) }
    }
  }

  private fun destroyRecognizerOnMain() {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      destroyRecognizerLocked()
    } else {
      mainHandler.post { destroyRecognizerLocked() }
    }
  }

  private fun destroyRecognizerLocked() {
    val existing = speechRecognizer ?: return
    speechRecognizer = null
    runCatching { existing.cancel() }
    runCatching { existing.destroy() }
  }

  private fun createBestSpeechRecognizer(context: Context): SpeechRecognizer? {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
      SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
    ) {
      val onDevice = runCatching { SpeechRecognizer.createOnDeviceSpeechRecognizer(context) }.getOrNull()
      if (onDevice != null) return onDevice
    }
    if (SpeechRecognizer.isRecognitionAvailable(context)) {
      return runCatching { SpeechRecognizer.createSpeechRecognizer(context) }.getOrNull()
    }
    return null
  }

  private fun emitEvent(name: String, body: Map<String, Any?>) {
    runCatching { sendEvent(name, body) }
  }

  private fun speechErrorMessage(code: Int): String = when (code) {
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

  companion object {
    @Volatile
    private var currentRef: WeakReference<PulpoAssistantModule>? = null

    fun notifyAssistInvoked(source: String) {
      currentRef?.get()?.emitEvent(
        "onAssistInvoked",
        mapOf("source" to source, "timestamp" to System.currentTimeMillis()),
      )
    }
  }
}
