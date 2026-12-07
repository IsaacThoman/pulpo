package expo.modules.pulpoassistant

import android.app.assist.AssistContent
import android.app.assist.AssistStructure
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.service.voice.VoiceInteractionSession
import androidx.annotation.RequiresApi

/**
 * Captures optional on-device screen context & screenshot locally into AssistContextStore,
 * then immediately launches Pulpo's React Native assistant overlay and hides the empty system window.
 */
class PulpoVoiceInteractionSession(context: Context) : VoiceInteractionSession(context) {

  @RequiresApi(Build.VERSION_CODES.Q)
  override fun onHandleAssist(state: AssistState) {
    val extracted = AssistContextStore.extractFromStructure(state.assistStructure)
    val webUrl = state.assistContent?.webUri?.toString()
    val enrichedText = buildString {
      if (!webUrl.isNullOrBlank()) {
        append("URL: ").append(webUrl)
      }
      if (!extracted.text.isNullOrBlank()) {
        if (isNotEmpty()) append('\n')
        append(extracted.text)
      }
    }.takeIf { it.isNotBlank() }

    AssistContextStore.updateAssistData(
      extracted.copy(text = enrichedText),
    )
  }

  @Suppress("DEPRECATION")
  override fun onHandleAssist(
    data: Bundle?,
    structure: AssistStructure?,
    content: AssistContent?,
  ) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return
    val extracted = AssistContextStore.extractFromStructure(structure)
    val webUrl = content?.webUri?.toString()
    val enrichedText = buildString {
      if (!webUrl.isNullOrBlank()) {
        append("URL: ").append(webUrl)
      }
      if (!extracted.text.isNullOrBlank()) {
        if (isNotEmpty()) append('\n')
        append(extracted.text)
      }
    }.takeIf { it.isNotBlank() }

    AssistContextStore.updateAssistData(
      extracted.copy(text = enrichedText),
    )
  }

  override fun onHandleScreenshot(screenshot: Bitmap?) {
    if (screenshot != null) {
      AssistContextStore.saveScreenshot(context, screenshot)
    }
  }

  override fun onShow(args: Bundle?, showFlags: Int) {
    super.onShow(args, showFlags)
    val launchIntent = Intent(
      Intent.ACTION_VIEW,
      Uri.parse("pulpo://assistant?source=voice_interaction"),
    ).apply {
      setPackage(context.packageName)
      addFlags(
        Intent.FLAG_ACTIVITY_NEW_TASK or
          Intent.FLAG_ACTIVITY_SINGLE_TOP or
          Intent.FLAG_ACTIVITY_CLEAR_TOP,
      )
    }
    runCatching { context.startActivity(launchIntent) }
    PulpoAssistantModule.notifyAssistInvoked("voice_interaction")
    hide()
  }
}
