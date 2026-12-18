import { Platform } from 'react-native'
import PulpoFileClipboard from '../../modules/pulpo-file-clipboard'

/** Where a saved copy went: straight into Downloads (`uri` opens it), or a place the user chose. */
export type SavedCopy = { place: 'downloads'; uri: string } | { place: 'chosen' }

export const supportsSaveToPhotos = Platform.OS === 'ios' && typeof PulpoFileClipboard?.saveImageToPhotos === 'function'
export const supportsSaveToDevice = Platform.OS === 'ios' && typeof PulpoFileClipboard?.exportFile === 'function'
export const saveFileToDeviceLabel = 'Download…'
export const savesStraightToDownloads = false

/** Adds a local image file to the photo library (add-only access). */
export async function saveImageToPhotos(uri: string, _name?: string, _mimeType?: string): Promise<void> {
  if (!PulpoFileClipboard?.saveImageToPhotos) throw new Error('Saving to Photos is unavailable on this device.')
  await PulpoFileClipboard.saveImageToPhotos(uri)
}

/** Asks where to keep a copy of a local file; resolves null when the user cancelled. */
export async function saveFileToDevice(uri: string, name: string, _mimeType?: string): Promise<SavedCopy | null> {
  if (!PulpoFileClipboard?.exportFile) throw new Error('Saving files is unavailable on this device.')
  return (await PulpoFileClipboard.exportFile(uri, name)) ? { place: 'chosen' } : null
}
