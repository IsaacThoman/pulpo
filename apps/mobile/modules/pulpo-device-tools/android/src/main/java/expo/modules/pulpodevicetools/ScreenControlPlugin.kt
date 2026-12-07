package expo.modules.pulpodevicetools

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Full-phone screen inspection and touch control backed by [PulpoAccessibilityService].
 * Mirrors Pulpo's desktop Computer Use (`app_view` / `app_click` / `app_type` / `app_scroll`):
 * every tool returns the updated numbered UI element tree and a downscaled JPEG screenshot.
 */
class ScreenControlPlugin : PhoneToolPlugin {
  override val supportedTools: Set<String> = setOf(
    "phone_screen_view",
    "phone_screen_tap",
    "phone_screen_type",
    "phone_screen_swipe",
    "phone_screen_action",
  )

  private data class CapturedElement(
    val index: Int,
    val depth: Int,
    val role: String,
    val label: String?,
    val value: String?,
    val resourceId: String?,
    val displayBounds: Rect,
    val clickable: Boolean,
    val editable: Boolean,
    val scrollable: Boolean,
    val checked: Boolean?,
    val focused: Boolean,
    val enabled: Boolean,
  )

  private data class ScreenSnapshot(
    val packageName: String,
    val appLabel: String,
    val displayWidth: Int,
    val displayHeight: Int,
    val imageWidth: Int,
    val imageHeight: Int,
    val elements: List<CapturedElement>,
    val truncated: Boolean,
  )

  @Volatile
  private var lastSnapshot: ScreenSnapshot? = null

  override fun execute(tool: String, args: Map<String, Any?>, toolContext: PhoneToolContext): PhoneToolResult {
    val context = toolContext.context
    if (!PulpoAccessibilityService.isEnabled(context)) {
      return PhoneToolResult.Failure(
        "permission_denied",
        "Screen control is not enabled. Turn on Pulpo under Android Accessibility settings (Settings → Assistant & Phone → Screen control).",
      )
    }
    val service = PulpoAccessibilityService.connected
      ?: return PhoneToolResult.Failure(
        "unavailable",
        "Android Accessibility is enabled for Pulpo, but the service isn't connected yet. Toggle it off and back on if this persists.",
      )

    return when (tool) {
      "phone_screen_view" -> {
        val includeScreenshot = ToolArgs.bool(args, "includeScreenshot") ?: true
        captureAndFormat(service, context, note = null, includeScreenshot = includeScreenshot)
      }
      "phone_screen_tap" -> performTap(service, context, args)
      "phone_screen_type" -> performType(service, context, args)
      "phone_screen_swipe" -> performSwipe(service, context, args)
      "phone_screen_action" -> performGlobalAction(service, context, args)
      else -> PhoneToolResult.Failure("unsupported", "Unsupported screen control tool: $tool")
    }
  }

  private fun performTap(
    service: PulpoAccessibilityService,
    context: Context,
    args: Map<String, Any?>,
  ): PhoneToolResult {
    val elementIndex = ToolArgs.int(args, "element")
    val xArg = ToolArgs.double(args, "x")
    val yArg = ToolArgs.double(args, "y")
    val longPress = ToolArgs.bool(args, "longPress") ?: false

    if (elementIndex == null && (xArg == null || yArg == null)) {
      return PhoneToolResult.Failure("invalid_arguments", "Give an element number from phone_screen_view, or both x and y coordinates.")
    }

    val snapshot = lastSnapshot ?: captureSnapshotOnly(service, context)
    val tapPoint: Pair<Float, Float>
    val note: String

    if (elementIndex != null) {
      val element = snapshot?.elements?.firstOrNull { it.index == elementIndex }
        ?: return PhoneToolResult.Failure(
          "not_found",
          "Element [$elementIndex] was not found in the last screen view. Call phone_screen_view to refresh.",
        )
      tapPoint = element.displayBounds.exactCenterX() to element.displayBounds.exactCenterY()
      val desc = element.label?.let { " \"$it\"" }.orEmpty()
      note = "${if (longPress) "Long-pressed" else "Tapped"} [$elementIndex] ${element.role}$desc."
    } else {
      val mapped = mapScreenshotPoint(snapshot, xArg!!, yArg!!, context)
      tapPoint = mapped
      note = "${if (longPress) "Long-pressed" else "Tapped"} (${xArg.roundToInt()}, ${yArg.roundToInt()})."
    }

    val ok = service.dispatchTap(tapPoint.first, tapPoint.second, longPress)
    if (!ok) {
      return PhoneToolResult.Failure("execution_failed", "Android did not complete the touch gesture.")
    }
    Thread.sleep(POST_TAP_SETTLE_MS)
    return captureAndFormat(service, context, note = note, includeScreenshot = true)
  }

