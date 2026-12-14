package expo.modules.pulposhortcuts

import android.annotation.SuppressLint
import android.content.Context
import android.view.ViewGroup
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * Keeps keyboard focus (Tab, the arrow keys) out of content that stays mounted while it is hidden,
 * such as the closed chats drawer. Hiding it from touch and screen readers leaves it focusable.
 */
@SuppressLint("ViewConstructor")
class FocusGateView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val openFocusability = descendantFocusability

  fun setClosed(closed: Boolean) {
    descendantFocusability = if (closed) ViewGroup.FOCUS_BLOCK_DESCENDANTS else openFocusability
    if (closed) findFocus()?.clearFocus()
  }

  // React Native measures and positions the content; LinearLayout must not lay it out again.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit
}
