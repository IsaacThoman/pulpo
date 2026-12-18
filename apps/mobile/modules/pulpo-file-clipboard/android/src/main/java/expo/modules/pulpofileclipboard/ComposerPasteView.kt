package expo.modules.pulpofileclipboard

import android.annotation.SuppressLint
import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import androidx.core.view.ContentInfoCompat
import androidx.core.view.OnReceiveContentListener
import androidx.core.view.ViewCompat
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.util.UUID
import java.util.concurrent.Executors

// What keyboards are told they may insert. Pasted and dropped content reaches the listener whatever its type.
private val INSERTABLE_MIME_TYPES = arrayOf("image/*", "video/*", "audio/*", "application/*")

private val copies = Executors.newSingleThreadExecutor()
private val main = Handler(Looper.getMainLooper())

/**
 * Wraps the composer's React Native text input so that images and files pasted from the
 * clipboard, inserted by the keyboard (GIFs, stickers, its clipboard strip) or dropped from
 * another window attach, where the input alone takes text only. All three arrive through the
 * input's receive-content listener.
 *
 * Saving the files can take a while, so `onPasteStart` first reports the paste, and
 * `onPasteFiles` follows with the same `id`.
 *
 * On a hardware keyboard, Ctrl+Enter in the input reports `onSubmitKey`, and so does Enter while
 * `sendWithEnter` is on; Enter then no longer starts a new line, which Shift+Enter still does.
 * Tab moves focus out of the input rather than typing a tab. The on-screen keyboard's Enter keeps
 * adding new lines.
 */
@SuppressLint("ViewConstructor")
class ComposerPasteView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onPasteStart by EventDispatcher()
  private val onPasteFiles by EventDispatcher()
  private val onSubmitKey by EventDispatcher()

  private var input: EditText? = null

  /** The account's Send with Enter setting; off, a plain Enter starts a new line. */
  var sendWithEnter = true

  /** The server's attachment size limit in bytes; null falls back to PastedFiles.MAX_COPY_BYTES. */
  @Volatile
  var maxAttachmentBytes: Long? = null

  // The right to read pasted content lasts as long as its payload is referenced.
  private val reading = HashSet<ContentInfoCompat>()

  private val listener = OnReceiveContentListener { view, payload -> receive(view, payload) }

  // React Native measures and positions the text input; LinearLayout must not lay it out again.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    attach()
  }

  override fun onViewAdded(child: View) {
    super.onViewAdded(child)
    attach()
  }

  override fun onViewRemoved(child: View) {
    super.onViewRemoved(child)
    attach()
  }

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (input?.hasFocus() == true && fromHardwareKeyboard(event)) {
      when (event.keyCode) {
        KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER ->
          if ((sendWithEnter && event.hasNoModifiers()) || event.hasModifiers(KeyEvent.META_CTRL_ON)) {
            if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) onSubmitKey(emptyMap<String, Any>())
            return true
          }
        // Left unhandled, Tab moves focus to the next control, as it does from a single-line field.
        KeyEvent.KEYCODE_TAB ->
          if (event.hasNoModifiers() || event.hasModifiers(KeyEvent.META_SHIFT_ON)) return false
      }
    }
    return super.dispatchKeyEvent(event)
  }

  private fun fromHardwareKeyboard(event: KeyEvent) =
    event.deviceId != KeyCharacterMap.VIRTUAL_KEYBOARD &&
      (event.flags and KeyEvent.FLAG_SOFT_KEYBOARD) == 0 &&
      event.device?.isVirtual != true

  /** React Native reuses text inputs, so one this view let go of must stop reporting here. */
  fun release() {
    input?.let { ViewCompat.setOnReceiveContentListener(it, null, null) }
    input = null
  }

  private fun attach() {
    val found = firstEditText(this)
    if (found === input) return
    release()
    if (found == null) return
    input = found
    ViewCompat.setOnReceiveContentListener(found, INSERTABLE_MIME_TYPES, listener)
    // A keyboard already connected to the input was told it takes text only.
    if (found.hasFocus()) {
      (context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)?.restartInput(found)
    }
  }

  private fun firstEditText(group: ViewGroup): EditText? {
    for (index in 0 until group.childCount) {
      val child = group.getChildAt(index)
      if (child is EditText) return child
      if (child is ViewGroup) firstEditText(child)?.let { return it }
    }
    return null
  }

  private fun owns(view: View): Boolean {
    var parent = view.parent
    while (parent != null) {
      if (parent === this) return true
      parent = parent.parent
    }
    return false
  }

  /** Takes the files out of what was pasted; text is handed back for the input to insert as usual. */
  private fun receive(view: View, payload: ContentInfoCompat): ContentInfoCompat? {
    if (view !== input || !owns(view)) return payload
    val split = payload.partition { item -> item.uri?.scheme == ContentResolver.SCHEME_CONTENT }
    val files = split.first ?: return payload
    val uris = (0 until files.clip.itemCount).mapNotNull { files.clip.getItemAt(it).uri }
    val id = UUID.randomUUID().toString()
    val application = context.applicationContext
    val maxBytes = maxAttachmentBytes
    onPasteStart(mapOf("id" to id))
    reading.add(payload)
    copies.execute {
      val saved = ArrayList<Map<String, Any>>()
      val errors = ArrayList<String>()
      var failed = 0
      uris.forEachIndexed { index, uri ->
        try {
          saved.add(PastedFiles.save(application, uri, if (uris.size == 1) "" else "-${index + 1}", maxBytes))
        } catch (error: PastedFileLimitException) {
          errors.add("${error.fileName}: ${error.message}")
        } catch (_: Exception) {
          // Reported as a failed item; the others still attach.
          failed += 1
        }
      }
      main.post {
        reading.remove(payload)
        onPasteFiles(mapOf("id" to id, "files" to saved, "failed" to failed, "errors" to errors))
      }
    }
    return split.second
  }
}
