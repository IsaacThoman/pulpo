package expo.modules.pulposcreensurface

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Rect
import android.os.Build
import android.view.InputDevice
import android.view.MotionEvent
import android.view.WindowInsets
import android.view.WindowInsetsController
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.math.min
import kotlin.math.roundToInt

/** How far in from each side the system's Back swipe is kept off the picture. */
private const val EDGE_EXCLUSION_DP = 48
/** The most of each side Android lets an app keep from its gestures. */
private const val EDGE_EXCLUSION_MAX_HEIGHT_DP = 200

/**
 * Wraps the workspace viewer's picture. While the user works on the screen, a swipe that starts
 * near a side of the picture stays on it instead of becoming the system's Back (`excludeEdges`);
 * the system bars of the viewer's window can be hidden until swiped in (`immersive`); and a mouse's
 * wheel or touchpad scrolling and its right button over the picture are reported (`pointer`):
 * `onWheel` with the point in points and the wheel's own steps, `onSecondaryClick` with the point.
 * Gesture handlers only see a mouse's main button, and nothing scrolls the picture itself.
 */
@SuppressLint("ViewConstructor")
class ScreenSurfaceView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onWheel by EventDispatcher()
  private val onSecondaryClick by EventDispatcher()

  var excludeEdges = false
    set(value) {
      field = value
      updateEdgeExclusion()
    }

  var immersive = false
    set(value) {
      if (field == value) return
      field = value
      updateSystemBars()
    }

  var pointer = false

  /** A right-button press reported here, whose events nothing else should act on. */
  private var secondaryPress = false

  /** Whether this view hid the window's bars, so it shows them again only then. */
  private var hidBars = false

  // React Native measures and positions the picture; LinearLayout must not lay it out again.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) = Unit

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    updateEdgeExclusion()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    updateSystemBars()
  }

  override fun onDetachedFromWindow() {
    // The viewer's window stays when only the picture goes, and must get its bars back.
    if (hidBars && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      windowInsetsController?.show(WindowInsets.Type.systemBars())
      hidBars = false
    }
    super.onDetachedFromWindow()
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    // Back from a dialog or another app, the window may have shown its bars again.
    if (hasWindowFocus && immersive) updateSystemBars()
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    if (
      pointer &&
      event.actionMasked == MotionEvent.ACTION_DOWN &&
      event.getToolType(0) == MotionEvent.TOOL_TYPE_MOUSE &&
      event.isButtonPressed(MotionEvent.BUTTON_SECONDARY)
    ) {
      val density = resources.displayMetrics.density
      secondaryPress = true
      onSecondaryClick(mapOf("x" to event.x / density, "y" to event.y / density))
    }
    if (secondaryPress) {
      val action = event.actionMasked
      if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) secondaryPress = false
      return true
    }
    return super.dispatchTouchEvent(event)
  }

  override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
    if (
      pointer &&
      event.actionMasked == MotionEvent.ACTION_SCROLL &&
      event.isFromSource(InputDevice.SOURCE_CLASS_POINTER)
    ) {
      val density = resources.displayMetrics.density
      onWheel(
        mapOf(
          "x" to event.x / density,
          "y" to event.y / density,
          "horizontal" to event.getAxisValue(MotionEvent.AXIS_HSCROLL),
          "vertical" to event.getAxisValue(MotionEvent.AXIS_VSCROLL),
        ),
      )
      return true
    }
    return super.dispatchGenericMotionEvent(event)
  }

  private fun updateEdgeExclusion() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    if (!excludeEdges || width <= 0 || height <= 0) {
      systemGestureExclusionRects = emptyList()
      return
    }
    val density = resources.displayMetrics.density
    val edge = min(width / 2, (EDGE_EXCLUSION_DP * density).roundToInt())
    val tall = min(height, (EDGE_EXCLUSION_MAX_HEIGHT_DP * density).roundToInt())
    val top = (height - tall) / 2
    systemGestureExclusionRects = listOf(
      Rect(0, top, edge, top + tall),
      Rect(width - edge, top, width, top + tall),
    )
  }

  private fun updateSystemBars() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
    // The controller of the window this view is in: the viewer's own, not the app's behind it.
    val controller = windowInsetsController ?: return
    if (immersive) {
      controller.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      controller.hide(WindowInsets.Type.systemBars())
      hidBars = true
    } else if (hidBars) {
      controller.show(WindowInsets.Type.systemBars())
      hidBars = false
    }
  }
}
