import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ platform: 'android', setStringAsync: vi.fn(async () => true), copySensitiveText: vi.fn(async () => undefined) as ((text: string) => Promise<void>) | undefined }))
vi.mock('react-native', () => ({ Platform: { get OS() { return mocks.platform } } }))
vi.mock('expo-clipboard', () => ({ setStringAsync: mocks.setStringAsync }))
vi.mock('../../modules/pulpo-file-clipboard', () => ({ default: { get copySensitiveText() { return mocks.copySensitiveText } } }))

import { copySensitiveText } from './sensitiveClipboard'

beforeEach(() => {
  mocks.platform = 'android'
  mocks.setStringAsync.mockClear()
  mocks.copySensitiveText = vi.fn(async () => undefined)
})

describe('copying a secret', () => {
  it('marks it sensitive on Android', async () => {
    await copySensitiveText('ABCD-EFGH')
    expect(mocks.copySensitiveText).toHaveBeenCalledWith('ABCD-EFGH')
    expect(mocks.setStringAsync).not.toHaveBeenCalled()
  })

  it('copies plain text where the app binary predates sensitive copies, and on iOS', async () => {
    mocks.copySensitiveText = undefined
    await copySensitiveText('ABCD-EFGH')
    expect(mocks.setStringAsync).toHaveBeenCalledWith('ABCD-EFGH')
    mocks.copySensitiveText = vi.fn(async () => undefined)
    mocks.platform = 'ios'
    await copySensitiveText('IJKL')
    expect(mocks.copySensitiveText).not.toHaveBeenCalled()
    expect(mocks.setStringAsync).toHaveBeenLastCalledWith('IJKL')
  })
})
