package expo.modules.pulpoassistant

import android.app.assist.AssistContent
import android.app.assist.AssistStructure
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Bundle
import android.service.voice.VoiceInteractionSession
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import androidx.annotation.RequiresApi
import androidx.core.view.WindowCompat
import expo.modules.pulpoassistant.panel.AssistantPanelController
import expo.modules.pulpoassistant.panel.AssistantPanelHost
import expo.modules.pulpoassistant.panel.PanelComposeOwner

/**
 * Pulpo's system assistant layer. Renders the native Compose panel inside the voice interaction
 * window (so the app underneath is never paused) and captures optional on-device screen context &
 * screenshot locally into [AssistContextStore] for the JS controller.
 *
 * A session isn't a LifecycleOwner, so [PanelComposeOwner] provides the lifecycle, saved-state
 * and view-model owners Compose needs: CREATED in onCreate, RESUMED in onShow, back to CREATED in
 * onHide, DESTROYED in onDestroy.
 */
class PulpoVoiceInteractionSession(context: Context) : VoiceInteractionSession(context), AssistantPanelHost {
  private val composeOwner = PanelComposeOwner()

  // Whether this invocation's assist structure / screenshot has arrived (reset on hide).
  private var assistReceived = false
  private var screenshotReceived = false
  private var waitingForAssist = false
  private var waitingForScreenshot = false

  override val hostContext: Context get() = context

  override fun dismissPanel() {
    hide()
  }

  override fun startActivityAbovePanel(intent: Intent): Boolean = runCatching {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      // Shown in the assistant layer above the current app, without ending this session.
      startAssistantActivity(intent)
    } else {
      context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    true
  }.getOrDefault(false)

  override fun setPanelObscured(obscured: Boolean) {
    // The voice interaction window sits above every activity, so it steps out of the way while the
    // photo picker or a screen-control tool is running, then comes back with the session intact.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      setUiEnabled(!obscured)
      return
    }
    val window = window?.window ?: return
    val flags = WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
    window.decorView.visibility = if (obscured) View.INVISIBLE else View.VISIBLE
    if (obscured) {
      window.addFlags(flags)
    } else {
      window.clearFlags(flags)
    }
  }

  override fun onCreate() {
    super.onCreate()
    composeOwner.create()
    configureWindow()
  }

  private fun configureWindow() {
    val window = window?.window ?: return
    window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
    window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND)
    window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
    @Suppress("DEPRECATION")
    run {
      window.statusBarColor = Color.TRANSPARENT
      window.navigationBarColor = Color.TRANSPARENT
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      window.isNavigationBarContrastEnforced = false
    }
    @Suppress("DEPRECATION")
    window.setSoftInputMode(
      WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or WindowManager.LayoutParams.SOFT_INPUT_STATE_UNCHANGED,
    )
    WindowCompat.setDecorFitsSystemWindows(window, false)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      window.attributes = window.attributes.apply {
        layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        } else {
          WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
      }
    }
    // Compose's window recomposer resolves owners from the root view, so install them there too.
    composeOwner.install(window.decorView)
  }

  override fun onCreateContentView(): View {
    window?.window?.decorView?.let(composeOwner::install)
    return composeOwner.createComposeView(context, AssistantPanelController)
  }

  override fun onShow(args: Bundle?, showFlags: Int) {
    super.onShow(args, showFlags)
    // A session hidden while the photo picker was open comes back visible.
    setPanelObscured(false)
    composeOwner.resume()
    waitingForAssist = showFlags and SHOW_WITH_ASSIST != 0 && !assistReceived
    waitingForScreenshot = showFlags and SHOW_WITH_SCREENSHOT != 0 && !screenshotReceived
    AssistantPanelController.onHostShown(
      host = this,
      source = SOURCE,
      capturesScreen = true,
      waitForAssistData = waitingForAssist || waitingForScreenshot,
    )
    PulpoAssistantModule.notifyAssistInvoked(SOURCE)
  }

  override fun onHide() {
    super.onHide()
    AssistantPanelController.onHostHidden(this)
    composeOwner.stop()
    assistReceived = false
    screenshotReceived = false
    waitingForAssist = false
    waitingForScreenshot = false
  }

  override fun onDestroy() {
    AssistantPanelController.onHostHidden(this)
    composeOwner.destroy()
    super.onDestroy()
  }

  @RequiresApi(Build.VERSION_CODES.Q)
  override fun onHandleAssist(state: AssistState) {
    val extracted = AssistContextStore.extractFromStructure(state.assistStructure, context)
    storeAssist(extracted, state.assistContent?.webUri?.toString())
    // With multi-window the system delivers one AssistState per visible activity.
    if (state.index >= state.count - 1) onAssistDelivered()
  }

  @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
  override fun onHandleAssist(
    data: Bundle?,
    structure: AssistStructure?,
    content: AssistContent?,
  ) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return
    val extracted = AssistContextStore.extractFromStructure(structure, context)
    storeAssist(extracted, content?.webUri?.toString())
    onAssistDelivered()
  }

  override fun onHandleScreenshot(screenshot: Bitmap?) {
    if (screenshot != null) {
      AssistContextStore.saveScreenshot(context, screenshot)
    }
    screenshotReceived = true
    if (waitingForScreenshot) {
      waitingForScreenshot = false
      maybeReleaseSessionStart()
    }
  }

  private fun storeAssist(extracted: ExtractedAssistData, webUrl: String?) {
    val enrichedText = buildString {
      if (!webUrl.isNullOrBlank()) {
        append("URL: ").append(webUrl)
      }
      if (!extracted.text.isNullOrBlank()) {
        if (isNotEmpty()) append('\n')
        append(extracted.text)
      }
    }.takeIf { it.isNotBlank() }

    // Keep the latest non-empty capture when several activities report (multi-window).
    if (enrichedText != null || extracted.packageName != null || extracted.title != null) {
      AssistContextStore.updateAssistData(extracted.copy(text = enrichedText))
    }
  }

  private fun onAssistDelivered() {
    assistReceived = true
    if (waitingForAssist) {
      waitingForAssist = false
      maybeReleaseSessionStart()
    }
  }

  private fun maybeReleaseSessionStart() {
    if (!waitingForAssist && !waitingForScreenshot) {
      AssistantPanelController.onAssistDataReady()
    }
  }

  private companion object {
    const val SOURCE = "voice_interaction"
  }
}
