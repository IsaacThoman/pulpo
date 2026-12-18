import { NativeModule, requireOptionalNativeModule } from 'expo'

export interface ImportedFile {
  uri: string
  name: string
  mimeType: string
  size: number
}

/** What another Android app sent through the share sheet or "Open with". */
export interface IncomingShare {
  text: string | null
  /** `content://` addresses, readable only while the app that shared them allows it. */
  uris: string[]
}

declare class PulpoFileImportModule extends NativeModule<{ onShare: () => void }> {
  /** Copies a file handed to the app (a file URL on iOS, a `content://` address on Android) into storage the app owns. */
  importFile(uri: string, maxBytes?: number | null): Promise<ImportedFile>
  /** Android only. Shares that arrived since the last call, including one that started the app; each is handed over once. */
  takePendingShares?(): IncomingShare[]
}

export default requireOptionalNativeModule<PulpoFileImportModule>('PulpoFileImport')
