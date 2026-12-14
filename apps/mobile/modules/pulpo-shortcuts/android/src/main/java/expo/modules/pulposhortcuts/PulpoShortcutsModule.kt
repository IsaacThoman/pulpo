package expo.modules.pulposhortcuts

import android.net.Uri
import expo.modules.kotlin.functions.Queues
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
  private var inputDevices: InputDevices? = null

  override fun definition() = ModuleDefinition {
    Name("PulpoShortcuts")
    Events("navigation", "keyboardCommand", "inputDevices")

    OnCreate {
      ShortcutInbox.observer = this@PulpoShortcutsModule
      KeyboardCommands.observer = this@PulpoShortcutsModule
      inputDevices = appContext.reactContext?.applicationContext
        ?.let { context -> InputDevices(context) { devices -> sendEvent("inputDevices", devices) } }
        ?.also(InputDevices::start)
    }
    OnDestroy {
      if (ShortcutInbox.observer === this@PulpoShortcutsModule) ShortcutInbox.observer = null
      if (KeyboardCommands.observer === this@PulpoShortcutsModule) {
        KeyboardCommands.observer = null
        KeyboardCommands.enabled = false
        KeyboardCommands.stopAvailable = false
      }
      inputDevices?.stop()
      inputDevices = null
    }

    Function("takePendingNavigation") { ShortcutInbox.take() }

    Function("setKeyboardShortcutsEnabled") { enabled: Boolean -> KeyboardCommands.enabled = enabled }
    Function("setStopShortcutAvailable") { available: Boolean -> KeyboardCommands.stopAvailable = available }
    Function("setSendWithEnter") { sendWithEnter: Boolean -> KeyboardCommands.sendWithEnter = sendWithEnter }
    AsyncFunction("showKeyboardShortcuts") {
      appContext.currentActivity?.requestShowKeyboardShortcuts()
    }.runOnQueue(Queues.MAIN)
    Function("getInputDevices") { inputDevices?.snapshot() ?: mapOf("hardwareKeyboard" to false, "pointer" to false) }

    AsyncFunction("clearTextSelection") {
      appContext.currentActivity?.let(TextSelection::clear)
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("selectAllText") { viewTag: Int ->
      val view = appContext.findView<android.view.View>(viewTag) ?: return@AsyncFunction
      TextSelection.selectAll(view)
    }.runOnQueue(Queues.MAIN)

    View(FocusGateView::class) {
      Prop("closed") { view: FocusGateView, closed: Boolean -> view.setClosed(closed) }
    }

    View(InvertedWheelView::class) {
      Prop("inverted") { view: InvertedWheelView, inverted: Boolean -> view.inverted = inverted }
    }

    View(ContextMenuTargetView::class) {
      Events("onContextMenu")
      Prop("menuEnabled") { view: ContextMenuTargetView, enabled: Boolean -> view.menuEnabled = enabled }
    }
  }

  fun notifyNavigation() = sendEvent("navigation")

  fun notifyKeyboardCommand(command: String) = sendEvent("keyboardCommand", mapOf("command" to command))
}
