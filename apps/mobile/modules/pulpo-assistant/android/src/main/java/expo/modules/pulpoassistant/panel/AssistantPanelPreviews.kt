package expo.modules.pulpoassistant.panel

import android.content.res.Configuration
import androidx.compose.runtime.Composable
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.tooling.preview.Preview

// Android Studio previews for the main panel states. They use the same root composable as the
// real hosts with a no-op action sink, so they are also handy for screenshot checks.

private object PreviewActions : AssistantPanelActions {
  override fun dismiss() = Unit
  override fun updateInput(value: TextFieldValue) = Unit
  override fun submitInput() = Unit
  override fun startListening() = Unit
  override fun finishListening() = Unit
  override fun cancelListening() = Unit
  override fun sendIntent(json: String) = Unit
  override fun openExternalUrl(url: String) = Unit
  override fun openAppDirectly() = Unit
  override fun pickPhoto() = Unit
  override fun keepAlive() = Unit
}

private val previewScreen = PanelScreenContext(available = true, included = false, label = "Chrome", hasScreenshot = true)

private fun previewModel(block: PanelUiModel.() -> Unit) = PanelUiModel(
  AssistantPanelState(revision = 1, phase = AssistantPanelState.PHASE_READY, modelName = "Claude Sonnet"),
).apply(block)

@Composable
private fun PanelPreview(model: PanelUiModel) {
  AssistantPanelRoot(model, PreviewActions)
}

@Preview(name = "Empty", showBackground = true, backgroundColor = 0xFF8A8F98, heightDp = 720)
@Preview(
  name = "Empty – dark",
  showBackground = true,
  backgroundColor = 0xFF30343A,
  heightDp = 720,
  uiMode = Configuration.UI_MODE_NIGHT_YES,
)
@Composable
private fun EmptyPanelPreview() {
  PanelPreview(previewModel { panel = panel.copy(screenContext = previewScreen) })
}

@Preview(name = "Listening", showBackground = true, backgroundColor = 0xFF8A8F98, heightDp = 720)
@Composable
private fun ListeningPanelPreview() {
  PanelPreview(
    previewModel {
      panel = panel.copy(screenContext = previewScreen)
      listening = true
      partialTranscript = "Set an alarm for seven"
      level = 0.6f
    },
  )
}

@Preview(name = "Streaming with activity", showBackground = true, backgroundColor = 0xFF8A8F98, heightDp = 720)
@Composable
private fun StreamingPanelPreview() {
  PanelPreview(
    previewModel {
      panel = panel.copy(
        phase = AssistantPanelState.PHASE_RESPONDING,
        chat = PanelChat(id = "chat-1", temporary = true),
        screenContext = previewScreen.copy(included = true),
        turns = listOf(
          PanelTurn(
            id = "t1",
            userText = "What's on my calendar tomorrow, and wake me up an hour before the first thing?",
            withScreen = true,
            status = "in_progress",
            text = "You have **two events** tomorrow:\n\n" +
              "- *Design review* at 9:00 AM\n" +
              "- Lunch with Alex at `12:30 PM`\n\n" +
              "I'm setting an alarm for **8:00 AM**. See [your calendar](https://calendar.google.com).",
            activities = listOf(
              PanelActivity("a1", "Checked your calendar", "calendar", PanelActivity.DONE),
              PanelActivity("a2", "Setting an alarm for 8:00 AM", "alarm", PanelActivity.RUNNING),
            ),
          ),
        ),
      )
    },
  )
}

@Preview(name = "Confirmation", showBackground = true, backgroundColor = 0xFF8A8F98, heightDp = 720)
@Composable
private fun ConfirmationPanelPreview() {
  PanelPreview(
    previewModel {
      panel = panel.copy(
        phase = AssistantPanelState.PHASE_RESPONDING,
        chat = PanelChat(id = "chat-1", temporary = true, saved = true),
        turns = listOf(
          PanelTurn(
            id = "t1",
            userText = "Call Alex",
            status = "in_progress",
            activities = listOf(PanelActivity("a1", "Found Alex Rivera", "contact", PanelActivity.DONE)),
            confirmation = PanelConfirmation(
              id = "c1",
              title = "Call Alex Rivera?",
              detail = "+1 (555) 010-2030 · mobile",
              allowLabel = "Call",
              denyLabel = "Not now",
              expiresAt = Long.MAX_VALUE,
              busy = false,
            ),
          ),
        ),
      )
    },
  )
}

@Preview(name = "Signed out", showBackground = true, backgroundColor = 0xFF8A8F98, heightDp = 480)
@Composable
private fun SignedOutPanelPreview() {
  PanelPreview(
    previewModel {
      panel = panel.copy(
        phase = AssistantPanelState.PHASE_SIGNED_OUT,
        notice = PanelNotice("Sign in to Pulpo to use the assistant.", PanelNotice.TONE_INFO),
      )
    },
  )
}
