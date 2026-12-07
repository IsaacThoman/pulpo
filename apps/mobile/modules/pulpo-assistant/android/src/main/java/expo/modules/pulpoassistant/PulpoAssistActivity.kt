package expo.modules.pulpoassistant

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle

/**
 * Translucent zero-chrome trampoline Activity handling ACTION_ASSIST and ACTION_VOICE_ASSIST.
 * Forwards directly to Pulpo's assistant overlay deep link and finishes immediately so recents stay clean.
 */
class PulpoAssistActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    forwardToOverlay(intent)
    finish()
  }

  override fun onNewIntent(intent: Intent?) {
    super.onNewIntent(intent)
    forwardToOverlay(intent)
    finish()
  }

  private fun forwardToOverlay(sourceIntent: Intent?) {
    val source = when (sourceIntent?.action) {
      "android.intent.action.VOICE_ASSIST" -> "voice_assist_intent"
      else -> "assist_intent"
    }
    val overlayIntent = Intent(
      Intent.ACTION_VIEW,
      Uri.parse("pulpo://assistant?source=$source"),
    ).apply {
      setPackage(packageName)
      addFlags(
        Intent.FLAG_ACTIVITY_NEW_TASK or
          Intent.FLAG_ACTIVITY_SINGLE_TOP or
          Intent.FLAG_ACTIVITY_CLEAR_TOP,
      )
    }
    runCatching { startActivity(overlayIntent) }
    PulpoAssistantModule.notifyAssistInvoked(source)
  }
}
