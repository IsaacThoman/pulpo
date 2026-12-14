// @vitest-environment jsdom
import { act, createElement, useImperativeHandle, type ReactNode, type Ref } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type FieldProps = {
  label: string; value: string; onChangeText: (value: string) => void; fieldRef?: Ref<{ focus: () => void }>
  returnKeyType?: string; onSubmitEditing?: () => void; secureTextEntry?: boolean; keyboardType?: string; autoCorrect?: boolean
  trailingAction?: { label: string; icon: string; onPress: () => void }
}
const mocks = vi.hoisted(() => ({
  announce: vi.fn(), login: vi.fn(), loginWithPasskey: vi.fn(), refresh: vi.fn(), discover: vi.fn(), logout: vi.fn(), switchInstance: vi.fn(),
  state: {} as Record<string, unknown>, fields: {} as Record<string, unknown>, focused: [] as string[], offline: false,
}))
vi.mock('react-native', () => {
  const Container = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  return {
    AccessibilityInfo: { announceForAccessibility: mocks.announce },
    Alert: { alert: vi.fn() },
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    Platform: { OS: 'android', select: (options: { android?: unknown; default?: unknown }) => options.android ?? options.default },
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
    Linking: { openURL: vi.fn() },
    useWindowDimensions: () => ({ width: 412, height: 915 }),
    ActivityIndicator: () => null, Image: () => null, TextInput: () => null,
    KeyboardAvoidingView: Container, ScrollView: Container, View: Container,
    Text: ({ children, accessibilityRole }: { children?: ReactNode; accessibilityRole?: string }) => createElement('span', { role: accessibilityRole }, children),
    Pressable: ({ children, onPress }: { children?: ReactNode; onPress: () => void }) => createElement('button', { onClick: onPress }, children),
  }
})
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
vi.mock('react-native-keyboard-controller', () => ({ KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => createElement('div', { 'data-frame-synced': true }, children) }))
vi.mock('../../assets/pulpo-smiley.png', () => ({ default: 1 }))
vi.mock('../../../platform/MaterialUI', () => ({
  MaterialButton: ({ label, onPress, disabled, loading }: { label: string; onPress: () => void; disabled?: boolean; loading?: boolean }) => createElement('button', { onClick: onPress, disabled: Boolean(disabled || loading), 'data-loading': Boolean(loading) }, label),
  MaterialField: (props: FieldProps) => {
    mocks.fields[props.label] = props
    useImperativeHandle(props.fieldRef, () => ({ focus: () => { mocks.focused.push(props.label) } }))
    return createElement('input', { 'aria-label': props.label, value: props.value, onChange: (event: { target: { value: string } }) => props.onChangeText(event.target.value) })
  },
}))
vi.mock('../../../platform/useSubpageBack', () => ({ useSubpageBack: () => {} }))
vi.mock('../../../platform/SymbolView', () => ({ SymbolView: () => null }))
vi.mock('../../../components/DeleteAccount', () => ({ DeleteAccountAction: () => null }))
vi.mock('../../../features/files/doc/accountSessions', () => ({ unsyncedEditsNote: async () => '' }))
vi.mock('../../../providers/useNetworkOffline', () => ({ useNetworkOffline: () => mocks.offline }))
vi.mock('../theme', () => ({ useAppTheme: () => ({ isDark: false }) }))
vi.mock('../domain', () => ({ normalizeInstanceUrl: (value: string) => value }))
vi.mock('../../../api/client', () => ({ mobileApi: {}, ApiError: class extends Error {}, isNetworkError: (error: unknown) => error instanceof TypeError }))
vi.mock('../../../auth/passkeys', () => ({ NativePasskeyError: class extends Error {}, PasskeyCancelledError: class extends Error {} }))
vi.mock('../../../store/session', () => ({
  useSessionStore: Object.assign((select: (state: unknown) => unknown) => select(mocks.state), { getState: () => mocks.state }),
}))
import { AuthExperience } from './AuthExperience'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const config = { auth: { signupEnabled: true }, capabilities: { passkeys: true } }
let root: Root
let container: HTMLDivElement

