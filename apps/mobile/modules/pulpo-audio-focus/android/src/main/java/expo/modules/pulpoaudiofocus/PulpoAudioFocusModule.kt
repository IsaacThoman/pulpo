package expo.modules.pulpoaudiofocus

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Audio focus the way system voice input and media apps hold it.
 *
 * Dictation holds transient exclusive focus while the user speaks: music and podcast apps pause
 * instead of being recorded over the user's voice, and resume once focus is abandoned.
 *
 * Read-aloud holds transient focus for the whole reading rather than per audio chunk, so other apps
 * stay paused between chunks. It reports focus changes (a call, another app playing) and the audio
 * route becoming noisy (headphones unplugged, Bluetooth dropped) so JavaScript can pause.
 */
class PulpoAudioFocusModule : Module() {
  private var request: AudioFocusRequest? = null
  private var held = false
  // Dictation ends on its own schedule; focus changes from other apps need no reaction here.
  private val listener = AudioManager.OnAudioFocusChangeListener { }

  private var playbackRequest: AudioFocusRequest? = null
  private var playbackHeld = false
  private val playbackListener = AudioManager.OnAudioFocusChangeListener { change ->
    val event = when (change) {
      AudioManager.AUDIOFOCUS_LOSS -> "loss"
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> "loss_transient"
      AudioManager.AUDIOFOCUS_GAIN -> "gain"
      else -> null
    }
    if (event != null) sendEvent(PLAYBACK_FOCUS_EVENT, mapOf("change" to event))
  }

  private var noisyReceiver: BroadcastReceiver? = null

  private val context: Context?
    get() = appContext.reactContext?.applicationContext

  private val audioManager: AudioManager?
    get() = context?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager

  override fun definition() = ModuleDefinition {
    Name("PulpoAudioFocus")

    Events(PLAYBACK_FOCUS_EVENT, BECOMING_NOISY_EVENT)

    AsyncFunction("acquire") { acquire() }
    AsyncFunction("release") { release() }
    AsyncFunction("acquirePlayback") { acquirePlayback() }
    AsyncFunction("releasePlayback") { releasePlayback() }

    OnDestroy {
      release()
      releasePlayback()
    }
  }

  @Synchronized
  private fun acquire(): Boolean {
    if (held) return true
    val manager = audioManager ?: return false
    val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ASSISTANT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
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
    return held
  }

  @Synchronized
  private fun release() {
    if (!held) return
    val manager = audioManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      request?.let { manager?.abandonAudioFocusRequest(it) }
    } else {
      @Suppress("DEPRECATION")
      manager?.abandonAudioFocus(listener)
    }
    request = null
    held = false
  }

  /**
   * Takes transient focus for a reading and starts watching for the route becoming noisy. Resolves
   * whether focus was granted; the reading plays either way, as it did when the player asked itself.
   */
  @Synchronized
  private fun acquirePlayback(): Boolean {
    registerNoisyReceiver()
    if (playbackHeld) return true
    val manager = audioManager ?: return false
    val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val focusRequest = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        )
        .setOnAudioFocusChangeListener(playbackListener)
        .build()
      playbackRequest = focusRequest
      manager.requestAudioFocus(focusRequest)
    } else {
      @Suppress("DEPRECATION")
      manager.requestAudioFocus(playbackListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
    }
    playbackHeld = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    if (!playbackHeld) playbackRequest = null
    return playbackHeld
  }

  @Synchronized
  private fun releasePlayback() {
    unregisterNoisyReceiver()
    if (!playbackHeld) return
    val manager = audioManager
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      playbackRequest?.let { manager?.abandonAudioFocusRequest(it) }
    } else {
      @Suppress("DEPRECATION")
      manager?.abandonAudioFocus(playbackListener)
    }
    playbackRequest = null
    playbackHeld = false
  }

  private fun registerNoisyReceiver() {
    if (noisyReceiver != null) return
    val ctx = context ?: return
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context?, intent: Intent?) {
        if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) sendEvent(BECOMING_NOISY_EVENT)
      }
    }
    // A system broadcast: nothing outside the system sends it, so the receiver need not be exported.
    ContextCompat.registerReceiver(
      ctx,
      receiver,
      IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
      ContextCompat.RECEIVER_NOT_EXPORTED,
    )
    noisyReceiver = receiver
  }

  private fun unregisterNoisyReceiver() {
    val receiver = noisyReceiver ?: return
    noisyReceiver = null
    runCatching { context?.unregisterReceiver(receiver) }
  }

  private companion object {
    const val PLAYBACK_FOCUS_EVENT = "onPlaybackFocusChange"
    const val BECOMING_NOISY_EVENT = "onBecomingNoisy"
  }
}
