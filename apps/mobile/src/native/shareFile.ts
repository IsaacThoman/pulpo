import * as Sharing from 'expo-sharing'

export async function shareLocalFile(uri: string, name: string, mimeType?: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this device')
  await Sharing.shareAsync(uri, { mimeType, dialogTitle: name })
}

export type SharedFile = { uri: string; name: string; mimeType?: string }

/** Only Android puts several files in one share sheet (see shareFile.android.ts). */
export const supportsSharingFiles = false

export async function shareLocalFiles(_files: readonly SharedFile[], _title: string): Promise<void> {
  throw new Error('Sharing several files at once isn’t available on this device.')
}
