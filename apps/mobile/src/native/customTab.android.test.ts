import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  scheme: 'light' as 'light' | 'dark' | null,
  openCustomTab: vi.fn(async (_url: string, _barColor: string, _dark: boolean) => undefined),
  openInHandlingApp: vi.fn(async (_url: string) => true),
}))
vi.mock('react-native', () => ({ Appearance: { getColorScheme: () => mocks.scheme } }))
vi.mock('../../modules/pulpo-android-files', () => ({ default: { openCustomTab: mocks.openCustomTab, openInHandlingApp: mocks.openInHandlingApp } }))
vi.mock('../platform/materialTheme', () => ({
  platformTheme: (dark: boolean) => ({ background: dark ? '#141218' : '#FEF7FFCC' }),
}))
const { openInCustomTab, openInHandlingApp } = await import('./customTab.android')

beforeEach(() => { vi.clearAllMocks() })

describe('opening a web page in a Custom Tab', () => {
  it('draws the bars in the light surface color, without alpha', async () => {
    mocks.scheme = 'light'
    await openInCustomTab('https://a.test')
    expect(mocks.openCustomTab).toHaveBeenCalledWith('https://a.test', '#FEF7FF', false)
  })

  it('follows the app’s dark scheme', async () => {
    mocks.scheme = 'dark'
    await openInCustomTab('https://a.test')
    expect(mocks.openCustomTab).toHaveBeenCalledWith('https://a.test', '#141218', true)
  })

  it('passes on the failure when no browser shows Custom Tabs', async () => {
    mocks.openCustomTab.mockRejectedValueOnce(Object.assign(new Error('none'), { code: 'ERR_NO_CUSTOM_TABS' }))
    await expect(openInCustomTab('https://a.test')).rejects.toThrow('none')
  })
})

describe('opening a web link in the app that handles its site', () => {
  it('reports whether an app took the link', async () => {
    expect(await openInHandlingApp('https://www.youtube.com/watch?v=x')).toBe(true)
    expect(mocks.openInHandlingApp).toHaveBeenCalledWith('https://www.youtube.com/watch?v=x')
    mocks.openInHandlingApp.mockResolvedValueOnce(false)
    expect(await openInHandlingApp('https://a.test')).toBe(false)
  })
})
