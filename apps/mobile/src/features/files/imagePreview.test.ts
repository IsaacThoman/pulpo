import { describe, expect, it } from 'vitest'
import { closeFileImagePreview, openFileImagePreview, useFileImagePreview, viewableImageType } from './imagePreview'

describe('Files image preview', () => {
  it('shows images Android decodes in the in-app viewer', () => {
    expect(viewableImageType('photo.jpg', 'image/jpeg')).toBe('image/jpeg')
    expect(viewableImageType('photo.JPEG', null)).toBe('image/jpeg')
    expect(viewableImageType('scan.png', 'application/octet-stream')).toBe('image/png')
    expect(viewableImageType('anim.gif', 'image/gif')).toBe('image/gif')
    expect(viewableImageType('picture', 'image/webp')).toBe('image/webp')
  })

  it('leaves other files, and images Android may not decode, to other apps', () => {
    expect(viewableImageType('report.pdf', 'application/pdf')).toBeNull()
    expect(viewableImageType('photo.jpg', 'application/pdf')).toBeNull()
    expect(viewableImageType('photo.heic', 'image/heic')).toBeNull()
    expect(viewableImageType('drawing.svg', 'image/svg+xml')).toBeNull()
    expect(viewableImageType('notes', undefined)).toBeNull()
  })

  it('opens and closes the viewer for one file', () => {
    openFileImagePreview('file:///files/photo.jpg', 'photo.jpg', 'image/jpeg')
    expect(useFileImagePreview.getState().item).toEqual({ id: 'file:///files/photo.jpg', name: 'photo.jpg', uri: 'file:///files/photo.jpg', mimeType: 'image/jpeg' })
    closeFileImagePreview()
    expect(useFileImagePreview.getState().item).toBeNull()
  })
})
