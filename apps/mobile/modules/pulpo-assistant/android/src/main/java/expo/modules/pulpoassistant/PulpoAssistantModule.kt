package expo.modules.pulpoassistant

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.service.voice.VoiceInteractionService
import android.speech.RecognitionListener
import android.speech.SpeechRecognizer
import android.util.Log
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.pulpoassistant.panel.AssistantPanelController
import expo.modules.pulpoassistant.panel.AssistantPanelState
import java.lang.ref.WeakReference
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
      "onPanelIntent",
    )

    OnCreate {
      currentRef = WeakReference(this@PulpoAssistantModule)
      appContext.reactContext?.let { ctx -> onMain { AssistantPanelController.init(ctx) } }
    }

    OnDestroy {
      destroyRecognizerOnMain()
      val module = this@PulpoAssistantModule
      onMain { AssistantPanelController.detach(module) }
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

    // Ends the native panel session when one is showing (never backgrounds the app). Resolves whether it did.
    AsyncFunction("endPanelSession") { promise: Promise ->
      mainHandler.post { promise.resolve(AssistantPanelController.dismissFromJs()) }
    }

    AsyncFunction("setPanelObscured") { obscured: Boolean ->
      setPanelObscuredOnMain(obscured)
    }

    // region Native assistant panel (see src/panel.ts)

    Function("setPanelState") { json: String ->
      val parsed = AssistantPanelState.parse(json) ?: run {
        Log.w("PulpoAssistant", "Ignoring malformed panel state")
        return@Function
      }
      onMain { AssistantPanelController.setState(parsed) }
    }

    Function("attachPanelController") {
      val module = this@PulpoAssistantModule
      onMain {
        appContext.reactContext?.let(AssistantPanelController::init)
        AssistantPanelController.attach(module)
      }
    }

    Function("detachPanelController") {
      val module = this@PulpoAssistantModule
      onMain { AssistantPanelController.detach(module) }
    }

    AsyncFunction("openAppUrl") { url: String ->
      val ctx = appContext.reactContext ?: return@AsyncFunction
      onMain { AssistantPanelController.openAppUrl(ctx, url) }
    }

    // endregion
  }

  /** Delivers a JSON-encoded `AssistantPanelIntent` to the JS controller. */
  internal fun emitPanelIntent(json: String) {
    emitEvent("onPanelIntent", mapOf("json" to json))
  }

  private fun onMain(block: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) block() else mainHandler.post(block)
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
        val recognizer = SpeechSupport.createBest(ctx)?.first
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

          override fun onEndOfSpeech() = Unit

          override fun onError(error: Int) {
            emitEvent(
              "onSpeechError",
              mapOf("code" to error, "message" to SpeechSupport.technicalMessage(error)),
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

        recognizer.startListening(SpeechSupport.recognizerIntent(ctx, locale))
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
      // Hide the native panel if it's showing; otherwise fall back to the legacy in-app overlay.
      if (!AssistantPanelController.dismissFromJs()) {
        runCatching { appContext.currentActivity?.moveTaskToBack(true) }
      }
    }
  }

  private fun setPanelObscuredOnMain(obscured: Boolean): Boolean {
    if (Looper.myLooper() == Looper.getMainLooper()) {
      return AssistantPanelController.setObscuredFromJs(obscured)
    }
    val obscuredActivePanel = AtomicBoolean(false)
    val latch = CountDownLatch(1)
    mainHandler.post {
      try {
        obscuredActivePanel.set(AssistantPanelController.setObscuredFromJs(obscured))
      } finally {
        latch.countDown()
      }
    }
    latch.await(2, TimeUnit.SECONDS)
    return obscuredActivePanel.get()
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

  private fun emitEvent(name: String, body: Map<String, Any?>) {
    runCatching { sendEvent(name, body) }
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
