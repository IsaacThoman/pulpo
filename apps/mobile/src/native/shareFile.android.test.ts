import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ contentUri: vi.fn(), share: vi.fn(), shareMany: vi.fn(), copyToClipboard: vi.fn() }))
vi.mock('expo-file-system/legacy', () => ({ getContentUriAsync: mocks.contentUri }))
vi.mock('../../modules/pulpo-android-files', () => ({ default: { share: mocks.share, shareMany: mocks.shareMany, copyToClipboard: mocks.copyToClipboard } }))

import { copyFile, supportsFileClipboard } from './fileClipboard.android'
import { shareLocalFile, shareLocalFiles, supportsSharingFiles } from './shareFile.android'

describe('Android sharing and copying', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.contentUri.mockResolvedValue('content://pulpo.FileSystemFileProvider/cached_expo_files/cat.png')
    mocks.share.mockResolvedValue(undefined)
    mocks.shareMany.mockResolvedValue(undefined)
    mocks.copyToClipboard.mockResolvedValue(undefined)
  })

  it('shares a downloaded file through a content URI', async () => {
    await shareLocalFile('file:///cache/cat.png', 'cat.png', 'image/png')
    expect(mocks.share).toHaveBeenCalledWith('content://pulpo.FileSystemFileProvider/cached_expo_files/cat.png', 'cat.png', 'image/png')
  })

  it('shares several files in one sheet, each as a content URI', async () => {
    mocks.contentUri.mockImplementation(async (uri: string) => uri.replace('file:///cache/', 'content://pulpo/'))
    expect(supportsSharingFiles).toBe(true)
    await shareLocalFiles([{ uri: 'file:///cache/cat.png', name: 'cat.png', mimeType: 'image/png' }, { uri: 'file:///cache/notes.txt', name: 'notes.txt' }], 'Share 2 files')
    expect(mocks.shareMany).toHaveBeenCalledWith(['content://pulpo/cat.png', 'content://pulpo/notes.txt'], ['cat.png', 'notes.txt'], ['image/png', ''], 'Share 2 files')
  })

  it('copies a file to the clipboard as a content URI another app can read', async () => {
    expect(supportsFileClipboard).toBe(true)
    await copyFile('file:///cache/cat.png', 'cat.png')
    expect(mocks.copyToClipboard).toHaveBeenCalledWith('content://pulpo.FileSystemFileProvider/cached_expo_files/cat.png', 'cat.png')
  })

  it('refuses remote addresses', async () => {
    await expect(shareLocalFile('https://pulpo.example/api/attachments/1', 'cat.png')).rejects.toThrow('Download')
    expect(mocks.share).not.toHaveBeenCalled()
  })
})
