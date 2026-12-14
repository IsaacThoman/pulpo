package expo.modules.pulpoandroidfiles

import android.content.Context
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Saving the app's files to the phone (the gallery, Downloads, or a place the user picks) and
 * handing them to other apps to open, share or paste; and opening web links in the app that
 * handles them or in a Custom Tab.
 */
class PulpoAndroidFilesModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("PulpoAndroidFiles")

    lateinit var createDocument: AppContextActivityResultLauncher<CreateDocumentInput, Uri?>

    RegisterActivityContracts {
      createDocument = registerForActivityResult(CreateDocumentContract())
    }

    AsyncFunction("saveToGallery") { source: String, name: String, mimeType: String ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw mediaStoreUnavailable()
      SavedFiles.saveToGallery(context, Uri.parse(source), name, mimeType).toString()
    }

    AsyncFunction("saveToDownloads") { source: String, name: String, mimeType: String ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw mediaStoreUnavailable()
      SavedFiles.saveToDownloads(context, Uri.parse(source), name, mimeType).toString()
    }

    AsyncFunction("saveAs") Coroutine { source: String, name: String, mimeType: String ->
      val destination = createDocument.launch(CreateDocumentInput(FileTypes.safeName(name), FileTypes.resolve(name, mimeType)))
        ?: return@Coroutine null
      withContext(Dispatchers.IO) { SavedFiles.copyToDocument(context, Uri.parse(source), destination) }
      destination.toString()
    }

    AsyncFunction("openWith") { uri: String, name: String, mimeType: String ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      FileHandoff.open(activity, Uri.parse(uri), name, mimeType)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("share") { uri: String, name: String, mimeType: String ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      FileHandoff.share(activity, Uri.parse(uri), name, mimeType)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("shareMany") { uris: List<String>, names: List<String>, mimeTypes: List<String>, title: String ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      FileHandoff.shareMany(activity, uris.map(Uri::parse), names, mimeTypes, title)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("copyToClipboard") { uri: String, name: String ->
      FileHandoff.copy(context, Uri.parse(uri), name)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("openCustomTab") { url: String, barColor: String, dark: Boolean ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      CustomTabs.open(activity, Uri.parse(url), barColor, dark)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("openInHandlingApp") { url: String ->
      val activity = appContext.currentActivity ?: throw Exceptions.MissingActivity()
      WebLinkApps.open(activity, Uri.parse(url))
    }.runOnQueue(Queues.MAIN)
  }

  private fun mediaStoreUnavailable() =
    CodedException("ERR_UNSUPPORTED", "Saving straight to the phone needs Android 10 or later.", null)
}
