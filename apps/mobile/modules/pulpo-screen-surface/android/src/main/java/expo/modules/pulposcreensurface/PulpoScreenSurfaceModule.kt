package expo.modules.pulposcreensurface

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PulpoScreenSurfaceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PulpoScreenSurface")

    View(ScreenSurfaceView::class) {
      Events("onWheel", "onSecondaryClick")

      Prop("excludeEdges") { view: ScreenSurfaceView, exclude: Boolean -> view.excludeEdges = exclude }
      Prop("immersive") { view: ScreenSurfaceView, immersive: Boolean -> view.immersive = immersive }
      Prop("pointer") { view: ScreenSurfaceView, pointer: Boolean -> view.pointer = pointer }
    }
  }
}
