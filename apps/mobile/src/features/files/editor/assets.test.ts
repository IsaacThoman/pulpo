// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  bytes: vi.fn(),
  digest: vi.fn(async () => new ArrayBuffer(32)),
  reserve: vi.fn(async () => ({})),
}))

vi.mock('expo-file-system', () => ({ File: class { size = 12; bytes = mocks.bytes } }))
vi.mock('expo-crypto', () => ({ CryptoDigestAlgorithm: { SHA256: 'SHA256' }, digest: mocks.digest }))
vi.mock('../../../api/client', () => ({ apiRequest: mocks.reserve }))
vi.mock('../api', () => ({ currentNamespace: () => 'account' }))

const { uploadEditorImage } = await import('./assets')
const image = { uri: 'photo', width: 16, height: 24 }

describe('editor image upload', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it.each([
    ['89504e470d0a1a0a', 'image/png'],
    ['ffd8ffe0', 'image/jpeg'],
    ['474946383961', 'image/gif'],
    ['524946461234567857454250', 'image/webp'],
  ])('uses the same bytes to identify and hash %s', async (header, mimeType) => {
    const bytes = Uint8Array.from(Buffer.from(header, 'hex'))
    mocks.bytes.mockResolvedValueOnce(bytes)
    await expect(uploadEditorImage('id', image)).resolves.toMatchObject({ mimeType, width: 16, height: 24 })
    expect(mocks.bytes).toHaveBeenCalledTimes(1)
    expect(mocks.digest).toHaveBeenCalledWith('SHA256', bytes)
  })

  it('rejects a non-raster payload before reserving an upload', async () => {
    mocks.bytes.mockResolvedValueOnce(Buffer.from('<svg/>'))
    await expect(uploadEditorImage('id', image)).rejects.toThrow('Choose a JPEG')
    expect(mocks.reserve).not.toHaveBeenCalled()
  })

  it.each([[0, 0], [1, 0], [-1, 1], [1, NaN], [Infinity, 1]])('rejects invalid dimensions %s by %s', async (width, height) => {
    await expect(uploadEditorImage('id', { ...image, width, height })).rejects.toThrow('dimensions')
    expect(mocks.bytes).not.toHaveBeenCalled()
    expect(mocks.reserve).not.toHaveBeenCalled()
  })
})
