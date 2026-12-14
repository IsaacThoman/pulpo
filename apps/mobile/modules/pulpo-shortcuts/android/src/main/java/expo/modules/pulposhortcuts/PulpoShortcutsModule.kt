package expo.modules.pulposhortcuts

import android.net.Uri
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.UUID

/**
 * Launcher shortcut requests waiting for JavaScript, which may still be starting when the user
 * taps one. Each tap is queued once under an id of its own and handed over once.
 */
internal object ShortcutInbox {
  private const val CAPACITY = 16
  private val actions = setOf("new-chat", "temporary-chat")
  private val pending = ArrayList<String>()

  @Volatile
  var observer: PulpoShortcutsModule? = null

  /** Accepts `pulpo://shortcuts?action=new-chat|temporary-chat`, the links the static shortcuts carry. */
  fun receive(link: Uri?) {
    if (link?.scheme != "pulpo" || link.host != "shortcuts") return
    val action = link.getQueryParameter("action")?.takeIf(actions::contains) ?: return
    synchronized(pending) {
      pending.add("pulpo://shortcuts?action=$action&requestId=${UUID.randomUUID()}")
      if (pending.size > CAPACITY) pending.removeAt(0)
    }
    observer?.notifyNavigation()
  }

  fun take(): List<String> = synchronized(pending) {
    val taken = pending.toList()
    pending.clear()
    taken
  }
}

class PulpoShortcutsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PulpoShortcuts")
    Events("navigation")

    OnCreate { ShortcutInbox.observer = this@PulpoShortcutsModule }
    OnDestroy { if (ShortcutInbox.observer === this@PulpoShortcutsModule) ShortcutInbox.observer = null }

    Function("takePendingNavigation") { ShortcutInbox.take() }
  }

  fun notifyNavigation() = sendEvent("navigation")
}
