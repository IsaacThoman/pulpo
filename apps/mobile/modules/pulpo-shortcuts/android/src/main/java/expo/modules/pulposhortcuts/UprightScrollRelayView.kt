package expo.modules.pulposhortcuts

import android.annotation.SuppressLint
import android.content.Context
import android.view.MotionEvent
import android.view.View
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * Wraps a scroll view inside a row of an inverted list. The list is drawn upside down and its rows
 * upright again, so scrolling handed between the two runs the wrong way unless it is mirrored on
 * the way: the list would move against the finger once the inner view reaches its end, and the
 * mouse wheel, which the list mirrors for itself, would scroll the inner view backwards.
 */
@SuppressLint("ViewConstructor")
class UprightScrollRelayView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val listConsumed = IntArray(2)

  init {
    isNestedScrollingEnabled = true
  }

  override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
    if (!InvertedWheelView.isVerticalWheel(event) || !insideInvertedList()) return super.dispatchGenericMotionEvent(event)
    val flipped = InvertedWheelView.verticallyFlipped(event)
    try {
      return super.dispatchGenericMotionEvent(flipped)
    } finally {
      flipped.recycle()
    }
  }

  // Outside an inverted list this declines, and the inner view finds the next scrolling parent itself.
  override fun onStartNestedScroll(child: View, target: View, nestedScrollAxes: Int): Boolean =
    (nestedScrollAxes and View.SCROLL_AXIS_VERTICAL) != 0 &&
      insideInvertedList() &&
      startNestedScroll(View.SCROLL_AXIS_VERTICAL)

  override fun onNestedPreScroll(target: View, dx: Int, dy: Int, consumed: IntArray) {
    listConsumed[0] = 0
    listConsumed[1] = 0
    if (dispatchNestedPreScroll(dx, -dy, listConsumed, null)) {
      consumed[0] += listConsumed[0]
      consumed[1] -= listConsumed[1]
    }
  }

  override fun onNestedScroll(target: View, dxConsumed: Int, dyConsumed: Int, dxUnconsumed: Int, dyUnconsumed: Int) {
    dispatchNestedScroll(dxConsumed, -dyConsumed, dxUnconsumed, -dyUnconsumed, null)
  }

  override fun onNestedPreFling(target: View, velocityX: Float, velocityY: Float): Boolean =
    dispatchNestedPreFling(velocityX, -velocityY)

  override fun onNestedFling(target: View, velocityX: Float, velocityY: Float, consumed: Boolean): Boolean =
    dispatchNestedFling(velocityX, -velocityY, consumed)

  private fun insideInvertedList(): Boolean {
    var ancestor = parent
    while (ancestor is View) {
      if (ancestor is InvertedWheelView) return ancestor.inverted
      ancestor = ancestor.parent
    }
    return false
  }

  // React Native measures and positions the content; LinearLayout must not lay it out again.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit
}
