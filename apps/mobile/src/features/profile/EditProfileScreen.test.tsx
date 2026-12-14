// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createElement, type ReactElement, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { User } from '@pulpo/contracts'

const mocks = vi.hoisted(() => ({
  platform: 'ios',
  billingEnabled: true,
  user: null as unknown as User,
  setUser: vi.fn(),
  updateProfile: vi.fn(),
  uploadAvatar: vi.fn(),
  removeAvatar: vi.fn(),
  pickAvatar: vi.fn(),
  showActions: vi.fn(),
  alert: vi.fn(),
  preventRemove: { prevent: false, callback: (_options: { data: { action: { type: string } } }) => {} },
}))
const { passthrough } = vi.hoisted(() => ({ passthrough: ({ children }: { children?: unknown }) => children }))
vi.mock('react-native', () => ({
  Platform: { get OS() { return mocks.platform } },
  StyleSheet: { create: <T,>(styles: T) => styles },
  Alert: { alert: mocks.alert },
  Linking: { openSettings: vi.fn() },
  ActivityIndicator: ({ accessibilityLabel }: { accessibilityLabel?: string }) => createElement('progress', { 'aria-label': accessibilityLabel }),
  Button: ({ title, onPress, disabled }: { title: string; onPress: () => void; disabled?: boolean }) => createElement('button', { onClick: onPress, disabled }, title),
  Pressable: ({ children, onPress, accessibilityLabel }: { children?: ReactNode; onPress: () => void; accessibilityLabel?: string }) => createElement('button', { onClick: onPress, 'aria-label': accessibilityLabel }, children),
  Text: ({ children }: { children: ReactNode }) => createElement('span', null, children),
  View: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
}))
vi.mock('@expo/ui/swift-ui', () => ({
  Form: passthrough, Host: passthrough, HStack: passthrough, VStack: passthrough, RNHostView: passthrough, Spacer: () => null,
  Section: ({ title, children, footer }: { title?: string; children: ReactNode; footer?: ReactNode }) => createElement('section', { 'aria-label': title }, children, footer),
  LabeledContent: ({ label, children }: { label: string; children: ReactNode }) => createElement('div', null, createElement('span', null, label), children),
  Menu: ({ label, children }: { label: ReactNode; children: ReactNode }) => typeof label === 'string'
    ? createElement('div', { role: 'menu', 'aria-label': label }, children)
    : createElement('div', { role: 'menu' }, label, children),
  Image: () => null,
  Text: ({ children }: { children: ReactNode }) => createElement('span', null, children),
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => createElement('button', { onClick: onPress }, label),
  TextField: ({ text, onTextChange }: { text: { get: () => string }; onTextChange: (value: string) => void }) => createElement('input', { defaultValue: text.get(), onChange: (event: { target: { value: string } }) => onTextChange(event.target.value) }),
  useNativeState: (value: string) => ({ get: () => value, set: vi.fn() }),
}))
vi.mock('@expo/ui/swift-ui/modifiers', () => Object.fromEntries(['accessibilityLabel', 'autocorrectionDisabled', 'buttonStyle', 'disabled', 'font', 'foregroundStyle', 'frame', 'listRowBackground', 'multilineTextAlignment', 'scrollDismissesKeyboard', 'textFieldStyle', 'textInputAutocapitalization', 'tint'].map(name => [name, vi.fn()])))
vi.mock('../../platform/NativeMenuPicker', () => ({
  NativeMenuPicker: ({ label, selection, options, onSelect }: { label: string; selection: string; options: { id: string; label: string }[]; onSelect: (id: string) => void }) =>
    createElement('select', { 'aria-label': label, value: selection, onChange: (event: { target: { value: string } }) => onSelect(event.target.value) }, options.map((option) => createElement('option', { key: option.id, value: option.id }, option.label))),
}))
vi.mock('../../api/client', () => ({ mobileApi: { updateProfile: mocks.updateProfile, uploadAvatar: mocks.uploadAvatar, removeAvatar: mocks.removeAvatar } }))
vi.mock('../../store/session', () => {
  const state = () => ({ user: mocks.user, setUser: mocks.setUser, instanceUrl: 'https://pulpo.test', config: { capabilities: { usageLimits: mocks.billingEnabled }, auth: { inviteCodesEnabled: false } } })
  return { useSessionStore: Object.assign((selector: (value: unknown) => unknown) => selector(state()), { getState: state }) }
})
vi.mock('../../platform/materialActions', () => ({ showActions: mocks.showActions, showAlert: mocks.alert }))
vi.mock('@react-navigation/native', () => ({
  usePreventRemove: (prevent: boolean, callback: typeof mocks.preventRemove.callback) => { mocks.preventRemove = { prevent, callback } },
}))
vi.mock('../../platform/MaterialUI', () => ({
  MaterialButton: ({ label, onPress, disabled, loading }: { label: string; onPress: () => void; disabled?: boolean; loading?: boolean }) => createElement('button', { onClick: onPress, disabled: disabled || loading }, label),
}))
vi.mock('../../platform/AppPressable', () => ({
  AppPressable: ({ children, onPress, disabled, accessibilityLabel }: { children?: ReactNode; onPress: () => void; disabled?: boolean; accessibilityLabel?: string }) => createElement('button', { onClick: onPress, disabled, 'aria-label': accessibilityLabel }, children),
}))
// The bottom sheet slides away, then runs the action.
vi.mock('./PhotoActionsSheet', () => ({
  PhotoActionsSheet: ({ visible, title, actions, onClose }: { visible: boolean; title: string; actions: { label: string; onPress: () => void }[]; onClose: () => void }) => visible
    ? createElement('div', { role: 'dialog', 'aria-label': title }, actions.map((action) => createElement('button', { key: action.label, onClick: () => { onClose(); action.onPress() } }, action.label)))
    : null,
}))
vi.mock('../../mockup5/src/store/prototypeStore', () => ({ usePrototypeStore: (selector: (state: unknown) => unknown) => selector({ updateProfile: vi.fn() }) }))
vi.mock('../../mockup5/src/theme', () => ({ useAppTheme: () => ({ blue: 'blue', red: 'red', secondary: 'gray' }) }))
vi.mock('../../mockup5/src/components/ProfileAvatar', () => ({ ProfileAvatar: () => createElement('img', { alt: 'avatar' }) }))
vi.mock('../../mockup5/src/components/PrototypeUI', () => ({
  Screen: passthrough, Card: passthrough,
  PageHeader: ({ title, onBack, backLabel, right }: { title: string; onBack?: () => void; backLabel?: string; right?: ReactNode }) => createElement('header', null,
    onBack ? createElement('button', { onClick: onBack, 'aria-label': backLabel ?? 'Back' }) : null, createElement('h1', null, title), right),
  ListRow: ({ title, detail, value, onPress }: { title: string; detail?: string; value?: string; onPress?: () => void }) => onPress
    ? createElement('button', { onClick: onPress }, title, detail, value)
    : createElement('div', null, title, value),
  Field: ({ label, value, onChangeText, error, supportingText }: { label: string; value: string; onChangeText: (value: string) => void; error?: string; supportingText?: string }) => createElement('label', null, label, createElement('input', { 'aria-label': label, value, onChange: (event: { target: { value: string } }) => onChangeText(event.target.value) }), error || supportingText),
  PrimaryButton: ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) => createElement('button', { onClick: onPress, disabled }, label),
}))
vi.mock('./avatar', async (importOriginal) => ({ ...await importOriginal<typeof import('./avatar')>(), pickAvatar: mocks.pickAvatar, avatarUploadBody: () => 'form-body' }))
vi.mock('expo-image-picker', () => ({ UIImagePickerPreferredAssetRepresentationMode: { Compatible: 'compatible' } }))
vi.mock('expo-file-system', () => ({ File: class {} }))
import { EditProfileScreen } from './EditProfileScreen'

