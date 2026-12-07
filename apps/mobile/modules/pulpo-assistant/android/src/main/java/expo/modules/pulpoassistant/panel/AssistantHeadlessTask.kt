package expo.modules.pulpoassistant.panel

import android.content.Context
import android.os.SystemClock
import android.util.Log
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import java.lang.ref.WeakReference

/**
 * Keeps exactly one `PulpoAssistantSession` headless JS task alive while the native panel is
 * showing. Mirrors `HeadlessJsTaskService` (bridgeless path) without a Service: the panel host
 * (VoiceInteractionSession or the assist Activity) already keeps the process in the foreground.
 *
 * The task never times out natively; JS resolves it after it receives `session_end`.
 */
internal object AssistantHeadlessTask : HeadlessJsTaskEventListener {
  const val TASK_NAME = "PulpoAssistantSession"
  private const val TAG = "PulpoAssistant"
  private const val PENDING_START_STALE_MS = 15_000L

  private var taskId: Int? = null
  private var taskContext: WeakReference<ReactContext>? = null
  private var pendingStartAt: Long = 0L
  private val listenedContexts = java.util.WeakHashMap<ReactContext, Boolean>()

  /** True while our task is registered as active in a live React context. */
  fun isRunning(): Boolean {
    val id = taskId ?: return false
    val ctx = taskContext?.get() ?: return false
    if (!ctx.hasActiveReactInstance()) return false
    return HeadlessJsTaskContext.getInstance(ctx).isTaskRunning(id)
  }

  /**
   * Starts the task if it isn't already running (or starting). Returns false only when the app
   * isn't a [ReactApplication] with a ReactHost, i.e. JS can never come up from here.
   * Must be called on the UI thread.
   */
  fun ensureRunning(context: Context, source: String): Boolean {
    UiThreadUtil.assertOnUiThread()
    if (isRunning()) return true
    val now = SystemClock.elapsedRealtime()
    if (pendingStartAt != 0L && now - pendingStartAt < PENDING_START_STALE_MS) return true

    val reactHost = (context.applicationContext as? ReactApplication)?.reactHost ?: run {
      Log.w(TAG, "Application has no ReactHost; cannot start $TASK_NAME")
      return false
    }

    val current = reactHost.currentReactContext
    if (current != null && current.hasActiveReactInstance()) {
      pendingStartAt = 0L
      return startIn(current, source)
    }

    pendingStartAt = now
    val listener = object : ReactInstanceEventListener {
      override fun onReactContextInitialized(context: ReactContext) {
        reactHost.removeReactInstanceEventListener(this)
        UiThreadUtil.runOnUiThread { onContextReady(context, source) }
      }
    }
    reactHost.addReactInstanceEventListener(listener)
    runCatching { reactHost.start() }.onFailure {
      Log.w(TAG, "ReactHost.start() failed", it)
      pendingStartAt = 0L
    }
    // If the instance finished initializing between the check above and adding the listener,
    // the listener never fires; pick the context up directly.
    UiThreadUtil.runOnUiThread {
      val ready = reactHost.currentReactContext
      if (pendingStartAt != 0L && ready != null && ready.hasActiveReactInstance()) {
        reactHost.removeReactInstanceEventListener(listener)
        onContextReady(ready, source)
      }
    }
    return true
  }

  private fun onContextReady(context: ReactContext, source: String) {
    pendingStartAt = 0L
    // The panel may have been dismissed while JS was booting.
    if (AssistantPanelController.wantsHeadlessTask() && !isRunning()) {
      startIn(context, source)
    }
  }

  private fun startIn(reactContext: ReactContext, source: String): Boolean {
    return runCatching {
      val tasks = HeadlessJsTaskContext.getInstance(reactContext)
      if (listenedContexts.put(reactContext, true) == null) {
        tasks.addTaskEventListener(this)
      }
      val data = Arguments.createMap().apply { putString("source", source) }
      val id = tasks.startTask(
        HeadlessJsTaskConfig(
          TASK_NAME,
          data,
          0L, // No native timeout: JS resolves the task on `session_end`.
          true, // The app's own JS may already be in the foreground.
        ),
      )
      taskId = id
      taskContext = WeakReference(reactContext)
      true
    }.getOrElse {
      Log.w(TAG, "Failed to start $TASK_NAME", it)
      false
    }
  }

  override fun onHeadlessJsTaskStart(taskId: Int) = Unit

  override fun onHeadlessJsTaskFinish(taskId: Int) {
    if (taskId != this.taskId) return
    this.taskId = null
    taskContext = null
    AssistantPanelController.onHeadlessTaskFinished()
  }
}
