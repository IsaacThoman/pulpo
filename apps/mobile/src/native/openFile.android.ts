import PulpoAndroidFiles from '../../modules/pulpo-android-files'
import { androidContentUri } from './androidContentUri'
import { AttachmentPreviewError } from './attachmentPreview'

/**
 * Opens a local file in another app: the user's default viewer for its type, the only one there
 * is, or a chooser. Pulpo is never offered. Rejects with `ERR_ATTACHMENT_PREVIEW_UNSUPPORTED`
 * when no other app on the device views the type.
 */
export async function openAttachmentFile(uri: string, title: string, mimeType?: string): Promise<void> {
  const data = await androidContentUri(uri)
  if (!PulpoAndroidFiles) throw new AttachmentPreviewError('Opening files is unavailable on this device.', 'ERR_ATTACHMENT_PREVIEW_UNAVAILABLE')
  try {
    await PulpoAndroidFiles.openWith(data, title, mimeType ?? '')
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_NO_APP') {
      throw new AttachmentPreviewError('No app on this device can open this file.', 'ERR_ATTACHMENT_PREVIEW_UNSUPPORTED')
    }
    // The system's reasons (a lost activity, a refused grant) mean nothing to the user.
    throw new AttachmentPreviewError('The file couldn’t be opened.', 'ERR_ATTACHMENT_PREVIEW_UNAVAILABLE')
  }
}