const account: User = { id: '00000000-0000-4000-8000-000000000001', email: 'isaac@example.test', name: 'Isaac', username: 'isaac', avatarUrl: null, profileColor: null } as User
const navigation = { goBack: vi.fn(), setOptions: vi.fn(), dispatch: vi.fn() }
let header: { headerRight?: () => ReactElement } = {}
navigation.setOptions.mockImplementation((options: typeof header) => { header = options })
const mount = () => render(<EditProfileScreen navigation={navigation as never} route={{ key: 'EditProfile', name: 'EditProfile' } as never} />)
const doneButton = () => render(header.headerRight!()).getByRole('button', { name: 'Done' })

beforeEach(() => { mocks.user = account; mocks.platform = 'ios'; mocks.billingEnabled = true; header = {} })
afterEach(() => { cleanup(); vi.clearAllMocks() })

it('saves a changed username from Done on iOS', async () => {
  mocks.updateProfile.mockResolvedValue({ user: { ...account, username: 'new_name' } })
  mount()
  fireEvent.change(screen.getAllByRole('textbox')[1]!, { target: { value: '@New_Name' } })
  fireEvent.click(doneButton())
  await waitFor(() => expect(navigation.goBack).toHaveBeenCalled())
  expect(mocks.updateProfile).toHaveBeenCalledWith({ username: 'new_name' })
  expect(mocks.setUser).toHaveBeenCalledWith({ ...account, username: 'new_name' })
})