function setSession(overrides: Record<string, unknown> = {}) {
  mocks.state = {
    status: 'anonymous', token: null, user: null, instanceUrl: 'https://pulpo.test', accounts: [], config, error: null, firstRun: false,
    login: mocks.login, loginWithPasskey: mocks.loginWithPasskey, refreshSession: mocks.refresh, discover: mocks.discover, logout: mocks.logout, switchInstance: mocks.switchInstance,
    ...overrides,
  }
}
const render = () => act(async () => root.render(<AuthExperience />))
const button = (label: string) => Array.from(container.querySelectorAll('button')).find((value) => value.textContent === label)
const field = (label: string) => mocks.fields[label] as FieldProps
async function type(label: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.fields = {}
  mocks.focused = []
  mocks.offline = false
  mocks.discover.mockResolvedValue(config)
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers() })

describe('Android first run', () => {
  it('greets a fresh install with a choice instead of a sign-in form', async () => {
    setSession({ firstRun: true })
    await render()
    expect(container.textContent).toContain('Welcome to Pulpo')
    expect(container.textContent).toContain('pulpo.test')
    expect(container.querySelector('input')).toBeNull()
    expect(button('Create account')!.disabled).toBe(false)
    expect(button('Use a different server')).toBeTruthy()
    await act(async () => button('Sign in')!.click())
    expect(container.textContent).toContain('Sign in with your Pulpo account')
    expect(container.textContent).not.toContain('Welcome back')
  })

  it('holds Create account back until the instance says it takes sign-ups', async () => {
    setSession({ firstRun: true, config: null })
    await render()
    expect(button('Create account')!.disabled).toBe(true)
    setSession({ firstRun: true, config: { ...config, auth: { signupEnabled: false } } })
    await render()
    expect(button('Create account')).toBeUndefined()
  })

  it('welcomes a returning user back and offers sign-up only once it is known to be open', async () => {
    setSession({ config: null })
    await render()
    expect(container.textContent).toContain('Welcome back')
    expect(container.textContent).not.toContain('Create account')
    setSession()
    await render()
    expect(container.textContent).toContain('Create account')
  })
})

