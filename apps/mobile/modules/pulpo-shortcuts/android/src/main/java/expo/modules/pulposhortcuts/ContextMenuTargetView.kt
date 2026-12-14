package expo.modules.pulposhortcuts

import android.annotation.SuppressLint
import android.content.Context
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import com.facebook.react.uimanager.PixelUtil
import com.facebook.react.uimanager.events.NativeGestureUtil
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/**
 * Wraps a row whose actions are otherwise only a long press away, and reports `onContextMenu`
 * where they should open: on a right-click (or two-finger touchpad click) at the pointer, and on
 * the Menu key or Shift+F10 while the row has keyboard focus, at the row. The right-click never
 * reaches the row as a tap.
 */
@SuppressLint("ViewConstructor")
class ContextMenuTargetView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onContextMenu by EventDispatcher()

  /** Off while the row has no actions, so a right-click or the Menu key goes on to what is inside. */
  var menuEnabled = true

  // True from a secondary-button press until its release, which this view keeps from the row.
  private var secondaryPress = false

  init {
    // Like the React Native view it stands in for, it draws what overflows it (a badge, a state layer).
    clipChildren = false
    clipToPadding = false
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (menuEnabled && event.actionMasked == MotionEvent.ACTION_DOWN && isSecondaryClick(event)) {
      secondaryPress = true
      // React Native already saw the press begin; this cancels it, so the row doesn't open.
      NativeGestureUtil.notifyNativeGestureStarted(this, event)
      report(event.x, event.y)
      return true
    }
    if (!secondaryPress) return super.dispatchTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) {
      secondaryPress = false
      NativeGestureUtil.notifyNativeGestureEnded(this, event)
    }
    return true
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (!menuEnabled || !hasFocus() || !isContextMenuKey(event)) return super.dispatchKeyEvent(event)
    // Opens on the press, as other shortcuts do, so letting go of Shift first still counts.
    if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) report(width / 2f, height / 2f)
    return true
  }

  private fun isSecondaryClick(event: MotionEvent) =
    event.isFromSource(InputDevice.SOURCE_MOUSE) && event.isButtonPressed(MotionEvent.BUTTON_SECONDARY)

  private fun isContextMenuKey(event: KeyEvent) =
    (event.keyCode == KeyEvent.KEYCODE_MENU && event.hasNoModifiers()) ||
      (event.keyCode == KeyEvent.KEYCODE_F10 && event.hasModifiers(KeyEvent.META_SHIFT_ON))

  /** Reports a point inside this view in window coordinates, which is where React Native's page coordinates start. */
  private fun report(x: Float, y: Float) {
    val location = IntArray(2)
    getLocationInWindow(location)
    onContextMenu(
      mapOf(
        "x" to PixelUtil.toDIPFromPixel(location[0] + x),
        "y" to PixelUtil.toDIPFromPixel(location[1] + y),
      ),
    )
  }

  // React Native measures and positions the row; LinearLayout must not lay it out again.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit
}
