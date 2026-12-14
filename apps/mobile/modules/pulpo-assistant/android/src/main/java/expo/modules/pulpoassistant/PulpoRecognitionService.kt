package expo.modules.pulpoassistant

import android.content.Context
import android.content.ContextParams
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognitionSupport
import android.speech.RecognitionSupportCallback
import android.speech.SpeechRecognizer
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat

/**
 * The recognition service named by pulpo_voice_interaction_service.xml. While Pulpo is the
 * default assistant, Android may make this the device-wide speech recognizer, so it forwards every
 * request to another installed recognizer (see [SpeechSupport.systemRecognizerComponent]) instead
 * of breaking dictation in other apps.
 */
class PulpoRecognitionService : RecognitionService() {
  private var delegate: SpeechRecognizer? = null
  private val supportDelegates = mutableSetOf<SpeechRecognizer>()

  override fun onStartListening(recognizerIntent: Intent?, listener: Callback?) {
    listener ?: return
    releaseDelegate()
    val component = SpeechSupport.systemRecognizerComponent(this)
    if (component == null) {
      runCatching { listener.error(SpeechRecognizer.ERROR_CLIENT) }
      return
    }
    val recognizer = runCatching {
      SpeechRecognizer.createSpeechRecognizer(attributionContextFor(listener), component)
    }.getOrNull()
    if (recognizer == null) {
      runCatching { listener.error(SpeechRecognizer.ERROR_CLIENT) }
      return
    }
    delegate = recognizer
    recognizer.setRecognitionListener(ForwardingListener(recognizer, listener))
    runCatching { recognizer.startListening(recognizerIntent ?: Intent()) }.onFailure {
      releaseDelegate()
      runCatching { listener.error(SpeechRecognizer.ERROR_CLIENT) }
    }
  }

  override fun onStopListening(listener: Callback?) {
    runCatching { delegate?.stopListening() }
  }

  override fun onCancel(listener: Callback?) {
    releaseDelegate()
  }

  @RequiresApi(Build.VERSION_CODES.TIRAMISU)
  override fun onCheckRecognitionSupport(recognizerIntent: Intent, supportCallback: RecognitionService.SupportCallback) {
    val component = SpeechSupport.systemRecognizerComponent(this)
    val recognizer = component?.let {
      runCatching { SpeechRecognizer.createSpeechRecognizer(this, it) }.getOrNull()
    }
    if (recognizer == null) {
      runCatching { supportCallback.onError(SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT) }
      return
    }
    supportDelegates.add(recognizer)
    fun finish(report: () -> Unit) {
      if (!supportDelegates.remove(recognizer)) return
      runCatching { recognizer.destroy() }
      runCatching(report)
    }
    runCatching {
      recognizer.checkRecognitionSupport(
        recognizerIntent,
        ContextCompat.getMainExecutor(this),
        object : RecognitionSupportCallback {
          override fun onSupportResult(recognitionSupport: RecognitionSupport) {
            finish { supportCallback.onSupportResult(recognitionSupport) }
          }

          override fun onError(error: Int) {
            finish { supportCallback.onError(error) }
          }
        },
      )
    }.onFailure {
      finish { supportCallback.onError(SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT) }
    }
  }

  override fun onDestroy() {
    releaseDelegate()
    supportDelegates.forEach { runCatching { it.destroy() } }
    supportDelegates.clear()
    super.onDestroy()
  }

  /**
   * On Android 12+, records the microphone access against the calling app as well as Pulpo, the
   * way RecognitionService.Callback.getCallingAttributionSource documents for recognizers.
   */
  private fun attributionContextFor(listener: Callback): Context {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return this
    return createContext(
      ContextParams.Builder().setNextAttributionSource(listener.callingAttributionSource).build(),
    )
  }

  private fun releaseDelegate() {
    val existing = delegate ?: return
    delegate = null
    runCatching { existing.cancel() }
    runCatching { existing.destroy() }
  }

  private inner class ForwardingListener(
    private val recognizer: SpeechRecognizer,
    private val callback: Callback,
  ) : RecognitionListener {
    private fun forward(deliver: () -> Unit) {
      if (delegate === recognizer) runCatching(deliver)
    }

    /** Forwards a callback that ends the session, releasing the delegate first. */
    private fun forwardFinal(deliver: () -> Unit) {
      if (delegate !== recognizer) return
      releaseDelegate()
      runCatching(deliver)
    }

    override fun onReadyForSpeech(params: Bundle?) = forward { callback.readyForSpeech(params) }
    override fun onBeginningOfSpeech() = forward { callback.beginningOfSpeech() }
    override fun onRmsChanged(rmsdB: Float) = forward { callback.rmsChanged(rmsdB) }
    override fun onBufferReceived(buffer: ByteArray?) = forward { callback.bufferReceived(buffer) }
    override fun onEndOfSpeech() = forward { callback.endOfSpeech() }
    override fun onPartialResults(partialResults: Bundle?) = forward { callback.partialResults(partialResults) }
    override fun onEvent(eventType: Int, params: Bundle?) = Unit
    override fun onError(code: Int) = forwardFinal { callback.error(code) }
    override fun onResults(results: Bundle?) = forwardFinal { callback.results(results) }

    override fun onSegmentResults(segmentResults: Bundle) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) forward { callback.segmentResults(segmentResults) }
    }

    override fun onEndOfSegmentedSession() {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) forwardFinal { callback.endOfSegmentedSession() }
    }

    override fun onLanguageDetection(results: Bundle) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) forward { callback.languageDetection(results) }
    }
  }
}