describe('Android sign-in form', () => {
  it('moves from Email to Password on the keyboard’s Next key', async () => {
    setSession()
    await render()
    expect(field('Email')).toMatchObject({ returnKeyType: 'next', autoCorrect: false })
    await act(async () => field('Email').onSubmitEditing!())
    expect(mocks.focused).toEqual(['Password'])
    expect(field('Password').returnKeyType).toBe('go')
  })

  it('shows and hides the password without leaving the password keyboard', async () => {
    setSession()
    await render()
    expect(field('Password')).toMatchObject({ secureTextEntry: true, trailingAction: { label: 'Show password', icon: 'eye' } })
    await act(async () => field('Password').trailingAction!.onPress())
    expect(field('Password')).toMatchObject({ secureTextEntry: false, keyboardType: 'visible-password', autoCorrect: false, trailingAction: { label: 'Hide password', icon: 'eye.slash' } })
  })

  it('chains every sign-up field and turns autocorrect off for the handle', async () => {
    setSession()
    await render()
    await act(async () => button('Create account')!.click())
    for (const [from, to] of [['Display name', 'Username'], ['Username', 'Email'], ['Email', 'Password'], ['Password', 'Confirm password']] as const) {
      expect(field(from).returnKeyType).toBe('next')
      await act(async () => field(from).onSubmitEditing!())
      expect(mocks.focused.at(-1)).toBe(to)
    }
    expect(field('Username').autoCorrect).toBe(false)
    expect(field('Confirm password').returnKeyType).toBe('go')
  })

  it('offers the passkey beside the password form', async () => {
    setSession()
    mocks.loginWithPasskey.mockResolvedValue(undefined)
    await render()
    expect(container.textContent).not.toContain('More login options')
    await act(async () => button('Sign in with a passkey')!.click())
    expect(mocks.loginWithPasskey).toHaveBeenCalledWith(false)
  })

  it('answers as soon as the server does and names a server it cannot reach', async () => {
    setSession()
    mocks.login.mockRejectedValue(new TypeError('Network request failed'))
    await render()
    await type('Email', 'isaac@pulpo.test')
    await type('Password', 'password1')
    await act(async () => button('Sign in')!.click())
    expect(container.textContent).toContain('Can’t reach pulpo.test. Check your connection and try again.')
    expect(container.textContent).not.toContain('Network request failed')
    expect(button('Sign in')!.disabled).toBe(false)
  })

  it('shows a spinner only once the wait is noticeable and ignores a second tap meanwhile', async () => {
    vi.useFakeTimers()
    setSession()
    mocks.login.mockReturnValue(new Promise(() => {}))
    await render()
    await type('Email', 'isaac@pulpo.test')
    await type('Password', 'password1')
    await act(async () => button('Sign in')!.click())
    expect(button('Sign in')!.dataset.loading).toBe('false')
    await act(async () => button('Sign in')!.click())
    expect(mocks.login).toHaveBeenCalledOnce()
    await act(async () => { vi.advanceTimersByTime(150) })
    expect(button('Sign in')!.dataset.loading).toBe('true')
  })

  it('names the server it could not switch to, not the one it is on', async () => {
    setSession({ firstRun: true })
    mocks.switchInstance.mockRejectedValue(new TypeError('Network request failed'))
    await render()
    await act(async () => button('Use a different server')!.click())
    await type('Pulpo instance address', 'https://other.pulpo.test')
    await act(async () => button('Continue')!.click())
    expect(mocks.switchInstance).toHaveBeenCalledWith('https://other.pulpo.test')
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Can’t reach other.pulpo.test. Check your connection and try again.')
  })

  it('follows the keyboard with the frame-synced view', async () => {
    setSession()
    await render()
    expect(container.querySelector('[data-frame-synced]')).toBeTruthy()
  })
})

describe('Android session notices', () => {
  it('says the server cannot be reached and retries on request', async () => {
    setSession({ config: null, error: 'Network request failed' })
    await render()
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Can’t reach pulpo.test. Check your connection and try again.')
    expect(mocks.announce).toHaveBeenCalledWith('Can’t reach pulpo.test. Check your connection and try again.')
    await act(async () => button('Retry')!.click())
    expect(mocks.discover).toHaveBeenCalledOnce()
  })

  it('retries by itself when the connection comes back', async () => {
    mocks.offline = true
    setSession({ config: null, error: 'Network request failed' })
    await render()
    expect(mocks.discover).not.toHaveBeenCalled()
    mocks.offline = false
    await render()
    expect(mocks.discover).toHaveBeenCalledOnce()
  })

  it('explains why a session ended on the sign-in form', async () => {
    setSession({ error: 'Your session expired. Sign in again.' })
    await render()
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Your session expired. Sign in again.')
    expect(button('Retry')).toBeUndefined()
  })

  it('offers to retry a stored session the server could not confirm, instead of the sign-in form', async () => {
    setSession({ token: 'stored-token', error: 'Network request failed' })
    mocks.refresh.mockRejectedValue(new TypeError('Network request failed'))
    await render()
    expect(container.textContent).toContain('Couldn’t restore your session')
    expect(container.querySelector('input')).toBeNull()
    await act(async () => button('Try again')!.click())
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.discover).toHaveBeenCalledOnce()
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('Can’t reach pulpo.test. Check your connection and try again.')
    mocks.logout.mockResolvedValue(undefined)
    await act(async () => button('Sign in again')!.click())
    expect(mocks.logout).toHaveBeenCalledOnce()
  })
})
