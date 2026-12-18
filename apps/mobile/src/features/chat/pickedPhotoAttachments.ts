import { pickedPhotoName } from '../../native/pickedPhotoName'

type PickedPhoto = { uri: string; fileName?: string | null; mimeType?: string; fileSize?: number }

/** A photo just taken with the camera, named by the time it was taken when the camera gave no real name. */
export function cameraPhotoAttachment(asset: PickedPhoto, id: string, takenAt = new Date()) {
  const stem = `Photo ${takenAt.toISOString().replace(/[:.]/g, '-')}`
  return {
    id,
    localId: id,
    kind: 'image' as const,
    mimeType: asset.mimeType ?? 'image/jpeg',
    name: pickedPhotoName(asset.fileName, stem) ?? `${stem}.jpg`,
    size: asset.fileSize,
    uri: asset.uri,
    state: 'local' as const,
  }
}

/**
 * Photos from the library, numbered after the draft's `attachedCount` attachments when the picker
 * withheld their names, so photos from separate picks keep distinct names.
 */
export function libraryPhotoAttachments(assets: readonly PickedPhoto[], attachedCount: number, makeId: () => string) {
  return assets.map((asset, index) => {
    const id = makeId()
    return {
      id,
      localId: id,
      kind: 'image' as const,
      mimeType: asset.mimeType ?? 'image/jpeg',
      name: pickedPhotoName(asset.fileName, `Photo ${attachedCount + index + 1}`) ?? `Photo ${index + 1}`,
      size: asset.fileSize,
      uri: asset.uri,
      state: 'local' as const,
    }
  })
}
