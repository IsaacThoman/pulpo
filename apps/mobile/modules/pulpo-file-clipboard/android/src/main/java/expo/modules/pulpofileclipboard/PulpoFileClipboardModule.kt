package expo.modules.pulpofileclipboard

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.PersistableBundle
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// ClipDescription.EXTRA_IS_SENSITIVE, added in Android 13; earlier versions ignore the flag.
private const val EXTRA_IS_SENSITIVE = "android.content.extra.IS_SENSITIVE"

class PulpoFileClipboardModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PulpoFileClipboard")

    // A sensitive clip's text is hidden in the system's copy preview, and keyboards leave it out
    // of their clipboard history.
    AsyncFunction("copySensitiveText") { text: String ->
      val context = requireNotNull(appContext.reactContext) { "React Application Context is null" }
      val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
      val clip = ClipData.newPlainText(null, text)
      clip.description.extras = PersistableBundle().apply { putBoolean(EXTRA_IS_SENSITIVE, true) }
      clipboard.setPrimaryClip(clip)
    }

    View(ComposerPasteView::class) {
      Events("onPasteStart", "onPasteFiles", "onSubmitKey")

      Prop("sendWithEnter") { view: ComposerPasteView, sendWithEnter: Boolean ->
        view.sendWithEnter = sendWithEnter
      }

      Prop("maxAttachmentBytes") { view: ComposerPasteView, maxBytes: Double? ->
        view.maxAttachmentBytes = maxBytes?.takeIf { it.isFinite() && it >= 0.0 }?.toLong()
      }

      OnViewDestroys { view: ComposerPasteView -> view.release() }
    }
  }
}