it('explains an invalid username and keeps Done disabled on iOS', () => {
  mount()
  fireEvent.change(screen.getAllByRole('textbox')[1]!, { target: { value: 'ab' } })
  expect(screen.getByText(/Use 3–30 letters/)).toBeTruthy()
  expect((doneButton() as HTMLButtonElement).disabled).toBe(true)
})

it('closes without a request when nothing changed', () => {
  // A cached account from before the setting reads as the default.
  expect(account.usageVisibility).toBeUndefined()
  mount()
  expect((screen.getByRole('combobox', { name: 'Usage visibility' }) as HTMLSelectElement).value).toBe('friends')
  fireEvent.click(doneButton())
  expect(mocks.updateProfile).not.toHaveBeenCalled()
  expect(navigation.goBack).toHaveBeenCalled()
})

it('uploads a chosen photo and shows the updated account on iOS', async () => {
  const updated = { ...account, avatarUrl: `/api/users/${account.id}/avatar?v=1` }
  mocks.pickAvatar.mockResolvedValue({ uri: 'file:///crop.jpg', name: 'avatar.jpg', mimeType: 'image/jpeg', size: 1000 })
  mocks.uploadAvatar.mockResolvedValue({ user: updated })
  mount()
  expect(screen.getByRole('menu', { name: 'Add Photo' })).toBeTruthy()
  expect(screen.queryByText('Remove Photo')).toBeNull()
  await act(async () => { fireEvent.click(screen.getByText('Choose Photo')) })
  expect(mocks.pickAvatar).toHaveBeenCalledWith('library')
  expect(mocks.uploadAvatar).toHaveBeenCalledWith('form-body')
  expect(mocks.setUser).toHaveBeenCalledWith(updated)
})

it('does not upload photos over the size limit', async () => {
  mocks.pickAvatar.mockResolvedValue({ uri: 'file:///big.jpg', name: 'avatar.jpg', mimeType: 'image/jpeg', size: 6 * 1024 * 1024 })
  mount()
  await act(async () => { fireEvent.click(screen.getByText('Take Photo')) })
  expect(mocks.pickAvatar).toHaveBeenCalledWith('camera')
  expect(mocks.uploadAvatar).not.toHaveBeenCalled()
  expect(mocks.alert).toHaveBeenCalledWith('Couldn’t upload profile picture', 'Profile pictures may be at most 5 MiB')
})

it('removes the photo on iOS', async () => {
  mocks.user = { ...account, avatarUrl: `/api/users/${account.id}/avatar?v=1` }
  mocks.removeAvatar.mockResolvedValue({ user: { ...account, avatarUrl: null } })
  mount()
  expect(screen.getByRole('menu', { name: 'Edit Photo' })).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByText('Remove Photo')) })
  expect(mocks.setUser).toHaveBeenCalledWith({ ...account, avatarUrl: null })
})

it('saves the name and username together on Android', async () => {
  mocks.platform = 'android'
  mocks.updateProfile.mockResolvedValue({ user: { ...account, name: 'Isaac T', username: 'isaac_t' } })
  mount()
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Isaac T ' } })
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'Isaac_T' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(navigation.goBack).toHaveBeenCalled())
  expect(mocks.updateProfile).toHaveBeenCalledWith({ name: 'Isaac T', username: 'isaac_t' })
})

