package expo.modules.pulposhortcuts

import android.annotation.SuppressLint
import android.content.Context
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * Keeps a tap on the selectable text inside it from focusing that text, which would take input
 * from the text field being typed in while the keyboard stays up. A long press or double tap
 * selects, and focuses, the text before the finger lifts, and a mouse drag has selected it by
 * then, so only a touch that lifts with nothing selected is kept from moving focus.
 */
@SuppressLint("ViewConstructor")
class TapFocusGuardView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked != MotionEvent.ACTION_UP || hasSelectedText(this)) return super.dispatchTouchEvent(event)
    val focusability = descendantFocusability
    descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
    try {
      return super.dispatchTouchEvent(event)
    } finally {
      descendantFocusability = focusability
    }
  }

  private fun hasSelectedText(view: View): Boolean = when (view) {
    is TextView -> view.hasSelection()
    is ViewGroup -> (0 until view.childCount).any { index -> hasSelectedText(view.getChildAt(index)) }
    else -> false
  }

  // React Native measures and positions the content; LinearLayout must not lay it out again.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit
}
