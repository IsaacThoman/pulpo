import { NativeModule, requireOptionalNativeModule } from 'expo'

declare class PulpoAndroidFilesModule extends NativeModule {
  /** Adds a photo or video to the gallery (Pictures/Pulpo or Movies/Pulpo). Android 10+. Resolves its content URI. */
  saveToGallery(source: string, name: string, mimeType: string): Promise<string>
  /** Adds a copy to Downloads, renamed when the name is taken. Android 10+. Resolves its content URI. */
  saveToDownloads(source: string, name: string, mimeType: string): Promise<string>
  /** Asks where to save a copy with the system's save dialog. Resolves its URI, or null when cancelled. */
  saveAs(source: string, name: string, mimeType: string): Promise<string | null>
  /** Opens a content URI in another app; rejects with `ERR_NO_APP` when none other than Pulpo views its type. */
  openWith(uri: string, name: string, mimeType: string): Promise<void>
  /** The share sheet for a content URI, without Pulpo in it. */
  share(uri: string, name: string, mimeType: string): Promise<void>
  /** The share sheet for several content URIs at once, without Pulpo in it. Missing from builds before it was added. */
  shareMany?(uris: string[], names: string[], mimeTypes: string[], title: string): Promise<void>
  /** Puts a content URI on the clipboard. */
  copyToClipboard(uri: string, name: string): Promise<void>
  /**
   * Opens a web page in a Custom Tab with the page title, a share action and `#RRGGBB` bars in the
   * dark or light scheme; rejects with `ERR_NO_CUSTOM_TABS` when no browser supports them.
   */
  openCustomTab(url: string, barColor: string, dark: boolean): Promise<void>
  /**
   * Opens a web link in the installed app that handles its site (Android 11+), never a browser or
   * Pulpo itself. Resolves whether an app opened it.
   */
  openInHandlingApp(url: string): Promise<boolean>
}

/** Null on iOS. */
export default requireOptionalNativeModule<PulpoAndroidFilesModule>('PulpoAndroidFiles')
