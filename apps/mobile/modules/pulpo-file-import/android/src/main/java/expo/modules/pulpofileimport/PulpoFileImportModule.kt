package expo.modules.pulpofileimport

import android.net.Uri
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

private const val IMPORT_ERROR = "ERR_FILE_IMPORT"

class PulpoFileImportModule : Module() {
  // Copies can take a while; they must not hold up other modules' calls or the main thread.
  private var copies: ExecutorService? = null

  override fun definition() = ModuleDefinition {
    Name("PulpoFileImport")
    Events("onShare")

    OnCreate {
      copies = Executors.newSingleThreadExecutor()
      IncomingShares.observer = this@PulpoFileImportModule
    }

    OnDestroy {
      if (IncomingShares.observer === this@PulpoFileImportModule) IncomingShares.observer = null
      copies?.shutdown()
      copies = null
    }

    Function("takePendingShares") { IncomingShares.take().map(IncomingShare::toMap) }

    AsyncFunction("importFile") { source: String, maxBytes: Double?, promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      val executor = copies
      val limit = maxBytes?.takeIf { it.isFinite() && it >= 0.0 }?.toLong()
      if (context == null || executor == null) {
        promise.reject(IMPORT_ERROR, FileImporter.UNREADABLE, null)
      } else {
        executor.execute {
          try {
            promise.resolve(FileImporter.import(context, Uri.parse(source), limit))
          } catch (error: FileImportException) {
            promise.reject(IMPORT_ERROR, error.message, error)
          } catch (error: Exception) {
            promise.reject(IMPORT_ERROR, FileImporter.UNREADABLE, error)
          }
        }
      }
    }
  }

  fun notifyShare() = sendEvent("onShare")
}
