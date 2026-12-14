// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const mocks = vi.hoisted(() => ({ announce: vi.fn(), openURL: vi.fn(), redeem: vi.fn(), refresh: vi.fn(), discover: vi.fn(), setUser: vi.fn(), logout: vi.fn(), state: {} as Record<string, unknown>, appStateListeners: new Set<(state: string) => void>() }))
vi.mock('react-native', () => {
  const Container = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  return {
    AccessibilityInfo: { announceForAccessibilityWithOptions: mocks.announce, announceForAccessibility: mocks.announce },
    Platform: { OS: 'ios', select: (options: { ios?: unknown; default?: unknown }) => options.ios ?? options.default },
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
    Linking: { openURL: mocks.openURL },
    AppState: { currentState: 'active', addEventListener: (_event: string, listener: (state: string) => void) => { mocks.appStateListeners.add(listener); return { remove: () => { mocks.appStateListeners.delete(listener) } } } },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    ActivityIndicator: () => createElement('span', null, 'Loading'),
    Image: () => null,
    KeyboardAvoidingView: Container, ScrollView: Container, View: Container,
    Text: ({ children, onPress, accessibilityRole }: { children?: ReactNode; onPress?: () => void; accessibilityRole?: string }) => createElement('span', { onClick: onPress, role: accessibilityRole }, children),
    Pressable: ({ children, onPress, disabled, accessibilityLabel }: { children?: ReactNode; onPress: () => void; disabled?: boolean; accessibilityLabel?: string }) => createElement('button', { onClick: onPress, disabled, 'aria-label': accessibilityLabel }, children),
    TextInput: ({ value, onChangeText, onBlur, accessibilityLabel, editable = true }: { value: string; onChangeText: (value: string) => void; onBlur?: () => void; accessibilityLabel: string; editable?: boolean }) => createElement('input', { 'aria-label': accessibilityLabel, value, disabled: !editable, onBlur, onChange: (event: { target: { value: string } }) => onChangeText(event.target.value) }),
  }
})
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
vi.mock('react-native-keyboard-controller', () => ({ KeyboardAvoidingView: () => null }))
vi.mock('../../assets/pulpo-smiley.png', () => ({ default: 1 }))
vi.mock('../../../platform/MaterialUI', () => ({ MaterialButton: () => null, MaterialField: () => null }))
vi.mock('../../../platform/useSubpageBack', () => ({ useSubpageBack: () => {} }))
vi.mock('../../../platform/SymbolView', () => ({ SymbolView: () => null }))
vi.mock('../../../components/DeleteAccount', () => ({ DeleteAccountAction: () => createElement('button', null, 'Delete account') }))
vi.mock('../../../features/files/doc/accountSessions', () => ({ unsyncedEditsNote: async () => '' }))
vi.mock('../theme', () => ({ useAppTheme: () => ({ isDark: false }) }))
vi.mock('../domain', () => ({ normalizeInstanceUrl: (value: string) => value }))
vi.mock('../../../api/client', () => ({ mobileApi: { redeemInviteCode: mocks.redeem }, ApiError: class extends Error {}, isNetworkError: (error: unknown) => error instanceof TypeError }))
vi.mock('../../../auth/passkeys', () => ({ NativePasskeyError: class extends Error {}, PasskeyCancelledError: class extends Error {} }))
vi.mock('../../../store/session', () => ({
  useSessionStore: Object.assign((select: (state: unknown) => unknown) => select(mocks.state), { getState: () => mocks.state }),
}))
import { AuthExperience } from './AuthExperience'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const auth = { accountDeletionEnabled: true, signupEnabled: true, pendingDetails: true, adminEmail: 'admin@example.test', pendingMessage: 'You are on the waitlist.', inviteCodesEnabled: true }
let root: Root
let container: HTMLDivElement

