import { useCallback } from 'react'
import { AttachmentImageViewer, type AttachmentImagePreviewItem } from '../../../components/AttachmentImageViewer'
import { saveFileToDevice, saveFileToDeviceLabel, saveImageToPhotos, supportsSaveToDevice, supportsSaveToPhotos } from '../../../native/fileSaving'
import { shareLocalFile } from '../../../native/shareFile'
import { Haptics } from '../../../platform/haptics'
import { showAlert } from '../../../platform/materialActions'
import { showSnackbar } from '../../../platform/snackbar'
import { closeFileImagePreview, useFileImagePreview } from '../imagePreview'

const NO_ITEMS: AttachmentImagePreviewItem[] = []
const localUri = (item: AttachmentImagePreviewItem) => Promise.resolve(item.uri ?? '')

/** Android: the image viewer for image files opened from Files, which are already downloaded. */
export function FileImagePreviewHost({ reduceMotion, reduceTransparency }: { reduceMotion: boolean; reduceTransparency: boolean }) {
  const item = useFileImagePreview((state) => state.item)
  const share = useCallback((image: AttachmentImagePreviewItem) => {
    if (!image.uri) return
    void shareLocalFile(image.uri, image.name, image.mimeType)
      .catch((error) => showAlert('Couldn’t share image', error instanceof Error ? error.message : undefined))
  }, [])
  const save = useCallback(async (image: AttachmentImagePreviewItem): Promise<boolean> => {
    if (!image.uri) return false
    try {
      if (supportsSaveToPhotos) await saveImageToPhotos(image.uri, image.name, image.mimeType)
      else if (!(await saveFileToDevice(image.uri, image.name, image.mimeType))) return false
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      showSnackbar({ message: supportsSaveToPhotos ? 'Saved to gallery' : 'Image saved' })
      return true
    } catch (error) {
      showAlert('Couldn’t save image', error instanceof Error ? error.message : undefined)
      return false
    }
  }, [])
  return (
    <AttachmentImageViewer
      initialIndex={0}
      items={item ? [item] : NO_ITEMS}
      onClose={closeFileImagePreview}
      onSave={supportsSaveToDevice ? save : undefined}
      onShare={share}
      reduceMotion={reduceMotion}
      reduceTransparency={reduceTransparency}
      resolveUri={localUri}
      saveLabel={supportsSaveToPhotos ? 'Save to gallery' : saveFileToDeviceLabel}
      visible={Boolean(item)}
    />
  )
}
