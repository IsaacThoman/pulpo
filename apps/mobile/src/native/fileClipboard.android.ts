import PulpoAndroidFiles from '../../modules/pulpo-android-files'
import { androidContentUri } from './androidContentUri'

export const supportsFileClipboard = PulpoAndroidFiles !== null

/** Puts a local file on the clipboard, for pasting into another app. */
export async function copyFile(uri: string, name = ''): Promise<void> {
  if (!PulpoAndroidFiles) throw new Error('Copy file is unavailable on this platform.')
  await PulpoAndroidFiles.copyToClipboard(await androidContentUri(uri), name)
}