function setSession(config: { auth: Partial<typeof auth> } | null) {
  mocks.state = {
    status: 'pending', token: 'token', instanceUrl: 'https://pulpo.test', accounts: [], config,
    user: { id: 'user', name: 'New Member', email: 'new@example.test', role: 'pending' },
    refreshSession: mocks.refresh, discover: mocks.discover, setUser: mocks.setUser, logout: mocks.logout,
  }
}
const button = (label: string) => Array.from(container.querySelectorAll('button')).find((value) => value.textContent === label || value.getAttribute('aria-label') === label)!
async function typeInviteCode(value: string) {
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Invite code"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const approvedUser = { id: 'user', name: 'New Member', email: 'new@example.test', role: 'user' }
const inviteInput = () => container.querySelector<HTMLInputElement>('input[aria-label="Invite code"]')!

beforeEach(() => {
  vi.resetAllMocks()
  mocks.discover.mockResolvedValue({})
  mocks.openURL.mockResolvedValue(undefined)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove() })

describe('mobile pending approval', () => {
  it('shows the administrator message and contact address like the web page', async () => {
    setSession({ auth })
    await act(async () => root.render(<AuthExperience />))
    expect(container.textContent).toContain('Account pending approval')
    expect(container.textContent).toContain('You are on the waitlist.')
    expect(container.textContent).not.toContain('Your Pulpo account is ready')
    expect(container.textContent).toContain('Contact your admin at admin@example.test')
    expect(container.textContent).toContain('Signed in as new@example.test')
    await act(async () => (Array.from(container.querySelectorAll('span')).find((value) => value.textContent === 'admin@example.test')!).click())
    expect(mocks.openURL).toHaveBeenCalledWith('mailto:admin@example.test')
    expect(button('Sign out')).toBeTruthy()
    expect(button('Refresh status')).toBeTruthy()
  })

  it('falls back to the default message and hides optional sections when the instance turns them off', async () => {
    setSession({ auth: { ...auth, pendingDetails: false, inviteCodesEnabled: false } })
    await act(async () => root.render(<AuthExperience />))
    expect(container.textContent).not.toContain('Need help?')
    expect(container.querySelector('input')).toBeNull()

    await act(async () => root.unmount()); root = createRoot(container)
    setSession(null)
    await act(async () => root.render(<AuthExperience />))
    expect(container.textContent).toContain('Your account is pending approval. An admin will review it shortly.')
  })

  it('normalizes the invite code and applies the approved user returned by redeeming it', async () => {
    setSession({ auth })
    mocks.redeem.mockResolvedValue({ user: approvedUser })
    mocks.setUser.mockResolvedValue(undefined)
    await act(async () => root.render(<AuthExperience />))
    await typeInviteCode('ab-1')
    expect(inviteInput().value).toBe('AB1')
    expect(button('Redeem invite code').disabled).toBe(true)
    await typeInviteCode('ab1-cd2-ef3')
    expect(inviteInput().value).toBe('AB1CD2')
    await act(async () => button('Redeem invite code').click())
    expect(mocks.redeem).toHaveBeenCalledWith('AB1CD2')
    expect(mocks.setUser).toHaveBeenCalledWith(approvedUser)
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it('replaces a rejected code when a full code is pasted after it', async () => {
    setSession({ auth })
    mocks.redeem.mockRejectedValue(new Error('This invite code is invalid or already used'))
    await act(async () => root.render(<AuthExperience />))
    await typeInviteCode('ZZZZZZ')
    await act(async () => button('Redeem invite code').click())
    expect(container.textContent).toContain('This invite code is invalid or already used')
    // VoiceOver ignores the alert role, so the error is announced too.
    expect(mocks.announce).toHaveBeenCalledWith('This invite code is invalid or already used', { queue: true })
    await typeInviteCode('ZZZZZZ abc-123\n')
    expect(inviteInput().value).toBe('ABC123')
    expect(container.textContent).not.toContain('This invite code is invalid')
  })

  it('does not report a used code as rejected when saving the approved account fails', async () => {
    setSession({ auth })
    mocks.redeem.mockResolvedValue({ user: approvedUser })
    mocks.setUser.mockRejectedValue(new Error('Storage unavailable'))
    await act(async () => root.render(<AuthExperience />))
    await typeInviteCode('AB1CD2')
    await act(async () => button('Redeem invite code').click())
    expect(container.textContent).toContain('Invite accepted. Tap Refresh status to continue.')
    expect(mocks.announce).toHaveBeenCalledWith('Invite accepted. Tap Refresh status to continue.', { queue: true })
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('locks the other actions while one is running', async () => {
    setSession({ auth })
    let finishRedeem!: (value: unknown) => void
    mocks.redeem.mockReturnValue(new Promise((resolve) => { finishRedeem = resolve }))
    mocks.setUser.mockResolvedValue(undefined)
    await act(async () => root.render(<AuthExperience />))
    await typeInviteCode('AB1CD2')
    await act(async () => { button('Redeem invite code').click(); button('Redeem invite code').click() })
    expect(mocks.redeem).toHaveBeenCalledOnce()
    expect(button('Sign out').disabled).toBe(true)
    expect(button('Refresh status').disabled).toBe(true)
    await act(async () => finishRedeem({ user: approvedUser }))
    expect(button('Sign out').disabled).toBe(false)
  })

  it('refreshes approval and instance settings, clearing a rejected code', async () => {
    setSession({ auth })
    mocks.redeem.mockRejectedValue(new Error('This invite code is invalid or already used'))
    mocks.refresh.mockResolvedValue(undefined)
    await act(async () => root.render(<AuthExperience />))
    await typeInviteCode('ZZZZZZ')
    await act(async () => button('Redeem invite code').click())
    expect(container.textContent).toContain('This invite code is invalid or already used')
    await act(async () => button('Refresh status').click())
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.discover).toHaveBeenCalledOnce()
    expect(container.textContent).toContain('Still waiting for administrator approval.')
    expect(container.textContent).not.toContain('This invite code is invalid')
  })

  it('looks up approval again when the app returns to the foreground, without touching the page', async () => {
    setSession({ auth })
    mocks.refresh.mockImplementation(async () => { mocks.state = { ...mocks.state, status: 'authenticated' } })
    await act(async () => root.render(<AuthExperience />))
    expect(mocks.refresh).not.toHaveBeenCalled()
    await act(async () => { mocks.appStateListeners.forEach((listener) => listener('background')) })
    await act(async () => { mocks.appStateListeners.forEach((listener) => listener('active')) })
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.discover).toHaveBeenCalledOnce()
    expect(container.textContent).not.toContain('Still waiting for administrator approval.')
    expect(mocks.announce).toHaveBeenCalledWith('Your account was approved.', { queue: true })
  })

  it('signs out once on a double tap', async () => {
    setSession({ auth })
    mocks.logout.mockReturnValue(new Promise(() => {}))
    await act(async () => root.render(<AuthExperience />))
    await act(async () => { button('Sign out').click(); button('Sign out').click() })
    expect(mocks.logout).toHaveBeenCalledOnce()
    expect(button('Refresh status').disabled).toBe(true)
  })

  it.each([
    ['ignores a seventh typed character', 'AB1CD2', 'AB1CD2X', 'AB1CD2'],
    ['ignores a seventh character typed at the start', 'AB1CD2', 'XAB1CD2', 'AB1CD2'],
    ['replaces the code with one pasted in the middle', 'ZZZZZZ', 'ZZZABC123ZZZ', 'ABC123'],
    ['keeps one copy of a doubled autofill', '', '123456123456', '123456'],
    ['replaces a similar code with one pasted at the start', 'AB1CD3', 'AB1CD2AB1CD3', 'AB1CD2'],
    ['replaces a similar code with one pasted at the end', 'ABC123', 'ABC123ABC999', 'ABC999'],
  ])('%s', async (_name, previous, raw, expected) => {
    setSession({ auth })
    await act(async () => root.render(<AuthExperience />))
    if (previous) await typeInviteCode(previous)
    await typeInviteCode(raw)
    expect(inviteInput().value).toBe(expected)
  })

  it('shows a sign out failure instead of leaving it unhandled', async () => {
    setSession({ auth })
    mocks.logout.mockRejectedValue(new Error('Could not reach the server.'))
    await act(async () => root.render(<AuthExperience />))
    await act(async () => button('Sign out').click())
    expect(container.textContent).toContain('Could not reach the server.')
  })

  it('does not apply a redeemed user to a session that changed meanwhile', async () => {
    setSession({ auth })
    mocks.redeem.mockImplementation(async () => { mocks.state = { ...mocks.state, token: 'other' }; return { user: approvedUser } })
    await act(async () => root.render(<AuthExperience />))
    await typeInviteCode('AB1CD2')
    await act(async () => button('Redeem invite code').click())
    expect(mocks.setUser).not.toHaveBeenCalled()
  })

  it('explains when the administrator has turned account deletion off', async () => {
    setSession({ auth: { ...auth, accountDeletionEnabled: false } })
    await act(async () => root.render(<AuthExperience />))
    expect(container.textContent).toContain('Account deletion is disabled by the instance administrator.')
    expect(Array.from(container.querySelectorAll('button')).some((value) => value.textContent === 'Delete account')).toBe(false)
  })
})

describe('mobile sign-in', () => {
  it('keeps the Sign in button busy while a passkey sign-in started on the options page is running', async () => {
    mocks.state = { status: 'unauthenticated', instanceUrl: 'https://pulpo.test', accounts: [], config: { auth, capabilities: { passkeys: true } }, user: null, discover: mocks.discover, loginWithPasskey: () => new Promise(() => {}) }
    await act(async () => root.render(<AuthExperience />))
    await act(async () => button('More login options').click())
    await act(async () => button('Sign in with a passkey').click())
    await act(async () => button('Back to sign in').click())
    expect(button('Sign in').textContent).toBe('Loading')
  })
})

describe('mobile signup', () => {
  async function openSignup() {
    mocks.state = { status: 'unauthenticated', instanceUrl: 'https://pulpo.test', accounts: [], config: { auth, capabilities: { passkeys: false } }, user: null, discover: mocks.discover }
    await act(async () => root.render(<AuthExperience />))
    await act(async () => (Array.from(container.querySelectorAll('span')).find((value) => value.textContent === 'Create account')!).click())
  }
  async function type(label: string, value: string) {
    const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  async function fillOtherFields() {
    await type('Display name', 'Isaac')
    await type('Email', 'isaac@example.test')
    await type('Password', 'password1')
    await type('Confirm password', 'password1')
  }

  it('says right away that a username cannot contain a dot', async () => {
    await openSignup()
    await type('Username', 'isaac.t')
    expect(container.textContent).toContain('Usernames can’t contain “.”. Use only letters, numbers, or underscores.')
    expect(mocks.announce).toHaveBeenCalledWith('Usernames can’t contain “.”. Use only letters, numbers, or underscores.', { queue: true })
    await fillOtherFields()
    expect(button('Create account').disabled).toBe(true)
    await type('Username', 'isaac_t')
    expect(container.textContent).not.toContain('Usernames can’t contain')
    expect(button('Create account').disabled).toBe(false)
  })

  it('waits until the username field is left to say it is too short', async () => {
    await openSignup()
    await type('Username', 'is')
    expect(container.textContent).not.toContain('3–30')
    await act(async () => container.querySelector<HTMLInputElement>('input[aria-label="Username"]')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    expect(container.textContent).toContain('3–30')
  })
})
