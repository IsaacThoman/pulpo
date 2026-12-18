package expo.modules.pulpoassistant

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build

/**
 * Transient exclusive audio focus while the panel listens, as system assistants and the app's own
 * dictation take it: music and podcasts pause instead of playing into the microphone, and resume
 * when it is released. Main thread only.
 */
internal class ListeningAudioFocus(context: Context) {
  private val audioManager = context.applicationContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
  // The recognizer ends listening on its own schedule; focus changes need no reaction here.
  private val listener = AudioManager.OnAudioFocusChangeListener { }
  private var request: AudioFocusRequest? = null
  private var held = false

  fun acquire() {
    if (held) return
    val manager = audioManager ?: return
    val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build(),
        )
        .setOnAudioFocusChangeListener(listener)
        .build()
      request = focusRequest
      manager.requestAudioFocus(focusRequest)
    } else {
      @Suppress("DEPRECATION")
      manager.requestAudioFocus(listener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
    }
    held = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    if (!held) request = null
  }

  fun release() {
    if (!held) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      request?.let { audioManager?.abandonAudioFocusRequest(it) }
    } else {
      @Suppress("DEPRECATION")
      audioManager?.abandonAudioFocus(listener)
    }
    request = null
    held = false
  }
}
