import type { NativeModule } from 'expo'

export type PhoneToolName =
  | 'calendar_list_events'
  | 'calendar_create_event'
  | 'calendar_update_event'
  | 'calendar_delete_event'
  | 'alarm_set'
  | 'alarm_dismiss'
  | 'alarm_snooze'
  | 'timer_set'
  | 'timer_dismiss'
  | 'alarms_open'
  | 'timers_open'
  | 'contacts_search'
  | 'device_status'
  | 'device_control'
  | 'location_get'
  | 'clipboard_read'
  | 'clipboard_write'
  | 'maps_navigate'
  | 'call_prepare'
  | 'message_draft'
  | 'open_url'
  | 'app_open'
  | 'apps_list'
  | 'call_start'
  | 'share_text'
  | 'camera_open'
  | 'contacts_add'
  | 'settings_panel'
  | 'media_play'
  | 'health_read'
  | 'screen_time_read'
  | 'notifications_read'
  | 'notification_reply'
  | 'notification_dismiss'
  | 'media_now_playing'
  | 'smart_home_list'
  | 'smart_home_call'
  | 'sms_send'
  | 'sms_read'
  | 'call_log_read'
  | 'phone_screen_view'
  | 'phone_screen_tap'
  | 'phone_screen_type'
  | 'phone_screen_swipe'
  | 'phone_screen_action'
  | 'reminders_list'
  | 'reminders_create'
  | 'reminders_complete'
  | 'reminders_delete'
  | 'custom_shortcut_run'

/**
 * Native permission keys (not the contract's capability packs). Besides the runtime permissions,
 * Android has:
 * - `calls`: CALL_PHONE, so `call_start` calls directly instead of opening the dialer.
 * - `write_settings`: "Modify system settings", for brightness and auto-rotate. Special access:
 *   `granted` or `denied`; requesting opens its settings screen and resolves `denied` until granted.
 * - `health`: every Health Connect read permission Pulpo declares. `undetermined` until the first
 *   request (a Health Connect dialog), then `denied` unless all are granted. When Health Connect
 *   must be installed or updated it is `denied` and requesting opens the Play Store. `supported`
 *   is false (`not_required`) below Android 9.
 * - `screen_time`: usage access (special access, like `write_settings`).
 * - `notification_access`: Pulpo's notification listener (special access, like `write_settings`).
 * - `media`: needs no permission (`not_required`).
 */
export type PhoneCapability =
  | 'calendar'
  | 'reminders'
  | 'clock'
  | 'contacts'
  | 'location'
  | 'device'
  | 'clipboard'
  | 'actions'
  | 'shortcuts'
  | 'dnd'
  | 'notifications'
  | 'calls'
  | 'write_settings'
  | 'health'
  | 'screen_time'
  | 'notification_access'
  | 'media'
  | 'smart_home'
  | 'sms_calls'
  | 'screen_control'

export type PhonePermissionState = 'granted' | 'denied' | 'undetermined' | 'not_required'

export type PhonePermissionRequestResult = 'granted' | 'denied' | 'not_required'

export type PhoneErrorCode =
  | 'unsupported'
  | 'permission_denied'
  | 'invalid_arguments'
  | 'not_found'
  | 'device_locked'
  | 'unavailable'
  | 'timeout'
  | 'cancelled'
  | 'execution_failed'

export interface PhoneCapabilityStatus {
  supported: boolean
  permission: PhonePermissionState
}

export type PhoneCapabilityStatuses = Record<PhoneCapability, PhoneCapabilityStatus>

export type PhoneToolResult =
  | { ok: true; text: string; data?: Record<string, unknown>; image?: { mimeType: 'image/jpeg' | 'image/png'; data: string; width: number; height: number } }
  | { ok: false; code: PhoneErrorCode; message: string }

declare class PulpoDeviceToolsNativeModule extends NativeModule {
  executeTool(tool: PhoneToolName, args: Record<string, unknown>): Promise<PhoneToolResult>
  getCapabilityStatuses(): Promise<PhoneCapabilityStatuses>
  requestCapabilityPermission(capability: PhoneCapability): Promise<PhonePermissionRequestResult>
  isDeviceLocked(): Promise<boolean>
  openSystemPermissionSettings(capability?: PhoneCapability): Promise<void>
  setNavigationBarTheme?(dark: boolean): Promise<void>
  getInstallerPackageName?(): Promise<string | null>
}

export const ALL_PHONE_CAPABILITIES: readonly PhoneCapability[] = [
  'calendar',
  'reminders',
  'clock',
  'contacts',
  'location',
  'device',
  'clipboard',
  'actions',
  'shortcuts',
  'dnd',
  'notifications',
  'calls',
  'write_settings',
  'health',
  'screen_time',
  'notification_access',
  'media',
  'smart_home',
  'sms_calls',
  'screen_control',
] as const