it('offers photo actions in a bottom sheet on Android', async () => {
  mocks.platform = 'android'
  mocks.pickAvatar.mockResolvedValue(null)
  mount()
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Add photo' }))
  const sheet = screen.getByRole('dialog', { name: 'Profile picture' })
  expect([...sheet.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Choose photo', 'Take photo'])
  await act(async () => { fireEvent.click(screen.getByText('Choose photo')) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(mocks.pickAvatar).toHaveBeenCalledWith('library')
  expect(mocks.uploadAvatar).not.toHaveBeenCalled()
})

it('opens the same sheet from the avatar, with Remove photo once there is one, on Android', async () => {
  mocks.platform = 'android'
  mocks.user = { ...account, avatarUrl: `/api/users/${account.id}/avatar?v=1` }
  mocks.removeAvatar.mockResolvedValue({ user: { ...account, avatarUrl: null } })
  mount()
  fireEvent.click(screen.getByRole('button', { name: 'Change profile picture' }))
  expect([...screen.getByRole('dialog').querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Choose photo', 'Take photo', 'Remove photo'])
  await act(async () => { fireEvent.click(screen.getByText('Remove photo')) })
  expect(mocks.setUser).toHaveBeenCalledWith({ ...account, avatarUrl: null })
})

it('puts Save in the top app bar behind a close icon, with hints under the fields, on Android', () => {
  mocks.platform = 'android'
  mount()
  const bar = screen.getByRole('banner')
  expect(bar.textContent).toBe('Edit profileSave')
  expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  const field = (label: string) => screen.getByLabelText(label).parentElement!.textContent
  expect(field('Display name')).toBe('Display nameThis is the name shown on your Pulpo account.')
  expect(field('Username')).toContain('Friends can search by your username')
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: '_isaac' } })
  expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
  expect(field('Username')).not.toContain('Friends can search by your username')
})

it('asks before Back discards unsaved edits on Android', () => {
  mocks.platform = 'android'
  mount()
  expect(mocks.preventRemove.prevent).toBe(false)
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Isaac T' } })
  expect(mocks.preventRemove.prevent).toBe(true)
  const back = { type: 'GO_BACK' }
  act(() => mocks.preventRemove.callback({ data: { action: back } }))
  const [title, , buttons] = mocks.alert.mock.calls.at(-1) as [string, string, { text: string; onPress?: () => void }[]]
  expect(title).toBe('Discard changes?')
  expect(buttons.map((button) => button.text)).toEqual(['Keep editing', 'Discard'])
  expect(navigation.dispatch).not.toHaveBeenCalled()
  buttons[1]!.onPress!()
  expect(navigation.dispatch).toHaveBeenCalledWith(back)
})

it('leaves without asking once the edits are saved on Android', async () => {
  mocks.platform = 'android'
  mocks.updateProfile.mockResolvedValue({ user: { ...account, name: 'Isaac T' } })
  mount()
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Isaac T' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(navigation.goBack).toHaveBeenCalled())
  act(() => mocks.preventRemove.callback({ data: { action: { type: 'GO_BACK' } } }))
  expect(mocks.alert).not.toHaveBeenCalled()
  expect(navigation.dispatch).toHaveBeenCalledWith({ type: 'GO_BACK' })
})

it('never holds the iOS sheet back, which has its own Cancel', () => {
  mount()
  fireEvent.change(screen.getAllByRole('textbox')[0]!, { target: { value: 'Isaac T' } })
  expect(mocks.preventRemove.prevent).toBe(false)
})

it('keeps photo changes off until a profile save finishes on Android', async () => {
  mocks.platform = 'android'
  let finishSave!: () => void
  mocks.updateProfile.mockImplementation(() => new Promise((resolve) => { finishSave = () => resolve({ user: { ...account, name: 'Isaac T' } }) }))
  mount()
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Isaac T' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect((screen.getByRole('button', { name: 'Add photo' }) as HTMLButtonElement).disabled).toBe(true))
  await act(async () => { finishSave() })
  await waitFor(() => expect(navigation.goBack).toHaveBeenCalled())
})

const visibilityPicker = () => screen.getByRole('combobox', { name: 'Usage visibility' }) as HTMLSelectElement
const optionLabels = (select: HTMLSelectElement) => [...select.options].map((option) => option.textContent)

it('saves the usage visibility from Done on iOS', async () => {
  mocks.updateProfile.mockResolvedValue({ user: { ...account, usageVisibility: 'public' } })
  mount()
  const privacy = screen.getByRole('region', { name: 'Privacy' })
  expect(privacy.textContent).toContain('Pool members can always see your usage.')
  expect(optionLabels(visibilityPicker())).toEqual(['Private (Pool only)', 'Friends', 'Public'])
  fireEvent.change(visibilityPicker(), { target: { value: 'public' } })
  expect(privacy.textContent).toContain('Public')
  fireEvent.click(doneButton())
  await waitFor(() => expect(navigation.goBack).toHaveBeenCalled())
  expect(mocks.updateProfile).toHaveBeenCalledWith({ usageVisibility: 'public' })
  expect(mocks.setUser).toHaveBeenCalledWith({ ...account, usageVisibility: 'public' })
})

// Pools work without billing, and Pool members can always see usage.
it('keeps the Pool wording where the instance does not bill usage on iOS', () => {
  mocks.billingEnabled = false
  mocks.user = { ...account, usageVisibility: 'pool' }
  mount()
  expect(optionLabels(visibilityPicker())).toEqual(['Private (Pool only)', 'Friends', 'Public'])
  expect(visibilityPicker().value).toBe('pool')
  expect(screen.getByRole('region', { name: 'Privacy' }).textContent).toContain('Pool members can always see your usage.')
})

it('sends nothing when the usage visibility goes back to the saved level', () => {
  mocks.user = { ...account, usageVisibility: 'public' }
  mount()
  fireEvent.change(visibilityPicker(), { target: { value: 'pool' } })
  fireEvent.change(visibilityPicker(), { target: { value: 'public' } })
  fireEvent.click(doneButton())
  expect(mocks.updateProfile).not.toHaveBeenCalled()
  expect(navigation.goBack).toHaveBeenCalled()
})

// A cold start shows the cached account first; the server's copy must not be written back over.
it('follows a session refresh instead of saving the cached usage visibility', () => {
  mocks.user = { ...account, usageVisibility: 'friends' }
  const view = mount()
  mocks.user = { ...account, usageVisibility: 'pool' }
  view.rerender(<EditProfileScreen navigation={navigation as never} route={{ key: 'EditProfile', name: 'EditProfile' } as never} />)
  expect(visibilityPicker().value).toBe('pool')
  fireEvent.click(doneButton())
  expect(mocks.updateProfile).not.toHaveBeenCalled()
  expect(navigation.goBack).toHaveBeenCalled()
})

it('picks the usage visibility from a Material sheet and saves it on Android', async () => {
  mocks.platform = 'android'
  mocks.updateProfile.mockResolvedValue({ user: { ...account, usageVisibility: 'pool' } })
  mount()
  fireEvent.click(screen.getByRole('button', { name: /^Usage visibility/ }))
  const [title, actions] = mocks.showActions.mock.calls[0] as [string, { label: string; selected?: boolean; onPress: () => void }[]]
  expect(title).toBe('Usage visibility')
  expect(actions.map(({ label, selected }) => ({ label, selected }))).toEqual([
    { label: 'Private (Pool only)', selected: false },
    { label: 'Friends', selected: true },
    { label: 'Public', selected: false },
  ])
  act(() => { actions[0]!.onPress() })
  expect(screen.getByRole('button', { name: /^Usage visibility/ }).textContent).toContain('Private (Pool only)')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(navigation.goBack).toHaveBeenCalled())
  expect(mocks.updateProfile).toHaveBeenCalledWith({ usageVisibility: 'pool' })
})

it('keeps the Pool wording where the instance does not bill usage on Android', () => {
  mocks.platform = 'android'
  mocks.billingEnabled = false
  mount()
  const row = screen.getByRole('button', { name: /^Usage visibility/ })
  expect(row.textContent).toContain('Who can see your usage stats and requests on your profile. Pool members can always see your usage.')
  fireEvent.click(row)
  const [, actions] = mocks.showActions.mock.calls[0] as [string, { label: string }[]]
  expect(actions.map((action) => action.label)).toEqual(['Private (Pool only)', 'Friends', 'Public'])
})

it.each(['ios', 'android'])('never shows balances, credits, or prices on %s', (platform) => {
  mocks.platform = platform
  mount()
  expect(document.body.textContent).not.toMatch(/\$|credit|balance|price/i)
})
