package expo.modules.pulpoassistant

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewCompositionStrategy
import expo.modules.pulpoassistant.panel.AssistantPanelController
import expo.modules.pulpoassistant.panel.AssistantPanelHost
import expo.modules.pulpoassistant.panel.AssistantPanelRoot

/**
 * Translucent host for the native assistant panel when Pulpo isn't the default digital assistant:
 * handles ACTION_ASSIST / ACTION_VOICE_ASSIST and the Quick Settings tile. Lives in its own task
 * (excluded from recents) and finishes as soon as the panel is dismissed or the user leaves it.
 */
class PulpoAssistActivity : ComponentActivity(), AssistantPanelHost {
  override val hostContext: Context get() = this

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isNavigationBarContrastEnforced = false
    }
    @Suppress("DEPRECATION")
    window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)

    setContentView(
      ComposeView(this).apply {
        setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnViewTreeLifecycleDestroyed)
        setContent { AssistantPanelRoot(AssistantPanelController.model, AssistantPanelController, window) }
      },
    )
    AssistantPanelController.onHostShown(this, sourceOf(intent))
    PulpoAssistantModule.notifyAssistInvoked(sourceOf(intent))
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    // Re-invoked while showing (e.g. the tile again): keep the current session.
    AssistantPanelController.onHostShown(this, sourceOf(intent))
  }

  override fun onStop() {
    super.onStop()
    // The panel is transient: leaving it (home, another app, screen off) dismisses it. The photo
    // picker or a screen-control tool running underneath it is the exception.
    if (!isChangingConfigurations && !isFinishing && !AssistantPanelController.keepAliveInBackground) finish()
  }

  override fun onDestroy() {
    if (!isChangingConfigurations) AssistantPanelController.onHostHidden(this)
    super.onDestroy()
  }

  override fun startActivityAbovePanel(intent: Intent): Boolean = runCatching {
    // Same task, so the picker shows above this translucent activity and returns to it.
    startActivity(intent)
    true
  }.getOrDefault(false)

  override fun setPanelObscured(obscured: Boolean) {
    val flags = WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
    window.decorView.visibility = if (obscured) View.INVISIBLE else View.VISIBLE
    if (obscured) {
      window.addFlags(flags)
    } else {
      window.clearFlags(flags)
    }
  }

  override fun dismissPanel() {
    if (!isFinishing) finish()
    AssistantPanelController.onHostHidden(this)
  }

  override fun finish() {
    super.finish()
    @Suppress("DEPRECATION")
    overridePendingTransition(0, 0)
  }

  companion object {
    const val EXTRA_SOURCE = "expo.modules.pulpoassistant.SOURCE"

    private fun sourceOf(intent: Intent?): String =
      intent?.getStringExtra(EXTRA_SOURCE) ?: when (intent?.action) {
        Intent.ACTION_VOICE_COMMAND, "android.intent.action.VOICE_ASSIST" -> "voice_assist_intent"
        else -> "assist_intent"
      }
  }
}
