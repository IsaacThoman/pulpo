package expo.modules.pulposhortcuts

import android.app.Activity
import android.os.Bundle
import android.text.Selection
import android.text.Spannable
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView

/**
 * Selection in the app's selectable text (chat messages), which a text view keeps, with its handles
 * and floating toolbar, until something inside it ends the selection.
 */
internal object TextSelection {
  /** Frames to wait for a message's text to become selectable after JavaScript asks for it. */
  private const val SELECT_ALL_FRAMES = 30

  /**
   * Ends the selection in the focused text, if there is one. Collapsing it closes the toolbar and
   * hides the handles; focus stays where it is, so nothing else is focused in its place.
   */
  fun clear(activity: Activity) {
    val text = activity.currentFocus as? TextView ?: return
    if (!text.isTextSelectable || !text.hasSelection()) return
    val content = text.text as? Spannable ?: return
    Selection.setSelection(content, text.selectionEnd)
  }

  /**
   * Selects all of the first selectable text inside [root], with handles and the selection toolbar,
   * as a long press would. The text may still be rendering or turning selectable, so this retries
   * for a few frames.
   */
  fun selectAll(root: View, framesLeft: Int = SELECT_ALL_FRAMES) {
    val text = selectableText(root)
    if (text == null) {
      if (framesLeft > 0 && root.isAttachedToWindow) root.postOnAnimation { selectAll(root, framesLeft - 1) }
      return
    }
    // The accessibility selection action is the public way to select text and start the selection
    // toolbar, the same one a long press shows.
    val range = Bundle().apply {
      putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 0)
      putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, text.text.length)
    }
    text.performAccessibilityAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, range)
  }

  private fun selectableText(view: View): TextView? = when (view) {
    is TextView -> view.takeIf { it.isTextSelectable && it.isAttachedToWindow && it.layout != null && it.text.isNotEmpty() }
    is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { index -> selectableText(view.getChildAt(index)) }
    else -> null
  }
}
