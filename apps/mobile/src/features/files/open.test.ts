// @vitest-environment node
import type { FileNode } from '@pulpo/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  platform: { OS: 'android' as string },
  downloadFile: vi.fn(async (node: { id: string }) => ({ uri: `file:///cache/${node.id}` })),
  saveImageToPhotos: vi.fn(async () => undefined),
  saveFileToDevice: vi.fn(async (): Promise<{ place: 'downloads' | 'chosen'; uri: string } | null> => ({ place: 'downloads', uri: 'content://downloads/1' })),
  shareLocalFiles: vi.fn(async () => undefined),
  showSnackbar: vi.fn(() => () => undefined),
  openAttachmentFile: vi.fn(async () => undefined),
  openFileImagePreview: vi.fn(),
  push: vi.fn(),
}))

vi.mock('react-native', () => ({ Platform: mocks.platform }))
vi.mock('expo-file-system', () => ({ File: class { size = 10 } }))
vi.mock('expo-sharing', () => ({ isAvailableAsync: async () => true }))
vi.mock('@react-navigation/native', () => ({ useNavigation: () => ({}) }))
vi.mock('../../native/attachmentPreview', () => ({ AttachmentPreviewError: class extends Error {} }))
vi.mock('../../native/fileSaving', () => ({ saveFileToDevice: mocks.saveFileToDevice, saveImageToPhotos: mocks.saveImageToPhotos }))
vi.mock('../../native/openFile', () => ({ openAttachmentFile: mocks.openAttachmentFile }))
vi.mock('../../native/shareFile', () => ({ shareLocalFile: vi.fn(), shareLocalFiles: mocks.shareLocalFiles }))
vi.mock('../../platform/materialActions', () => ({ showAlert: vi.fn() }))
vi.mock('../../platform/snackbar', () => ({ showSnackbar: mocks.showSnackbar }))
vi.mock('./api', () => ({ downloadFile: mocks.downloadFile, fetchDocMarkdown: vi.fn(), fetchFileNode: vi.fn(), markdownExportFile: vi.fn() }))
vi.mock('./imagePreview', async (load) => ({ ...(await load<typeof import('./imagePreview')>()), openFileImagePreview: mocks.openFileImagePreview }))

import { openLocalFile, saveFileItems, shareFileItems } from './open'

const file = (id: string, name: string, mimeType: string) => ({ id, name, mimeType, kind: 'blob', status: 'ready' }) as unknown as FileNode
const navigation = { push: mocks.push } as unknown as Parameters<typeof openLocalFile>[0]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.platform.OS = 'android'
})

describe('Files on Android', () => {
  it('opens an image in the in-app viewer, and leaves it to the system preview on iOS', async () => {
    await openLocalFile(navigation, 'file:///cache/a', 'beach.png', 'image/png')
    expect(mocks.openFileImagePreview).toHaveBeenCalledWith('file:///cache/a', 'beach.png', 'image/png')
    expect(mocks.openAttachmentFile).not.toHaveBeenCalled()

    mocks.platform.OS = 'ios'
    await openLocalFile(navigation, 'file:///cache/a', 'beach.png', 'image/png')
    expect(mocks.openFileImagePreview).toHaveBeenCalledTimes(1)
    expect(mocks.openAttachmentFile).toHaveBeenCalledWith('file:///cache/a', 'beach.png', 'image/png')
  })

  it('shares several files in one sheet, titled by the file when there is one', async () => {
    await shareFileItems([file('a', 'a.png', 'image/png'), file('b', 'b.pdf', 'application/pdf')])
    expect(mocks.shareLocalFiles).toHaveBeenLastCalledWith([
      { uri: 'file:///cache/a', name: 'a.png', mimeType: 'image/png' },
      { uri: 'file:///cache/b', name: 'b.pdf', mimeType: 'application/pdf' },
    ], 'Share 2 files')
    await shareFileItems([file('a', 'a.png', 'image/png')])
    expect(mocks.shareLocalFiles).toHaveBeenLastCalledWith([{ uri: 'file:///cache/a', name: 'a.png', mimeType: 'image/png' }], 'a.png')
  })

  it('saves to the gallery and says how many', async () => {
    await expect(saveFileItems([file('a', 'a.png', 'image/png'), file('b', 'b.mp4', 'video/mp4')], 'gallery')).resolves.toBe(2)
    expect(mocks.saveImageToPhotos).toHaveBeenCalledTimes(2)
    expect(mocks.showSnackbar).toHaveBeenCalledWith({ message: 'Saved 2 files to gallery' })
  })

  it('offers to open one file saved to Downloads', async () => {
    await expect(saveFileItems([file('a', 'a.pdf', 'application/pdf')], 'device')).resolves.toBe(1)
    const [[snackbar]] = mocks.showSnackbar.mock.calls as unknown as [[{ message: string; actionLabel?: string; onAction?: () => void }]]
    expect(snackbar).toMatchObject({ message: 'Saved to Downloads', actionLabel: 'Open' })
    snackbar.onAction!()
    expect(mocks.openAttachmentFile).toHaveBeenCalledWith('content://downloads/1', 'a.pdf', 'application/pdf')
  })

  it('says nothing when the save dialog was cancelled', async () => {
    mocks.saveFileToDevice.mockResolvedValueOnce(null)
    await expect(saveFileItems([file('a', 'a.pdf', 'application/pdf')], 'device')).resolves.toBe(0)
    expect(mocks.showSnackbar).not.toHaveBeenCalled()
  })
})
