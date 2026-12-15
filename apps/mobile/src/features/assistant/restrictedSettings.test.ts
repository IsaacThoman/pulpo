import { beforeEach, expect, it, vi } from 'vitest'
import type { AlertButton, AlertOptions } from 'react-native'

const mocks = vi.hoisted(() => ({
  os: 'android',
  version: 34 as number | string,
  installer: 'com.google.android.packageinstaller' as string | null,
  showAlert: vi.fn(),
  openSettings: vi.fn(async () => undefined),
}))

vi.mock('react-native', () => ({
  Platform: { get OS() { return mocks.os }, get Version() { return mocks.version } },
  Linking: { openSettings: mocks.openSettings },
}))
vi.mock('../../../modules/pulpo-device-tools', () => ({ getInstallerPackageName: async () => mocks.installer }))
vi.mock('../../platform/materialActions', () => ({ showAlert: mocks.showAlert }))

const { confirmRestrictedSetting, settingMayBeRestricted, RESTRICTED_SETTING_TITLE } = await import('./restrictedSettings')

beforeEach(() => {
  mocks.os = 'android'
  mocks.version = 34
  mocks.installer = 'com.google.android.packageinstaller'
  mocks.showAlert.mockReset()
  mocks.openSettings.mockClear()
})

function lastAlert() {
  const call = mocks.showAlert.mock.calls.at(-1) as [string, string, AlertButton[], AlertOptions]
  return { title: call[0], buttons: call[2], options: call[3] }
}

const press = (label: string) => lastAlert().buttons.find((button) => button.text === label)?.onPress?.()

it('flags only screen control and notification access on Android 13+ sideloaded installs', () => {
  expect(settingMayBeRestricted('screen_control', 33, 'com.google.android.packageinstaller')).toBe(true)
  expect(settingMayBeRestricted('notification_access', 34, 'com.android.chrome')).toBe(true)
  expect(settingMayBeRestricted('calendar', 34, 'com.google.android.packageinstaller')).toBe(false)
  expect(settingMayBeRestricted('screen_control', 32, 'com.google.android.packageinstaller')).toBe(false)
  expect(settingMayBeRestricted('screen_control', 34, 'com.android.vending')).toBe(false)
  expect(settingMayBeRestricted('screen_control', 34, null)).toBe(false)
})

it('goes straight on when the setting is not restricted', async () => {
  mocks.installer = 'com.android.vending'
  await expect(confirmRestrictedSetting('screen_control')).resolves.toBe(true)
  await expect(confirmRestrictedSetting('calendar')).resolves.toBe(true)
  mocks.os = 'ios'
  mocks.installer = 'com.google.android.packageinstaller'
  await expect(confirmRestrictedSetting('screen_control')).resolves.toBe(true)
  expect(mocks.showAlert).not.toHaveBeenCalled()
})

it('explains restricted settings and continues to the system screen on Continue', async () => {
  const result = confirmRestrictedSetting('screen_control')
  await vi.waitFor(() => expect(mocks.showAlert).toHaveBeenCalled())
  expect(lastAlert().title).toBe(RESTRICTED_SETTING_TITLE)
  press('Continue')
  await expect(result).resolves.toBe(true)
})

it('opens App info instead of the system screen', async () => {
  const result = confirmRestrictedSetting('notification_access')
  await vi.waitFor(() => expect(mocks.showAlert).toHaveBeenCalled())
  press('App info')
  await expect(result).resolves.toBe(false)
  expect(mocks.openSettings).toHaveBeenCalled()
})

it('stops when the explainer is cancelled or dismissed', async () => {
  const cancelled = confirmRestrictedSetting('screen_control')
  await vi.waitFor(() => expect(mocks.showAlert).toHaveBeenCalledTimes(1))
  press('Cancel')
  await expect(cancelled).resolves.toBe(false)
  const dismissed = confirmRestrictedSetting('screen_control')
  await vi.waitFor(() => expect(mocks.showAlert).toHaveBeenCalledTimes(2))
  lastAlert().options.onDismiss?.()
  await expect(dismissed).resolves.toBe(false)
})
