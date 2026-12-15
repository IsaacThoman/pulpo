package expo.modules.pulpoassistant.panel

import android.content.Context
import android.view.View
import android.view.Window
import androidx.activity.OnBackPressedDispatcher
import androidx.activity.OnBackPressedDispatcherOwner
import androidx.activity.setViewTreeOnBackPressedDispatcherOwner
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.lifecycle.setViewTreeViewModelStoreOwner
import androidx.savedstate.SavedStateRegistry
import androidx.savedstate.SavedStateRegistryController
import androidx.savedstate.SavedStateRegistryOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner

/**
 * Lifecycle / SavedState / ViewModelStore / back-dispatcher owner for hosting Compose in a window
 * that isn't an Activity (a `VoiceInteractionSession`). The host drives it:
 * [create] from onCreate, [resume] from onShow, [stop] from onHide, [destroy] from onDestroy, and
 * forwards back presses to [onBackPressedDispatcher]. [onUnhandledBack] runs when no Compose back
 * handler is enabled.
 */
internal class PanelComposeOwner(
  onUnhandledBack: () -> Unit,
) : LifecycleOwner, SavedStateRegistryOwner, ViewModelStoreOwner, OnBackPressedDispatcherOwner {
  private val registry = LifecycleRegistry(this)
  private val savedStateController = SavedStateRegistryController.create(this)
  private val store = ViewModelStore()

  override val lifecycle: Lifecycle get() = registry
  override val savedStateRegistry: SavedStateRegistry get() = savedStateController.savedStateRegistry
  override val viewModelStore: ViewModelStore get() = store
  override val onBackPressedDispatcher = OnBackPressedDispatcher { onUnhandledBack() }

  fun create() {
    if (registry.currentState != Lifecycle.State.INITIALIZED) return
    savedStateController.performAttach()
    savedStateController.performRestore(null)
    registry.currentState = Lifecycle.State.CREATED
  }

  fun resume() {
    if (registry.currentState == Lifecycle.State.DESTROYED) return
    create()
    registry.currentState = Lifecycle.State.RESUMED
  }

  fun stop() {
    if (registry.currentState.isAtLeast(Lifecycle.State.STARTED)) {
      registry.currentState = Lifecycle.State.CREATED
    }
  }

  fun destroy() {
    if (registry.currentState == Lifecycle.State.DESTROYED) return
    if (registry.currentState == Lifecycle.State.INITIALIZED) create()
    registry.currentState = Lifecycle.State.DESTROYED
    store.clear()
  }

  /** Installs this owner on [view] (and should also be installed on the window's decor view). */
  fun install(view: View) {
    view.setViewTreeLifecycleOwner(this)
    view.setViewTreeSavedStateRegistryOwner(this)
    view.setViewTreeViewModelStoreOwner(this)
    view.setViewTreeOnBackPressedDispatcherOwner(this)
  }

  fun createComposeView(context: Context, actions: AssistantPanelActions, window: Window?): ComposeView =
    ComposeView(context).apply {
      install(this)
      setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnLifecycleDestroyed(this@PanelComposeOwner))
      setContent { AssistantPanelRoot(AssistantPanelController.model, actions, window) }
    }
}
