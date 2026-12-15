import { describe, expect, it, vi } from 'vitest'

// The Android picker withholds photo names, which is what these names stand in for.
vi.mock('../../native/pickedPhotoName', () => import('../../native/pickedPhotoName.android'))

import { cameraPhotoAttachment, libraryPhotoAttachments } from './pickedPhotoAttachments'

describe('picked photo attachments', () => {
  it('names a camera photo by when it was taken when the camera gave no name', () => {
    expect(cameraPhotoAttachment({ uri: 'file:///camera/1.jpg', fileSize: 20 }, 'photo-1', new Date('2026-12-14T09:30:15.250Z'))).toEqual({
      id: 'photo-1',
      localId: 'photo-1',
      kind: 'image',
      mimeType: 'image/jpeg',
      name: 'Photo 2026-12-14T09-30-15-250Z.jpg',
      size: 20,
      uri: 'file:///camera/1.jpg',
      state: 'local',
    })
  })

  it('keeps the name the camera gave', () => {
    expect(cameraPhotoAttachment({ uri: 'file:///camera/1.heic', fileName: 'Birthday.heic', mimeType: 'image/heic' }, 'photo-1').name).toBe('Birthday.heic')
  })

  it('numbers unnamed library photos after the ones already attached', () => {
    let next = 0
    const photos = libraryPhotoAttachments([{ uri: 'file:///a', fileName: '1000012345.jpg' }, { uri: 'file:///b', fileName: 'beach.png', mimeType: 'image/png' }], 2, () => `photo-${++next}`)
    expect(photos.map(({ id, name, mimeType }) => ({ id, name, mimeType }))).toEqual([
      { id: 'photo-1', name: 'Photo 3.jpg', mimeType: 'image/jpeg' },
      { id: 'photo-2', name: 'beach.png', mimeType: 'image/png' },
    ])
  })
})
