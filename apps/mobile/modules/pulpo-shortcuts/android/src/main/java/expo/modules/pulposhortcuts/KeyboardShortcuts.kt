package expo.modules.pulposhortcuts

import android.annotation.TargetApi
import android.os.Build
import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.KeyboardShortcutInfo
import android.view.Menu
import android.view.Window

/** The app commands a hardware keyboard reaches; JavaScript decides what each does on the screen in front. */
internal enum class KeyboardCommand(val id: String) {
  NEW_CHAT("new-chat"),
  SEARCH("search"),
  TOGGLE_SIDEBAR("toggle-sidebar"),
  SETTINGS("settings"),
  STOP("stop"),
  ESCAPE("escape"),
}

internal object KeyboardCommands {
  /** True while the signed-in app listens; until then every key goes where it would anyway. */
  @Volatile
  var enabled = false

  /** True while a reply is being written in the chat on screen, so Escape stops it instead of going back. */
  @Volatile
  var stopAvailable = false

  /**
   * True while the chat screen is in front. Escape there closes what is open in it and never goes
   * back, which would leave the chat; elsewhere Android turns it into Back.
   */
  @Volatile
  var escapeAvailable = false

  @Volatile
  var observer: PulpoShortcutsModule? = null

  fun commandFor(event: KeyEvent): KeyboardCommand? {
    val control = event.hasModifiers(KeyEvent.META_CTRL_ON)
    return when {
      control && event.keyCode == KeyEvent.KEYCODE_N -> KeyboardCommand.NEW_CHAT
      control && event.keyCode == KeyEvent.KEYCODE_K -> KeyboardCommand.SEARCH
      control && event.keyCode == KeyEvent.KEYCODE_COMMA -> KeyboardCommand.SETTINGS
      event.hasModifiers(KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON) && event.keyCode == KeyEvent.KEYCODE_S ->
        KeyboardCommand.TOGGLE_SIDEBAR
      event.hasNoModifiers() && event.keyCode == KeyEvent.KEYCODE_ESCAPE -> when {
        stopAvailable -> KeyboardCommand.STOP
        escapeAvailable -> KeyboardCommand.ESCAPE
        else -> null
      }
      else -> null
    }
  }

  fun send(command: KeyboardCommand) {
    observer?.notifyKeyboardCommand(command.id)
  }

  /** What Meta+/ (the Keyboard Shortcuts Helper) lists for the app. */
  fun group(label: CharSequence) = KeyboardShortcutGroup(
    label,
    listOf(
      KeyboardShortcutInfo("New chat", KeyEvent.KEYCODE_N, KeyEvent.META_CTRL_ON),
      KeyboardShortcutInfo("Search chats", KeyEvent.KEYCODE_K, KeyEvent.META_CTRL_ON),
      KeyboardShortcutInfo("Show or hide chats", KeyEvent.KEYCODE_S, KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON),
      KeyboardShortcutInfo("Settings", KeyEvent.KEYCODE_COMMA, KeyEvent.META_CTRL_ON),
      KeyboardShortcutInfo("Send message", KeyEvent.KEYCODE_ENTER, 0),
      KeyboardShortcutInfo("New line", KeyEvent.KEYCODE_ENTER, KeyEvent.META_SHIFT_ON),
      KeyboardShortcutInfo("Stop generating", KeyEvent.KEYCODE_ESCAPE, 0),
    ),
  )
}

/**
 * Sits in front of the main activity's window callback so app shortcuts are taken before the
 * focused view sees them (a text field would otherwise keep Ctrl+K), and adds the app's group
 * to the Keyboard Shortcuts Helper. Everything else goes to the activity unchanged.
 */
internal class KeyboardShortcutWindowCallback(
  private val base: Window.Callback,
  private val label: CharSequence,
) : Window.Callback by base {
  // Keys whose press was taken here; their release is taken too, so no view sees half a key press.
  private val taken = HashSet<Int>()

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    when (event.action) {
      KeyEvent.ACTION_DOWN -> {
        val command = if (KeyboardCommands.enabled) KeyboardCommands.commandFor(event) else null
        if (command != null) {
          taken.add(event.keyCode)
          if (event.repeatCount == 0) KeyboardCommands.send(command)
          return true
        }
      }
      KeyEvent.ACTION_UP -> if (taken.remove(event.keyCode)) return true
    }
    return base.dispatchKeyEvent(event)
  }

  override fun onProvideKeyboardShortcuts(data: MutableList<KeyboardShortcutGroup>?, menu: Menu?, deviceId: Int) {
    base.onProvideKeyboardShortcuts(data, menu, deviceId)
    if (KeyboardCommands.enabled) data?.add(KeyboardCommands.group(label))
  }

  @TargetApi(Build.VERSION_CODES.O)
  override fun onPointerCaptureChanged(hasCapture: Boolean) {
    base.onPointerCaptureChanged(hasCapture)
  }
}
