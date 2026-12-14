import { Platform } from 'react-native'
import PulpoAndroidFiles from '../../modules/pulpo-android-files'
import type { SavedCopy } from './fileSaving'

export type { SavedCopy } from './fileSaving'

/** Android 10 added the MediaStore collections an app writes to without a storage permission. */
const mediaStore = PulpoAndroidFiles !== null && Number(Platform.Version) >= 29

export const supportsSaveToPhotos = mediaStore
export const supportsSaveToDevice = PulpoAndroidFiles !== null
/** One tap saves into Downloads; before Android 10 the system's save dialog asks where. */
export const saveFileToDeviceLabel = mediaStore ? 'Save to Downloads' : 'Download…'
/** Whether files go straight into Downloads, so several can be saved at once without a dialog each. */
export const savesStraightToDownloads = mediaStore

/** Adds a local photo or video to the gallery, in a Pulpo album. */
export async function saveImageToPhotos(uri: string, name: string, mimeType?: string): Promise<void> {
  if (!mediaStore || !PulpoAndroidFiles) throw new Error('Saving to the gallery is unavailable on this device.')
  await PulpoAndroidFiles.saveToGallery(uri, name, mimeType ?? '')
}

/** Saves a copy of a local file into Downloads, or where the user picks before Android 10; null when cancelled. */
export async function saveFileToDevice(uri: string, name: string, mimeType?: string): Promise<SavedCopy | null> {
  if (!PulpoAndroidFiles) throw new Error('Saving files is unavailable on this device.')
  if (mediaStore) return { place: 'downloads', uri: await PulpoAndroidFiles.saveToDownloads(uri, name, mimeType ?? '') }
  return (await PulpoAndroidFiles.saveAs(uri, name, mimeType ?? '')) ? { place: 'chosen' } : null
}
