package expo.modules.pulposhortcuts

import android.app.Activity
import android.graphics.Rect
import android.os.Bundle
import android.text.Selection
import android.text.Spannable
import android.view.ActionMode
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView
import java.lang.ref.WeakReference
import java.util.WeakHashMap

/**
 * Selection in the app's selectable text (chat messages), which a text view keeps, with its handles
 * and floating toolbar, until something inside it ends the selection.
 *
 * Text takes focus to be selected, away from the text field being typed in. Once its selection
 * ends, from its toolbar, a tap on it or a touch elsewhere in the chat, focus goes back to that
 * field, so typing carries on where it was.
 */
internal object TextSelection {
  /** Frames to wait for a message's text to become selectable after JavaScript asks for it. */
  private const val SELECT_ALL_FRAMES = 30

  /** Called with the view tag JavaScript asked to select all of, once that selection has ended. */
  var onSelectAllEnded: ((Int) -> Unit)? = null

  private class Selecting {
    /** The text field that had focus before this text took it. */
    var field: WeakReference<View>? = null
    /** The view JavaScript selected all of, while that selection lasts. */
    var viewTag: Int? = null
    /** Whether focus goes back to [field] when the selection ends; an app-wide clear leaves it. */
    var returnFocus = true
  }

  private val selecting = WeakHashMap<TextView, Selecting>()
  private var watchedWindow: WeakReference<View>? = null

  private val focusListener = ViewTreeObserver.OnGlobalFocusChangeListener { oldFocus, newFocus ->
    val previous = (oldFocus as? TextView)?.let { selecting.remove(it) }
    previous?.viewTag?.let { onSelectAllEnded?.invoke(it) }
    val text = selectableText(newFocus) ?: return@OnGlobalFocusChangeListener
    val field = when {
      oldFocus?.onCheckIsTextEditor() == true -> WeakReference(oldFocus)
      else -> previous?.field
    }
    selecting.getOrPut(text) { Selecting() }.field = field
    watchActionMode(text)
  }

  /** Follows focus in the activity's window, to learn where a selection took it from. */
  fun watch(activity: Activity) {
    val window = activity.window?.decorView ?: return
    if (watchedWindow?.get() === window) return
    unwatch()
    window.viewTreeObserver.addOnGlobalFocusChangeListener(focusListener)
    watchedWindow = WeakReference(window)
  }

  fun unwatch() {
    watchedWindow?.get()?.viewTreeObserver?.takeIf { it.isAlive }?.removeOnGlobalFocusChangeListener(focusListener)
    watchedWindow = null
  }

  /**
   * Ends the selection in the focused text, if there is one. Collapsing it closes the toolbar and
   * hides the handles; focus stays where it is, so nothing else is focused in its place.
   */
  fun clear(activity: Activity) {
    val text = selectedText(activity) ?: return
    selecting[text]?.returnFocus = false
    collapse(text)
  }

  /**
   * Ends the selection in the focused text for a touch at ([x], [y]) in the app's root view, in
   * density-independent pixels, unless the touch is on that text: a touch there adjusts or ends
   * the selection itself.
   */
  fun clearOutside(activity: Activity, x: Double, y: Double) {
    val text = selectedText(activity) ?: return
    val root = activity.findViewById<View>(android.R.id.content) ?: return
    val origin = Rect()
    val bounds = Rect()
    root.getGlobalVisibleRect(origin)
    val density = activity.resources.displayMetrics.density
    val touchX = origin.left + (x * density).toInt()
    val touchY = origin.top + (y * density).toInt()
    if (text.getGlobalVisibleRect(bounds) && bounds.contains(touchX, touchY)) return
    collapse(text)
  }

  /**
   * Selects all of the first selectable text inside [root], with handles and the selection toolbar,
   * as a long press would, and reports [viewTag] to [onSelectAllEnded] when that selection ends.
   * The text may still be rendering or turning selectable, so this retries for a few frames.
   */
  fun selectAll(root: View, viewTag: Int, framesLeft: Int = SELECT_ALL_FRAMES) {
    val text = findSelectableText(root)
    if (text == null) {
      if (framesLeft > 0 && root.isAttachedToWindow) {
        root.postOnAnimation { selectAll(root, viewTag, framesLeft - 1) }
      } else {
        onSelectAllEnded?.invoke(viewTag)
      }
      return
    }
    watchActionMode(text)
    selecting.getOrPut(text) { Selecting() }.viewTag = viewTag
    // The accessibility selection action is the public way to select text and start the selection
    // toolbar, the same one a long press shows.
    val range = Bundle().apply {
      putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 0)
      putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, text.text.length)
    }
    text.performAccessibilityAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, range)
    if (!text.hasSelection()) selectionEnded(text)
  }

  private fun collapse(text: TextView) {
    val content = text.text as? Spannable ?: return
    Selection.setSelection(content, text.selectionEnd)
  }

  private fun selectedText(activity: Activity): TextView? {
    watch(activity)
    val text = activity.currentFocus as? TextView ?: return null
    return text.takeIf { it.isTextSelectable && it.hasSelection() }
  }

  private fun selectionEnded(text: TextView) {
    val state = selecting[text] ?: return
    state.viewTag?.let { tag ->
      state.viewTag = null
      onSelectAllEnded?.invoke(tag)
    }
    val field = state.field?.get()
    if (!state.returnFocus || !text.isFocused || field == null) return
    if (field.isAttachedToWindow && field.isShown && field.isEnabled && field.isFocusable) field.requestFocus()
  }

  /** Learns when the text's selection toolbar closes, which is when its selection ends. */
  private fun watchActionMode(text: TextView) {
    val callback = text.customSelectionActionModeCallback
    if (callback is SelectionEndWatcher) return
    text.customSelectionActionModeCallback = SelectionEndWatcher(text, callback)
  }

  private class SelectionEndWatcher(
    private val text: TextView,
    private val delegate: ActionMode.Callback?,
  ) : ActionMode.Callback {
    override fun onCreateActionMode(mode: ActionMode?, menu: Menu?): Boolean {
      selecting[text]?.returnFocus = true
      return delegate?.onCreateActionMode(mode, menu) ?: true
    }

    override fun onPrepareActionMode(mode: ActionMode?, menu: Menu?): Boolean =
      delegate?.onPrepareActionMode(mode, menu) ?: true

    override fun onActionItemClicked(mode: ActionMode?, item: MenuItem?): Boolean =
      delegate?.onActionItemClicked(mode, item) ?: false

    override fun onDestroyActionMode(mode: ActionMode?) {
      delegate?.onDestroyActionMode(mode)
      // The toolbar also closes for a moment while a long press picks another word; the selection
      // has ended only if none is left once the platform has collapsed it.
      text.post { if (!text.hasSelection()) selectionEnded(text) }
    }
  }

  private fun selectableText(view: View?): TextView? =
    (view as? TextView)?.takeIf { it.isTextSelectable && !it.onCheckIsTextEditor() }

  private fun findSelectableText(view: View): TextView? = when (view) {
    is TextView -> view.takeIf { it.isTextSelectable && it.isAttachedToWindow && it.layout != null && it.text.isNotEmpty() }
    is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { index -> findSelectableText(view.getChildAt(index)) }
    else -> null
  }
}
