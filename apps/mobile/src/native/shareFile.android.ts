import PulpoAndroidFiles from '../../modules/pulpo-android-files'
import { androidContentUri } from './androidContentUri'

/** The share sheet for a local file, without Pulpo itself among the targets. */
export async function shareLocalFile(uri: string, name: string, mimeType?: string): Promise<void> {
  if (!PulpoAndroidFiles) throw new Error('Sharing is not available on this device')
  await PulpoAndroidFiles.share(await androidContentUri(uri), name, mimeType ?? '')
}

export type SharedFile = { uri: string; name: string; mimeType?: string }

/** Whether this build can put several files in one share sheet. */
export const supportsSharingFiles = typeof PulpoAndroidFiles?.shareMany === 'function'

/** One share sheet for several local files, without Pulpo itself among the targets. */
export async function shareLocalFiles(files: readonly SharedFile[], title: string): Promise<void> {
  if (!PulpoAndroidFiles?.shareMany) throw new Error('Sharing several files at once needs an updated version of Pulpo.')
  const uris = await Promise.all(files.map((file) => androidContentUri(file.uri)))
  await PulpoAndroidFiles.shareMany(uris, files.map((file) => file.name), files.map((file) => file.mimeType ?? ''), title)
}
