import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ contentUri: vi.fn(), share: vi.fn(), copyToClipboard: vi.fn() }))
vi.mock('expo-file-system/legacy', () => ({ getContentUriAsync: mocks.contentUri }))
vi.mock('../../modules/pulpo-android-files', () => ({ default: { share: mocks.share, copyToClipboard: mocks.copyToClipboard } }))

import { copyFile, supportsFileClipboard } from './fileClipboard.android'
import { shareLocalFile } from './shareFile.android'

describe('Android sharing and copying', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.contentUri.mockResolvedValue('content://pulpo.FileSystemFileProvider/cached_expo_files/cat.png')
    mocks.share.mockResolvedValue(undefined)
    mocks.copyToClipboard.mockResolvedValue(undefined)
  })

  it('shares a downloaded file through a content URI', async () => {
    await shareLocalFile('file:///cache/cat.png', 'cat.png', 'image/png')
    expect(mocks.share).toHaveBeenCalledWith('content://pulpo.FileSystemFileProvider/cached_expo_files/cat.png', 'cat.png', 'image/png')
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
