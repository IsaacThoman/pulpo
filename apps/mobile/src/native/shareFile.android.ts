import PulpoAndroidFiles from '../../modules/pulpo-android-files'
import { androidContentUri } from './androidContentUri'

/** The share sheet for a local file, without Pulpo itself among the targets. */
export async function shareLocalFile(uri: string, name: string, mimeType?: string): Promise<void> {
  if (!PulpoAndroidFiles) throw new Error('Sharing is not available on this device')
  await PulpoAndroidFiles.share(await androidContentUri(uri), name, mimeType ?? '')
}
