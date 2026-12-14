import { Linking, Platform } from 'react-native'
import { getInstallerPackageName } from '../../../modules/pulpo-device-tools'
import { showAlert } from '../../platform/materialActions'
import type { PhonePermissionKey } from '../phone-tools/nativeBridge'

/** Access Android 13+ marks as a "restricted setting" for apps a store didn't install. */
const RESTRICTED_KEYS: ReadonlySet<PhonePermissionKey> = new Set<PhonePermissionKey>(['screen_control', 'notification_access'])

/** App stores that install through a package session, which Android doesn't restrict. */
const STORE_INSTALLERS: ReadonlySet<string> = new Set([
  'com.android.vending',
  'com.sec.android.app.samsungapps',
  'com.amazon.venezia',
  'com.huawei.appmarket',
])

const ANDROID_RESTRICTED_SETTINGS_SDK = 33

export const RESTRICTED_SETTING_TITLE = 'Allow restricted settings first'
export const RESTRICTED_SETTING_MESSAGE = 'Android blocks this setting for apps installed outside an app store. If Pulpo’s switch is greyed out, open App info, tap ⋮, then Allow restricted settings, and come back.'

/** Whether Android may grey out `key`'s system switch: Android 13+, installed from a downloaded APK. Unknown installers, like adb, aren't restricted. */
export function settingMayBeRestricted(key: PhonePermissionKey, sdk: number, installer: string | null): boolean {
  return RESTRICTED_KEYS.has(key) && sdk >= ANDROID_RESTRICTED_SETTINGS_SDK && installer !== null && !STORE_INSTALLERS.has(installer)
}

/**
 * Before opening a restricted system setting, explains how to unblock it on a sideloaded install.
 * Resolves true to go on to the system screen; App info, Cancel or dismissing resolve false.
 */
export async function confirmRestrictedSetting(key: PhonePermissionKey): Promise<boolean> {
  if (Platform.OS !== 'android' || !RESTRICTED_KEYS.has(key)) return true
  const installer = await getInstallerPackageName().catch(() => null)
  if (!settingMayBeRestricted(key, Number(Platform.Version), installer)) return true
  return await new Promise<boolean>((resolve) => {
    showAlert(RESTRICTED_SETTING_TITLE, RESTRICTED_SETTING_MESSAGE, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'App info', onPress: () => { resolve(false); void Linking.openSettings() } },
      { text: 'Continue', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) })
  })
}
