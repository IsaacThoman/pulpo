import { beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
  version: 34,
  saveToGallery: vi.fn(),
  saveToDownloads: vi.fn(),
  saveAs: vi.fn(),
}))

vi.mock('react-native', () => ({ Platform: { OS: 'android', get Version() { return native.version } } }))
vi.mock('../../modules/pulpo-android-files', () => ({
  default: { saveToGallery: native.saveToGallery, saveToDownloads: native.saveToDownloads, saveAs: native.saveAs },
}))

async function load() {
  vi.resetModules()
  return import('./fileSaving.android')
}

describe('Android file saving', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    native.version = 34
    native.saveToGallery.mockResolvedValue('content://media/external/images/media/7')
    native.saveToDownloads.mockResolvedValue('content://media/external/downloads/12')
    native.saveAs.mockResolvedValue('content://com.android.externalstorage.documents/document/primary%3AReport.pdf')
  })

  it('saves photos and videos to the gallery without asking where', async () => {
    const saving = await load()
    expect(saving.supportsSaveToPhotos).toBe(true)
    await saving.saveImageToPhotos('file:///cache/cat.png', 'cat.png', 'image/png')
    await saving.saveImageToPhotos('file:///cache/generated', 'generated')
    expect(native.saveToGallery).toHaveBeenNthCalledWith(1, 'file:///cache/cat.png', 'cat.png', 'image/png')
    expect(native.saveToGallery).toHaveBeenNthCalledWith(2, 'file:///cache/generated', 'generated', '')
  })

  it('saves other files straight into Downloads and returns what opens the copy', async () => {
    const saving = await load()
    expect(saving.saveFileToDeviceLabel).toBe('Save to Downloads')
    await expect(saving.saveFileToDevice('file:///cache/a/report.pdf', 'Q3 report.pdf', 'application/pdf'))
      .resolves.toEqual({ place: 'downloads', uri: 'content://media/external/downloads/12' })
    expect(native.saveToDownloads).toHaveBeenCalledWith('file:///cache/a/report.pdf', 'Q3 report.pdf', 'application/pdf')
    expect(native.saveAs).not.toHaveBeenCalled()
  })

  it('asks where to save before Android 10, where apps cannot write to Downloads or the gallery directly', async () => {
    native.version = 28
    const saving = await load()
    expect(saving.supportsSaveToPhotos).toBe(false)
    expect(saving.supportsSaveToDevice).toBe(true)
    expect(saving.saveFileToDeviceLabel).toBe('Download…')
    await expect(saving.saveFileToDevice('file:///cache/a/report.pdf', 'report.pdf')).resolves.toEqual({ place: 'chosen' })
    expect(native.saveAs).toHaveBeenCalledWith('file:///cache/a/report.pdf', 'report.pdf', '')
    native.saveAs.mockResolvedValueOnce(null)
    await expect(saving.saveFileToDevice('file:///cache/a/report.pdf', 'report.pdf')).resolves.toBeNull()
    await expect(saving.saveImageToPhotos('file:///cache/cat.png', 'cat.png')).rejects.toThrow('gallery')
    expect(native.saveToDownloads).not.toHaveBeenCalled()
  })

  it('passes save failures through for the caller to show', async () => {
    const saving = await load()
    native.saveToDownloads.mockRejectedValue(new Error('The file couldn’t be saved. Check that there is free space.'))
    await expect(saving.saveFileToDevice('file:///cache/a/report.pdf', 'report.pdf')).rejects.toThrow('free space')
  })
})
