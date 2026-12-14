package expo.modules.pulpofileclipboard

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PulpoFileClipboardModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PulpoFileClipboard")

    View(ComposerPasteView::class) {
      Events("onPasteStart", "onPasteFiles")

      OnViewDestroys { view: ComposerPasteView -> view.release() }
    }
  }
}
