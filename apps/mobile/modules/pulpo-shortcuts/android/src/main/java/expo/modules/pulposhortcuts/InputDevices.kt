package expo.modules.pulposhortcuts

import android.content.ComponentCallbacks
import android.content.Context
import android.content.res.Configuration
import android.hardware.input.InputManager
import android.os.Handler
import android.os.Looper
import android.view.InputDevice

/**
 * Whether a hardware keyboard and a mouse or touchpad are attached (a keyboard cover or dock,
 * a Chromebook, DeX, Bluetooth or USB), kept current as they come and go.
 */
internal class InputDevices(private val context: Context, private val onChange: (Map<String, Boolean>) -> Unit) {
  private val inputManager = context.getSystemService(Context.INPUT_SERVICE) as? InputManager
  private val main = Handler(Looper.getMainLooper())

  @Volatile
  private var hardwareKeyboard = hasHardwareKeyboard(context.resources.configuration)

  @Volatile
  private var pointer = hasPointer()

  // The main activity handles keyboard configuration changes itself, so the application hears of them.
  private val configurationCallbacks = object : ComponentCallbacks {
    override fun onConfigurationChanged(newConfig: Configuration) {
      update(hasHardwareKeyboard(newConfig), pointer)
    }

    @Deprecated("Deprecated in Java")
    override fun onLowMemory() = Unit
  }

  private val deviceListener = object : InputManager.InputDeviceListener {
    override fun onInputDeviceAdded(deviceId: Int) = update(hardwareKeyboard, hasPointer())
    override fun onInputDeviceRemoved(deviceId: Int) = update(hardwareKeyboard, hasPointer())
    override fun onInputDeviceChanged(deviceId: Int) = update(hardwareKeyboard, hasPointer())
  }

  fun start() {
    context.registerComponentCallbacks(configurationCallbacks)
    inputManager?.registerInputDeviceListener(deviceListener, main)
  }

  fun stop() {
    context.unregisterComponentCallbacks(configurationCallbacks)
    inputManager?.unregisterInputDeviceListener(deviceListener)
  }

  fun snapshot(): Map<String, Boolean> = mapOf("hardwareKeyboard" to hardwareKeyboard, "pointer" to pointer)

  private fun update(keyboard: Boolean, pointing: Boolean) {
    if (keyboard == hardwareKeyboard && pointing == pointer) return
    hardwareKeyboard = keyboard
    pointer = pointing
    onChange(snapshot())
  }

  private fun hasHardwareKeyboard(configuration: Configuration) =
    configuration.keyboard == Configuration.KEYBOARD_QWERTY &&
      configuration.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO

  private fun hasPointer(): Boolean {
    val manager = inputManager ?: return false
    return manager.inputDeviceIds.any { id ->
      val device = manager.getInputDevice(id)
      device != null && !device.isVirtual &&
        (device.supportsSource(InputDevice.SOURCE_MOUSE) || device.supportsSource(InputDevice.SOURCE_TOUCHPAD))
    }
  }
}
