package expo.modules.pulposhortcuts

import android.annotation.SuppressLint
import android.content.Context
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * Wraps a list drawn upside down (React Native's inverted list flips its scroll view), so a mouse
 * wheel or touchpad scrolls it the way it points. Touch drags are flipped with the view already;
 * wheel scrolling is not, and would move the list the opposite way.
 */
@SuppressLint("ViewConstructor")
class InvertedWheelView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var inverted = false

  override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
    // Shift turns the wheel into horizontal scrolling, which the flip does not affect.
    val flips = inverted &&
      event.actionMasked == MotionEvent.ACTION_SCROLL &&
      event.isFromSource(InputDevice.SOURCE_CLASS_POINTER) &&
      (event.metaState and KeyEvent.META_SHIFT_ON) == 0 &&
      event.getAxisValue(MotionEvent.AXIS_VSCROLL) != 0f
    if (!flips) return super.dispatchGenericMotionEvent(event)
    val flipped = verticallyFlipped(event)
    try {
      return super.dispatchGenericMotionEvent(flipped)
    } finally {
      flipped.recycle()
    }
  }

  private fun verticallyFlipped(event: MotionEvent): MotionEvent {
    val count = event.pointerCount
    val properties = Array(count) { index -> MotionEvent.PointerProperties().also { event.getPointerProperties(index, it) } }
    val coordinates = Array(count) { index ->
      MotionEvent.PointerCoords().also {
        event.getPointerCoords(index, it)
        it.setAxisValue(MotionEvent.AXIS_VSCROLL, -it.getAxisValue(MotionEvent.AXIS_VSCROLL))
      }
    }
    return MotionEvent.obtain(
      event.downTime, event.eventTime, event.action, count, properties, coordinates, event.metaState,
      event.buttonState, event.xPrecision, event.yPrecision, event.deviceId, event.edgeFlags, event.source, event.flags,
    )
  }

  // React Native measures and positions the list; LinearLayout must not lay it out again.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit
}
