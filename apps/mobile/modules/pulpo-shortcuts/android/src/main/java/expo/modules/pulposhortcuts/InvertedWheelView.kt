package expo.modules.pulposhortcuts

import android.annotation.SuppressLint
import android.annotation.TargetApi
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import android.view.accessibility.AccessibilityNodeProvider
import android.widget.ScrollView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * Wraps a list drawn upside down (React Native's inverted list flips its scroll view), so input and
 * screen readers follow the list as it is seen. Touch drags are flipped with the view already; a
 * mouse wheel or touchpad, the scrolling keys and the reading order are not.
 */
@SuppressLint("ViewConstructor")
class InvertedWheelView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var inverted = false
    set(value) {
      if (field == value) return
      field = value
      updateReadingOrder()
    }

  private var orderedScrollView: ScrollView? = null
  private var orderedScrollViewDelegate: View.AccessibilityDelegate? = null
  private var orderedContent: ViewGroup? = null
  private var orderedContentImportance = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
  private val layoutListener = ViewTreeObserver.OnGlobalLayoutListener { updateReadingOrder() }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnGlobalLayoutListener(layoutListener)
    updateReadingOrder()
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnGlobalLayoutListener(layoutListener)
    releaseReadingOrder()
    super.onDetachedFromWindow()
  }

  override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
    if (!inverted || !isVerticalWheel(event)) return super.dispatchGenericMotionEvent(event)
    val flipped = verticallyFlipped(event)
    try {
      return super.dispatchGenericMotionEvent(flipped)
    } finally {
      flipped.recycle()
    }
  }

  /**
   * The rows are drawn upright inside the flipped list, so the focused row gets a key as it was
   * pressed. Only the list's own scrolling (arrows, Page Up/Down, Home/End, Space) is mirrored, so
   * Page Down still moves toward newer messages.
   */
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val mirrored = if (inverted) mirroredScrollKey(event) else null
    val scrollView = if (mirrored != null) findScrollView(this) else null
    if (mirrored == null || scrollView == null || !scrollView.hasFocus()) return super.dispatchKeyEvent(event)
    val content = scrollView.getChildAt(0)
    if (content != null && content.hasFocus() && content.dispatchKeyEvent(event)) return true
    return scrollView.executeKeyEvent(mirrored)
  }

  /**
   * Tab moves through each view group's children in their laid-out order, which in the flipped list
   * is newest first. The list's rows are handed over oldest first, as they appear on screen.
   */
  override fun addFocusables(views: ArrayList<View>, direction: Int, focusableMode: Int) {
    val start = views.size
    super.addFocusables(views, direction, focusableMode)
    val content = orderedContent ?: return
    val first = (start until views.size).firstOrNull { rowIn(content, views[it]) != null } ?: return
    val last = (start until views.size).last { rowIn(content, views[it]) != null }
    val rows = views.subList(first, last + 1)
    val reordered = rowsReversed(content, rows)
    rows.clear()
    rows.addAll(reordered)
  }

  /**
   * The list's rows are laid out newest first. Screen readers read them in that order unless told
   * otherwise, so the list content reports its rows to accessibility services oldest first, as they
   * appear on screen, and the list's scroll actions are mirrored to match: scrolling forward moves
   * toward newer messages.
   */
  private fun updateReadingOrder() {
    val scrollView = if (inverted) findScrollView(this) else null
    val content = scrollView?.getChildAt(0) as? ViewGroup
    if (scrollView === orderedScrollView && content === orderedContent) return
    releaseReadingOrder()
    if (scrollView == null || content == null) return
    orderedScrollView = scrollView
    orderedContent = content
    orderedContentImportance = content.importantForAccessibility
    // The content view must have a node of its own for its children's order to apply.
    content.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
    content.setAccessibilityDelegate(ReversedRowOrder)
    // The list keeps React Native's own delegate; it can only be read back, and wrapped, on Android 10+.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val original = scrollView.accessibilityDelegate
      orderedScrollViewDelegate = original
      scrollView.accessibilityDelegate = MirroredScrollActions(original)
    }
  }

  private fun releaseReadingOrder() {
    val scrollView = orderedScrollView
    val content = orderedContent
    orderedScrollView = null
    orderedContent = null
    if (content != null) {
      content.setAccessibilityDelegate(null)
      content.importantForAccessibility = orderedContentImportance
    }
    if (scrollView != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      scrollView.accessibilityDelegate = orderedScrollViewDelegate
    }
    orderedScrollViewDelegate = null
  }

  // React Native measures and positions the list; LinearLayout must not lay it out again.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit

  private object ReversedRowOrder : View.AccessibilityDelegate() {
    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
      super.onInitializeAccessibilityNodeInfo(host, info)
      val content = host as? ViewGroup ?: return
      val children = ArrayList<View>()
      content.addChildrenForAccessibility(children)
      if (children.size < 2) return
      for (child in children) info.removeChild(child)
      for (child in rowsReversed(content, children)) info.addChild(child)
    }
  }

  /** The list's own accessibility delegate, with its scroll actions mirrored as the list is drawn. */
  @TargetApi(Build.VERSION_CODES.Q)
  private class MirroredScrollActions(original: View.AccessibilityDelegate?) : View.AccessibilityDelegate() {
    private val original = original ?: View.AccessibilityDelegate()

    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
      original.onInitializeAccessibilityNodeInfo(host, info)
      val scrollActions = info.actionList.mapNotNull { action -> mirroredScrollAction(action.id)?.let { action to it } }
      for ((action, _) in scrollActions) info.removeAction(action)
      for ((_, mirrored) in scrollActions) info.addAction(mirrored)
    }

    override fun performAccessibilityAction(host: View, action: Int, args: Bundle?): Boolean =
      original.performAccessibilityAction(host, mirroredScrollAction(action)?.id ?: action, args)

    override fun sendAccessibilityEvent(host: View, eventType: Int) = original.sendAccessibilityEvent(host, eventType)

    override fun sendAccessibilityEventUnchecked(host: View, event: AccessibilityEvent) =
      original.sendAccessibilityEventUnchecked(host, event)

    override fun dispatchPopulateAccessibilityEvent(host: View, event: AccessibilityEvent): Boolean =
      original.dispatchPopulateAccessibilityEvent(host, event)

    override fun onPopulateAccessibilityEvent(host: View, event: AccessibilityEvent) =
      original.onPopulateAccessibilityEvent(host, event)

    override fun onInitializeAccessibilityEvent(host: View, event: AccessibilityEvent) =
      original.onInitializeAccessibilityEvent(host, event)

    override fun addExtraDataToAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo, extraDataKey: String, arguments: Bundle?) =
      original.addExtraDataToAccessibilityNodeInfo(host, info, extraDataKey, arguments)

    override fun onRequestSendAccessibilityEvent(host: ViewGroup, child: View, event: AccessibilityEvent): Boolean =
      original.onRequestSendAccessibilityEvent(host, child, event)

    override fun getAccessibilityNodeProvider(host: View): AccessibilityNodeProvider? = original.getAccessibilityNodeProvider(host)

    private fun mirroredScrollAction(id: Int): AccessibilityAction? = when (id) {
      AccessibilityNodeInfo.ACTION_SCROLL_FORWARD -> AccessibilityAction.ACTION_SCROLL_BACKWARD
      AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD -> AccessibilityAction.ACTION_SCROLL_FORWARD
      android.R.id.accessibilityActionScrollUp -> AccessibilityAction.ACTION_SCROLL_DOWN
      android.R.id.accessibilityActionScrollDown -> AccessibilityAction.ACTION_SCROLL_UP
      else -> null
    }
  }

  companion object {
    /** The list row (a child of `content`) that holds `view`, or null when `view` is outside the list. */
    internal fun rowIn(content: ViewGroup, view: View): View? {
      var current = view
      while (true) {
        val parent = current.parent as? View ?: return null
        if (parent === content) return current
        current = parent
      }
    }

    /** `views`, all inside `content`, with their rows in reverse order; each row keeps its views' order. */
    internal fun rowsReversed(content: ViewGroup, views: List<View>): List<View> {
      val rows = ArrayList<ArrayList<View>>()
      var currentRow: View? = null
      for (view in views) {
        val row = rowIn(content, view)
        if (rows.isEmpty() || row !== currentRow) {
          rows.add(ArrayList())
          currentRow = row
        }
        rows.last().add(view)
      }
      return rows.asReversed().flatten()
    }

    /** The first scroll view inside `view`: the list itself, inside its keyboard-inset wrapper. */
    internal fun findScrollView(view: View): ScrollView? {
      if (view is ScrollView) return view
      if (view !is ViewGroup) return null
      for (index in 0 until view.childCount) {
        findScrollView(view.getChildAt(index))?.let { return it }
      }
      return null
    }

    internal fun isVerticalWheel(event: MotionEvent): Boolean =
      event.actionMasked == MotionEvent.ACTION_SCROLL &&
        event.isFromSource(InputDevice.SOURCE_CLASS_POINTER) &&
        // Shift turns the wheel into horizontal scrolling, which the flip does not affect.
        (event.metaState and KeyEvent.META_SHIFT_ON) == 0 &&
        event.getAxisValue(MotionEvent.AXIS_VSCROLL) != 0f

    internal fun verticallyFlipped(event: MotionEvent): MotionEvent {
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

    /** The key that scrolls a flipped list the way `event` points, or null for keys that don't scroll it. */
    private fun mirroredScrollKey(event: KeyEvent): KeyEvent? {
      val keyCode = when (event.keyCode) {
        KeyEvent.KEYCODE_DPAD_UP -> KeyEvent.KEYCODE_DPAD_DOWN
        KeyEvent.KEYCODE_DPAD_DOWN -> KeyEvent.KEYCODE_DPAD_UP
        KeyEvent.KEYCODE_PAGE_UP -> KeyEvent.KEYCODE_PAGE_DOWN
        KeyEvent.KEYCODE_PAGE_DOWN -> KeyEvent.KEYCODE_PAGE_UP
        KeyEvent.KEYCODE_MOVE_HOME -> KeyEvent.KEYCODE_MOVE_END
        KeyEvent.KEYCODE_MOVE_END -> KeyEvent.KEYCODE_MOVE_HOME
        KeyEvent.KEYCODE_SPACE -> KeyEvent.KEYCODE_SPACE
        else -> return null
      }
      // Space pages down and Shift+Space up: mirror it by toggling Shift.
      val shift = KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON or KeyEvent.META_SHIFT_RIGHT_ON
      val metaState = when {
        keyCode != KeyEvent.KEYCODE_SPACE -> event.metaState
        event.isShiftPressed -> event.metaState and shift.inv()
        else -> event.metaState or KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON
      }
      return KeyEvent(
        event.downTime, event.eventTime, event.action, keyCode, event.repeatCount, metaState,
        event.deviceId, event.scanCode, event.flags, event.source,
      )
    }
  }
}
