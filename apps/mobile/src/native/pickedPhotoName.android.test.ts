import { describe, expect, it } from 'vitest'
import { pickedPhotoName as pickedAndroidPhotoName } from './pickedPhotoName.android'
import { pickedPhotoName } from './pickedPhotoName'

describe('naming a photo from the image picker', () => {
  it('replaces the media id Android’s photo picker gives, keeping the extension', () => {
    expect(pickedAndroidPhotoName('27.png', 'Photo 1')).toBe('Photo 1.png')
    expect(pickedAndroidPhotoName('1000000033.JPG', 'Photo 2')).toBe('Photo 2.JPG')
    expect(pickedAndroidPhotoName('1000000033', 'Photo 3')).toBe('Photo 3')
  })

  it('replaces the random cache name a camera photo comes back with', () => {
    expect(pickedAndroidPhotoName('3f9c1a2e-5b7d-4c1e-9a0f-1234567890ab.jpg', 'Photo 2026-12-14')).toBe('Photo 2026-12-14.jpg')
    expect(pickedAndroidPhotoName('3F9C1A2E-5B7D-4C1E-9A0F-1234567890AB', 'Photo 1')).toBe('Photo 1')
  })

  it('keeps a real name', () => {
    expect(pickedAndroidPhotoName('sample-share.png', 'Photo 1')).toBe('sample-share.png')
    expect(pickedAndroidPhotoName('IMG_20261214_103205.jpg', 'Photo 1')).toBe('IMG_20261214_103205.jpg')
  })

  it('leaves a missing name to the caller', () => {
    expect(pickedAndroidPhotoName(undefined, 'Photo 1')).toBeUndefined()
    expect(pickedAndroidPhotoName(null, 'Photo 1')).toBeUndefined()
    expect(pickedPhotoName(null, 'Photo 1')).toBeUndefined()
  })

  it('trusts iOS names, which are always real', () => {
    expect(pickedPhotoName('1234.jpg', 'Photo 1')).toBe('1234.jpg')
  })
})