let cachedNativeModule: PulpoDeviceToolsNativeModule | null | undefined

function getNativeModule(): PulpoDeviceToolsNativeModule | null {
  if (cachedNativeModule !== undefined) {
    return cachedNativeModule
  }
  try {
    const expo = require('expo') as {
      requireOptionalNativeModule?: <T>(name: string) => T | null
    }
    cachedNativeModule = expo.requireOptionalNativeModule?.<PulpoDeviceToolsNativeModule>('PulpoDeviceTools') ?? null
  } catch {
    cachedNativeModule = null
  }
  return cachedNativeModule
}

function unsupportedStatuses(): PhoneCapabilityStatuses {
  return {
    calendar: { supported: false, permission: 'not_required' },
    reminders: { supported: false, permission: 'not_required' },
    clock: { supported: false, permission: 'not_required' },
    contacts: { supported: false, permission: 'not_required' },
    location: { supported: false, permission: 'not_required' },
    device: { supported: false, permission: 'not_required' },
    clipboard: { supported: false, permission: 'not_required' },
    actions: { supported: false, permission: 'not_required' },
    shortcuts: { supported: false, permission: 'not_required' },
    dnd: { supported: false, permission: 'not_required' },
    notifications: { supported: false, permission: 'not_required' },
    calls: { supported: false, permission: 'not_required' },
    write_settings: { supported: false, permission: 'not_required' },
    health: { supported: false, permission: 'not_required' },
    screen_time: { supported: false, permission: 'not_required' },
    notification_access: { supported: false, permission: 'not_required' },
    media: { supported: false, permission: 'not_required' },
    smart_home: { supported: false, permission: 'not_required' },
    sms_calls: { supported: false, permission: 'not_required' },
    screen_control: { supported: false, permission: 'not_required' },
  }
}

export function isDeviceToolsAvailable(): boolean {
  return getNativeModule() !== null
}

export async function executeTool(
  tool: PhoneToolName,
  args: Record<string, unknown> = {},
): Promise<PhoneToolResult> {
  const nativeModule = getNativeModule()
  if (!nativeModule) {
    return {
      ok: false,
      code: 'unsupported',
      message: `Device tool "${tool}" is not available on this platform.`,
    }
  }
  return nativeModule.executeTool(tool, args)
}

export async function getCapabilityStatuses(): Promise<PhoneCapabilityStatuses> {
  const nativeModule = getNativeModule()
  if (!nativeModule) {
    return unsupportedStatuses()
  }
  return nativeModule.getCapabilityStatuses()
}

export async function requestCapabilityPermission(
  capability: PhoneCapability,
): Promise<PhonePermissionRequestResult> {
  const nativeModule = getNativeModule()
  if (!nativeModule) {
    return 'denied'
  }
  return nativeModule.requestCapabilityPermission(capability)
}

export async function isDeviceLocked(): Promise<boolean> {
  const nativeModule = getNativeModule()
  if (!nativeModule) {
    return false
  }
  return nativeModule.isDeviceLocked()
}

export async function openSystemPermissionSettings(capability?: PhoneCapability): Promise<void> {
  const nativeModule = getNativeModule()
  if (!nativeModule) {
    return
  }
  return nativeModule.openSystemPermissionSettings(capability)
}

/**
 * Styles the system navigation bar for a dark or light app surface, without the contrast scrim.
 * React Native only does this once per activity, from the system theme. No-op off Android and in
 * binaries built before the native function existed.
 */
export async function setNavigationBarTheme(dark: boolean): Promise<void> {
  await getNativeModule()?.setNavigationBarTheme?.(dark)
}

/** The store or app that installed Pulpo (`com.android.vending` for Google Play), or null when unknown. */
export async function getInstallerPackageName(): Promise<string | null> {
  return await getNativeModule()?.getInstallerPackageName?.() ?? null
}

export interface PulpoDeviceToolsApi {
  readonly isAvailable: boolean
  executeTool: typeof executeTool
  getCapabilityStatuses: typeof getCapabilityStatuses
  requestCapabilityPermission: typeof requestCapabilityPermission
  isDeviceLocked: typeof isDeviceLocked
  openSystemPermissionSettings: typeof openSystemPermissionSettings
}

const PulpoDeviceTools: PulpoDeviceToolsApi = {
  get isAvailable() {
    return isDeviceToolsAvailable()
  },
  executeTool,
  getCapabilityStatuses,
  requestCapabilityPermission,
  isDeviceLocked,
  openSystemPermissionSettings,
}

export default PulpoDeviceTools
