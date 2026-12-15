import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  platform: { OS: 'android', Version: 33 as number | string },
  setStringAsync: vi.fn(async (_text: string) => true),
  openInCustomTab: vi.fn(async (_url: string) => undefined),
  openInHandlingApp: vi.fn(async (_url: string) => false),
  openURL: vi.fn(async (_url: string) => true),
  share: vi.fn(async (_content: object) => ({})),
  showSnackbar: vi.fn((_options: { message: string }) => () => undefined),
  showActions: vi.fn((_title: string, _actions: { label: string; onPress: () => void }[]) => undefined),
  haptic: vi.fn(async (_type: string) => undefined),
}))
vi.mock('react-native', () => ({ Platform: mocks.platform, Linking: { openURL: mocks.openURL }, Share: { share: mocks.share } }))
vi.mock('expo-clipboard', () => ({ setStringAsync: mocks.setStringAsync }))
vi.mock('../native/customTab', () => ({ openInCustomTab: mocks.openInCustomTab, openInHandlingApp: mocks.openInHandlingApp }))
vi.mock('../platform/snackbar', () => ({ showSnackbar: mocks.showSnackbar }))
vi.mock('../platform/materialActions', () => ({ showActions: mocks.showActions }))
vi.mock('../platform/haptics', () => ({ Haptics: { performAndroidHapticsAsync: mocks.haptic, AndroidHaptics: { Long_Press: 'long-press' } } }))

const { copyWithConfirmation, openMarkdownLink, showMarkdownLinkMenu } = await import('./markdownActions')
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.platform.Version = 33
})

describe('copying from a reply', () => {
  it('leaves the confirmation to Android 13 and later', async () => {
    expect(await copyWithConfirmation('x', 'Code copied')).toBe(true)
    expect(mocks.setStringAsync).toHaveBeenCalledWith('x')
    expect(mocks.showSnackbar).not.toHaveBeenCalled()
  })

  it('confirms in a snackbar on earlier versions', async () => {
    mocks.platform.Version = 31
    await copyWithConfirmation('x', 'Code copied')
    expect(mocks.showSnackbar).toHaveBeenCalledWith({ message: 'Code copied' })
  })

  it('says when the copy failed', async () => {
    mocks.setStringAsync.mockRejectedValueOnce(new Error('denied'))
    expect(await copyWithConfirmation('x', 'Code copied')).toBe(false)
    expect(mocks.showSnackbar).toHaveBeenCalledWith({ message: 'Couldn’t copy' })
  })
})

describe('opening links from a reply', () => {
  it('opens web pages in a Custom Tab when no app handles their site', async () => {
    openMarkdownLink({ kind: 'web', url: 'https://a.test' })
    await flush()
    expect(mocks.openInHandlingApp).toHaveBeenCalledWith('https://a.test')
    expect(mocks.openInCustomTab).toHaveBeenCalledWith('https://a.test')
    expect(mocks.openURL).not.toHaveBeenCalled()
  })

  it('leaves a web link to the app that handles its site', async () => {
    mocks.openInHandlingApp.mockResolvedValueOnce(true)
    openMarkdownLink({ kind: 'web', url: 'https://www.youtube.com/watch?v=x' })
    await flush()
    expect(mocks.openInCustomTab).not.toHaveBeenCalled()
    expect(mocks.openURL).not.toHaveBeenCalled()
  })

  it('still opens the Custom Tab when asking for a handling app fails', async () => {
    mocks.openInHandlingApp.mockRejectedValueOnce(new Error('No activity'))
    openMarkdownLink({ kind: 'web', url: 'https://a.test' })
    await flush()
    expect(mocks.openInCustomTab).toHaveBeenCalledWith('https://a.test')
  })

  it('falls back to the default browser without Custom Tabs', async () => {
    mocks.openInCustomTab.mockRejectedValueOnce(new Error('No browser shows Custom Tabs'))
    openMarkdownLink({ kind: 'web', url: 'https://a.test' })
    await flush()
    expect(mocks.openURL).toHaveBeenCalledWith('https://a.test')
  })

  it('hands contact links to the app that handles them, and says when none does', async () => {
    mocks.openURL.mockRejectedValueOnce(new Error('No Activity found'))
    openMarkdownLink({ kind: 'app', url: 'mailto:a@b.com', scheme: 'mailto' })
    await flush()
    expect(mocks.openInCustomTab).not.toHaveBeenCalled()
    expect(mocks.openInHandlingApp).not.toHaveBeenCalled()
    expect(mocks.openURL).toHaveBeenCalledWith('mailto:a@b.com')
    expect(mocks.showSnackbar).toHaveBeenCalledWith({ message: 'No app can open this link' })
  })

  it('offers open, copy and share for a long-pressed web link', async () => {
    const open = vi.fn()
    showMarkdownLinkMenu({ kind: 'web', url: 'https://www.a.test/docs' }, open)
    expect(mocks.haptic).toHaveBeenCalledWith('long-press')
    const [title, actions] = mocks.showActions.mock.calls[0]!
    expect(title).toBe('a.test/docs')
    expect(actions.map((action) => action.label)).toEqual(['Open link', 'Copy link', 'Share link'])
    actions[0]!.onPress()
    expect(open).toHaveBeenCalled()
    actions[1]!.onPress()
    expect(mocks.setStringAsync).toHaveBeenCalledWith('https://www.a.test/docs')
    actions[2]!.onPress()
    expect(mocks.share).toHaveBeenCalledWith({ message: 'https://www.a.test/docs' })
  })

  it('offers no share for a contact link', () => {
    showMarkdownLinkMenu({ kind: 'app', url: 'tel:+1555', scheme: 'tel' }, () => undefined)
    expect(mocks.showActions.mock.calls[0]![1].map((action) => action.label)).toEqual(['Call', 'Copy phone number'])
  })
})
