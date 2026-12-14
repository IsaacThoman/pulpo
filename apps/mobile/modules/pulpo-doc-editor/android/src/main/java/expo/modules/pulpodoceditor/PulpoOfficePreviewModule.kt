package expo.modules.pulpodoceditor

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.RectF
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.view.View
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.File
import java.util.concurrent.Executors
import kotlin.math.min
import kotlin.math.sqrt

class PulpoOfficePreviewModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PulpoOfficePreview")
    View(OfficePreviewView::class) {
      Events("onUnavailable", "onPages")
      Prop("uri") { view: OfficePreviewView, value: String -> view.open(value) }
      Prop("page") { view: OfficePreviewView, page: Int -> view.show(page) }
      OnViewDestroys { view: OfficePreviewView -> view.cleanup() }
    }
  }
}

/** One bounded bitmap at a time. PdfRenderer and its descriptor belong to the worker. */
class OfficePreviewView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onPages by EventDispatcher()
  private val onUnavailable by EventDispatcher()
  private val worker = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())
  private var uri = ""
  @Volatile private var generation = 0
  private val surface = PdfSurface(context)

  init { addView(surface, LayoutParams(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT)) }

  fun open(value: String) {
    if (uri == value) return
    uri = value
    show(0)
  }

  fun show(page: Int) {
    if (uri.isEmpty() || worker.isShutdown) return
    val ticket = ++generation
    val source = Uri.parse(uri)
    worker.execute {
      if (ticket != generation) return@execute
      try {
        require(source.scheme == "file")
        val file = File(requireNotNull(source.path)).canonicalFile
        require(file.path.startsWith(context.cacheDir.canonicalPath + File.separator))
        val fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        val renderer = try { PdfRenderer(fd) } catch (error: Exception) { fd.close(); throw error }
        renderer.use { pdf ->
          pdf.openPage(page.coerceIn(0, pdf.pageCount - 1)).use { sheet ->
            val scale = min(2400.0 / maxOf(sheet.width, sheet.height), sqrt(4_000_000.0 / sheet.width / sheet.height))
            val bitmap = Bitmap.createBitmap((sheet.width * scale).toInt().coerceAtLeast(1), (sheet.height * scale).toInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
            bitmap.eraseColor(Color.WHITE)
            sheet.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            val count = pdf.pageCount
            main.post {
              if (ticket == generation) {
                surface.show(bitmap)
                onPages(mapOf("count" to count))
              } else bitmap.recycle()
            }
          }
        }
      } catch (_: Exception) {
        main.post { if (ticket == generation) onUnavailable(emptyMap<String, Any>()) }
      }
    }
  }

  fun cleanup() {
    generation++
    worker.shutdownNow()
    surface.show(null)
  }
}

private class PdfSurface(context: Context) : View(context) {
  private var bitmap: Bitmap? = null
  private var zoom = 1f
  private var dx = 0f
  private var dy = 0f
  private var lastX = 0f
  private var lastY = 0f
  private val scale = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
    override fun onScale(detector: ScaleGestureDetector): Boolean {
      zoom = (zoom * detector.scaleFactor).coerceIn(1f, 5f)
      invalidate()
      return true
    }
  })

  fun show(value: Bitmap?) {
    bitmap = value
    zoom = 1f
    dx = 0f
    dy = 0f
    invalidate()
  }

  override fun onTouchEvent(event: MotionEvent): Boolean {
    scale.onTouchEvent(event)
    if (event.actionMasked == MotionEvent.ACTION_MOVE && event.pointerCount == 1) {
      dx += event.x - lastX
      dy += event.y - lastY
      invalidate()
    }
    lastX = event.x
    lastY = event.y
    return true
  }

  override fun onDraw(canvas: Canvas) {
    val page = bitmap ?: return
    val ratio = zoom * min(width.toFloat() / page.width, height.toFloat() / page.height)
    val w = page.width * ratio
    val h = page.height * ratio
    val mx = maxOf(0f, (w - width) / 2)
    val my = maxOf(0f, (h - height) / 2)
    dx = dx.coerceIn(-mx, mx)
    dy = dy.coerceIn(-my, my)
    val x = (width - w) / 2 + dx
    val y = (height - h) / 2 + dy
    canvas.drawBitmap(page, null, RectF(x, y, x + w, y + h), null)
  }
}
