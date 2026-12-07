package expo.modules.pulpoassistant

import android.content.Intent
import android.speech.RecognitionService
import android.speech.SpeechRecognizer

/**
 * Minimal Android-compliant RecognitionService referenced by pulpo_voice_interaction_service.xml.
 * Actual dictation uses Android's SpeechRecognizer inside PulpoAssistantModule.
 */
class PulpoRecognitionService : RecognitionService() {
  override fun onStartListening(recognizerIntent: Intent?, listener: Callback?) {
    runCatching { listener?.error(SpeechRecognizer.ERROR_CLIENT) }
  }

  override fun onCancel(listener: Callback?) {
    // No active recognition session maintained by this stub service.
  }

  override fun onStopListening(listener: Callback?) {
    runCatching { listener?.endOfSpeech() }
  }
}