  private fun performType(
    service: PulpoAccessibilityService,
    context: Context,
    args: Map<String, Any?>,
  ): PhoneToolResult {
    val text = ToolArgs.rawString(args, "text")
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: text.")
    val elementIndex = ToolArgs.int(args, "element")
    val submit = ToolArgs.bool(args, "submit") ?: false

    val root = service.targetRootNode()
      ?: return PhoneToolResult.Failure("unavailable", "No active screen window is available to type into.")

    val targetNode: AccessibilityNodeInfo? = if (elementIndex != null) {
      val element = lastSnapshot?.elements?.firstOrNull { it.index == elementIndex }
        ?: return PhoneToolResult.Failure(
          "not_found",
          "Element [$elementIndex] was not found in the last screen view. Call phone_screen_view to refresh.",
        )
      findNodeMatchingBounds(root, element.displayBounds, preferEditable = true)
    } else {
      root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: findFirstEditable(root)
    }

    if (targetNode == null) {
      return PhoneToolResult.Failure(
        "not_found",
        "No editable text field is focused. Tap a text field first or pass its element number.",
      )
    }

    // Focus the field first so apps that initialize input on focus accept ACTION_SET_TEXT cleanly.
    targetNode.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
    targetNode.performAction(AccessibilityNodeInfo.ACTION_CLICK)
    val setBundle = Bundle().apply {
      putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
    }
    val setOk = targetNode.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, setBundle)
    if (!setOk) {
      return PhoneToolResult.Failure("execution_failed", "Could not set text on the target field.")
    }
    if (submit && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      targetNode.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
    }
    Thread.sleep(POST_TYPE_SETTLE_MS)
    val suffix = if (submit) " and submitted" else ""
    return captureAndFormat(service, context, note = "Entered text$suffix.", includeScreenshot = true)
  }

  private fun performSwipe(
    service: PulpoAccessibilityService,
    context: Context,
    args: Map<String, Any?>,
  ): PhoneToolResult {
    val direction = ToolArgs.string(args, "direction")?.lowercase()
    val elementIndex = ToolArgs.int(args, "element")
    val fromX = ToolArgs.double(args, "fromX", "from_x")
    val fromY = ToolArgs.double(args, "fromY", "from_y")
    val toX = ToolArgs.double(args, "toX", "to_x")
    val toY = ToolArgs.double(args, "toY", "to_y")
    val durationMs = (ToolArgs.long(args, "durationMs") ?: DEFAULT_SWIPE_DURATION_MS).coerceIn(50L, 2_000L)

    val snapshot = lastSnapshot ?: captureSnapshotOnly(service, context)
    val metrics = context.resources.displayMetrics
    val displayW = snapshot?.displayWidth ?: metrics.widthPixels
    val displayH = snapshot?.displayHeight ?: metrics.heightPixels

    val startPoint: Pair<Float, Float>
    val endPoint: Pair<Float, Float>
    val note: String

    if (fromX != null && fromY != null && toX != null && toY != null) {
      startPoint = mapScreenshotPoint(snapshot, fromX, fromY, context)
      endPoint = mapScreenshotPoint(snapshot, toX, toY, context)
      note = "Swiped from (${fromX.roundToInt()},${fromY.roundToInt()}) to (${toX.roundToInt()},${toY.roundToInt()})."
    } else if (direction != null) {
      val box = elementIndex?.let { idx ->
        snapshot?.elements?.firstOrNull { it.index == idx }?.displayBounds
      } ?: Rect(0, 0, displayW, displayH)
      val cx = box.exactCenterX()
      val cy = box.exactCenterY()
      val spanY = max(120f, box.height() * 0.55f)
      val spanX = max(120f, box.width() * 0.65f)
      when (direction) {
        // "down" reveals content further down the page (finger drags upward).
        "down" -> {
          startPoint = cx to (cy + spanY / 2f).coerceAtMost(displayH - 40f)
          endPoint = cx to (cy - spanY / 2f).coerceAtLeast(40f)
        }
        "up" -> {
          startPoint = cx to (cy - spanY / 2f).coerceAtLeast(40f)
          endPoint = cx to (cy + spanY / 2f).coerceAtMost(displayH - 40f)
        }
        "right" -> {
          startPoint = (cx + spanX / 2f).coerceAtMost(displayW - 40f) to cy
          endPoint = (cx - spanX / 2f).coerceAtLeast(40f) to cy
        }
        "left" -> {
          startPoint = (cx - spanX / 2f).coerceAtLeast(40f) to cy
          endPoint = (cx + spanX / 2f).coerceAtMost(displayW - 40f) to cy
        }
        else -> return PhoneToolResult.Failure("invalid_arguments", "direction must be up, down, left, or right.")
      }
      note = "Scrolled $direction."
    } else {
      return PhoneToolResult.Failure("invalid_arguments", "Provide a direction (up/down/left/right) or fromX/fromY/toX/toY coordinates.")
    }

    val ok = service.dispatchSwipe(startPoint.first, startPoint.second, endPoint.first, endPoint.second, durationMs)
    if (!ok) {
      return PhoneToolResult.Failure("execution_failed", "Android did not complete the swipe gesture.")
    }
    Thread.sleep(POST_SWIPE_SETTLE_MS)
    return captureAndFormat(service, context, note = note, includeScreenshot = true)
  }

  private fun performGlobalAction(
    service: PulpoAccessibilityService,
    context: Context,
    args: Map<String, Any?>,
  ): PhoneToolResult {
    val actionName = ToolArgs.string(args, "action")?.lowercase()
      ?: return PhoneToolResult.Failure("invalid_arguments", "Missing required argument: action.")

    val globalAction = when (actionName) {
      "back" -> AccessibilityService.GLOBAL_ACTION_BACK
      "home" -> AccessibilityService.GLOBAL_ACTION_HOME
      "recents" -> AccessibilityService.GLOBAL_ACTION_RECENTS
      "notifications" -> AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS
      "quick_settings" -> AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS
      "lock_screen" -> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
          return PhoneToolResult.Failure("unsupported", "Locking the screen requires Android 9 or newer.")
        }
        AccessibilityService.GLOBAL_ACTION_LOCK_SCREEN
      }
      "take_screenshot" -> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
          return PhoneToolResult.Failure("unsupported", "Taking a system screenshot requires Android 9 or newer.")
        }
        AccessibilityService.GLOBAL_ACTION_TAKE_SCREENSHOT
      }
      else -> return PhoneToolResult.Failure("invalid_arguments", "Unsupported action: $actionName")
    }

    val ok = service.performGlobalAction(globalAction)
    if (!ok) {
      return PhoneToolResult.Failure("execution_failed", "Android rejected global action \"$actionName\".")
    }
    if (actionName == "lock_screen") {
      return PhoneToolResult.Success(text = "Locked the screen.", data = mapOf("action" to actionName))
    }
    Thread.sleep(POST_TAP_SETTLE_MS)
    return captureAndFormat(service, context, note = "Performed $actionName.", includeScreenshot = true)
  }

  private fun captureSnapshotOnly(service: PulpoAccessibilityService, context: Context): ScreenSnapshot? {
    val metrics = context.resources.displayMetrics
    val displayW = metrics.widthPixels.coerceAtLeast(1)
    val displayH = metrics.heightPixels.coerceAtLeast(1)
    val root = service.targetRootNode() ?: return null
    val pkg = root.packageName?.toString().orEmpty()
    val appLabel = if (pkg.isNotEmpty()) ScreenTimePlugin.appLabel(context.packageManager, pkg) else "Screen"
    val (elements, truncated) = collectElements(root)
    return ScreenSnapshot(
      packageName = pkg,
      appLabel = appLabel,
      displayWidth = displayW,
      displayHeight = displayH,
      imageWidth = displayW,
      imageHeight = displayH,
      elements = elements,
      truncated = truncated,
    ).also { lastSnapshot = it }
  }

  private fun captureAndFormat(
    service: PulpoAccessibilityService,
    context: Context,
    note: String?,
    includeScreenshot: Boolean,
  ): PhoneToolResult {
    val screenshot = if (includeScreenshot) service.captureScreenshot(MAX_IMAGE_EDGE) else null
    val metrics = context.resources.displayMetrics
    val displayW = screenshot?.displayWidth ?: metrics.widthPixels.coerceAtLeast(1)
    val displayH = screenshot?.displayHeight ?: metrics.heightPixels.coerceAtLeast(1)
    val imgW = screenshot?.width ?: displayW
    val imgH = screenshot?.height ?: displayH

    val root = service.targetRootNode()
    val pkg = root?.packageName?.toString().orEmpty()
    val appLabel = if (pkg.isNotEmpty()) ScreenTimePlugin.appLabel(context.packageManager, pkg) else "Screen"
    val (elements, truncated) = if (root != null) collectElements(root) else (emptyList<CapturedElement>() to false)

    val snapshot = ScreenSnapshot(
      packageName = pkg,
      appLabel = appLabel,
      displayWidth = displayW,
      displayHeight = displayH,
      imageWidth = imgW,
      imageHeight = imgH,
      elements = elements,
      truncated = truncated,
    )
    lastSnapshot = snapshot

    val scaleX = imgW.toFloat() / displayW.toFloat()
    val scaleY = imgH.toFloat() / displayH.toFloat()

    val lines = mutableListOf<String>()
    if (note != null) lines.add(note)
    lines.add("App: $appLabel${if (pkg.isNotEmpty()) " ($pkg)" else ""}")
    if (screenshot != null) {
      lines.add("The picture is ${imgW}×${imgH} pixels. Coordinates and boxes below (x,y width×height) are in its pixels from the top-left corner.")
    } else {
      lines.add("Screen size is ${displayW}×${displayH} pixels (screenshot unavailable on this screen or Android version). Coordinates and boxes below are in pixels from the top-left corner.")
    }

    if (elements.isEmpty()) {
      lines.add("No interactive or labeled elements were reported by Accessibility for this screen.")
    } else {
      lines.add("")
      lines.add("Elements:")
      var usedChars = 0
      var listed = 0
      for (el in elements) {
        val sx = (el.displayBounds.left * scaleX).roundToInt()
        val sy = (el.displayBounds.top * scaleY).roundToInt()
        val sw = max(1, (el.displayBounds.width() * scaleX).roundToInt())
        val sh = max(1, (el.displayBounds.height() * scaleY).roundToInt())
        val line = formatElementLine(el, sx, sy, sw, sh)
        if (usedChars + line.length > MAX_ELEMENTS_CHARS) break
        lines.add(line)
        usedChars += line.length + 1
        listed += 1
      }
      if (truncated || listed < elements.size) {
        lines.add("More elements were omitted. Scroll or use coordinates from the picture for anything not listed.")
      }
    }

    val imagePayload = screenshot?.let {
      mapOf(
        "mimeType" to "image/jpeg",
        "data" to it.base64Jpeg,
        "width" to it.width,
        "height" to it.height,
      )
    }

    return PhoneToolResult.Success(
      text = lines.joinToString("\n"),
      data = mapOf(
        "app" to appLabel,
        "package" to pkg,
        "elementCount" to elements.size,
        "truncated" to truncated,
        "width" to imgW,
        "height" to imgH,
      ),
      image = imagePayload,
    )
  }

  private fun formatElementLine(el: CapturedElement, x: Int, y: Int, w: Int, h: Int): String {
    val indent = "  ".repeat(el.depth.coerceAtMost(MAX_INDENT))
    val parts = mutableListOf("$indent[${el.index}] ${el.role}")
    el.label?.let { parts.add("\"${escapeQuotes(it)}\"") }
    el.value?.let { parts.add("= \"${escapeQuotes(it)}\"") }
    val flags = buildList {
      if (el.editable) add("editable")
      if (el.clickable) add("clickable")
      if (el.scrollable) add("scrollable")
      if (el.checked == true) add("checked")
      if (el.checked == false) add("unchecked")
      if (el.focused) add("focused")
      if (!el.enabled) add("disabled")
    }
    if (flags.isNotEmpty()) parts.add("(${flags.joinToString(", ")})")
    parts.add("($x,$y ${w}×${h})")
    return parts.joinToString(" ")
  }

  private fun collectElements(root: AccessibilityNodeInfo): Pair<List<CapturedElement>, Boolean> {
    val collected = mutableListOf<CapturedElement>()
    var truncated = false

    fun walk(node: AccessibilityNodeInfo, depth: Int) {
      if (collected.size >= MAX_ELEMENTS) {
        truncated = true
        return
      }
      if (!node.isVisibleToUser) return

      val rect = Rect()
      node.getBoundsInScreen(rect)
      val hasSize = rect.width() > 0 && rect.height() > 0
      val rawText = node.text?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.take(MAX_TEXT_LEN)
      val contentDesc = node.contentDescription?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.take(MAX_TEXT_LEN)
      val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        node.hintText?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.take(MAX_TEXT_LEN)
      } else null

      val isEditable = node.isEditable
      val isClickable = node.isClickable
      val isScrollable = node.isScrollable
      val isCheckable = node.isCheckable
      val label = if (isEditable) (contentDesc ?: hint) else (contentDesc ?: rawText)
      val value = if (isEditable) rawText else if (contentDesc != null && rawText != null && rawText != contentDesc) rawText else null

      val interesting = hasSize && (
        isClickable || isEditable || isScrollable || isCheckable || label != null || value != null
      )

      if (interesting) {
        val shortClass = node.className?.toString()?.substringAfterLast('.')?.ifBlank { "View" } ?: "View"
        collected.add(
          CapturedElement(
            index = collected.size + 1,
            depth = depth,
            role = shortClass,
            label = label,
            value = value,
            resourceId = node.viewIdResourceName?.substringAfterLast('/'),
            displayBounds = rect,
            clickable = isClickable,
            editable = isEditable,
            scrollable = isScrollable,
            checked = if (isCheckable) node.isChecked else null,
            focused = node.isFocused,
            enabled = node.isEnabled,
          ),
        )
      }

      val childDepth = if (interesting) depth + 1 else depth
      for (i in 0 until node.childCount) {
        if (collected.size >= MAX_ELEMENTS) {
          truncated = true
          return
        }
        val child = node.getChild(i) ?: continue
        walk(child, childDepth)
      }
    }

    walk(root, 0)
    return collected to truncated
  }

  private fun findNodeMatchingBounds(
    root: AccessibilityNodeInfo,
    targetBounds: Rect,
    preferEditable: Boolean,
  ): AccessibilityNodeInfo? {
    var bestMatch: AccessibilityNodeInfo? = null

    fun walk(node: AccessibilityNodeInfo) {
      if (!node.isVisibleToUser) return
      val rect = Rect()
      node.getBoundsInScreen(rect)
      if (rect == targetBounds) {
        if (!preferEditable || node.isEditable) {
          bestMatch = node
          return
        }
        if (bestMatch == null) bestMatch = node
      }
      for (i in 0 until node.childCount) {
        val child = node.getChild(i) ?: continue
        walk(child)
        if (bestMatch != null && (!preferEditable || bestMatch!!.isEditable)) return
      }
    }

    walk(root)
    return bestMatch
  }

  private fun findFirstEditable(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
    if (root.isVisibleToUser && root.isEditable) return root
    for (i in 0 until root.childCount) {
      val child = root.getChild(i) ?: continue
      findFirstEditable(child)?.let { return it }
    }
    return null
  }

  private fun mapScreenshotPoint(
    snapshot: ScreenSnapshot?,
    x: Double,
    y: Double,
    context: Context,
  ): Pair<Float, Float> {
    if (snapshot != null && snapshot.imageWidth > 0 && snapshot.imageHeight > 0) {
      val dx = (x * snapshot.displayWidth.toDouble() / snapshot.imageWidth.toDouble()).toFloat()
      val dy = (y * snapshot.displayHeight.toDouble() / snapshot.imageHeight.toDouble()).toFloat()
      return dx.coerceIn(0f, snapshot.displayWidth.toFloat()) to dy.coerceIn(0f, snapshot.displayHeight.toFloat())
    }
    val metrics = context.resources.displayMetrics
    return x.toFloat().coerceIn(0f, metrics.widthPixels.toFloat()) to y.toFloat().coerceIn(0f, metrics.heightPixels.toFloat())
  }

  private fun escapeQuotes(value: String): String =
    value.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", " ")

  private companion object {
    const val MAX_ELEMENTS = 250
    const val MAX_ELEMENTS_CHARS = 24_000
    const val MAX_INDENT = 6
    const val MAX_TEXT_LEN = 160
    const val MAX_IMAGE_EDGE = 1_080
    const val DEFAULT_SWIPE_DURATION_MS = 320L
    const val POST_TAP_SETTLE_MS = 400L
    const val POST_TYPE_SETTLE_MS = 350L
    const val POST_SWIPE_SETTLE_MS = 450L
  }
}
