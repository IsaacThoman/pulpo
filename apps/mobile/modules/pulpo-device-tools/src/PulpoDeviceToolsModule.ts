import type { NativeModule } from 'expo'

export type PhoneToolName =
  | 'calendar_list_events'
  | 'calendar_create_event'
  | 'calendar_update_event'
  | 'calendar_delete_event'
  | 'alarm_set'
  | 'timer_set'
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
  | 'reminders_list'
  | 'reminders_create'
  | 'reminders_complete'
  | 'reminders_delete'
  | 'custom_shortcut_run'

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

export type PhonePermissionState = 'granted' | 'denied' | 'undetermined' | 'not_required'

export type PhonePermissionRequestResult = 'granted' | 'denied' | 'not_required'

export type PhoneErrorCode =
  | 'unsupported'
  | 'permission_denied'
  | 'invalid_arguments'
  | 'not_found'
  | 'device_locked'
  | 'unavailable'
  | 'cancelled'
  | 'execution_failed'

export interface PhoneCapabilityStatus {
  supported: boolean
  permission: PhonePermissionState
}

export type PhoneCapabilityStatuses = Record<PhoneCapability, PhoneCapabilityStatus>

export type PhoneToolResult =
  | { ok: true; text: string; data?: Record<string, unknown> }
  | { ok: false; code: PhoneErrorCode; message: string }

declare class PulpoDeviceToolsNativeModule extends NativeModule {
  executeTool(tool: PhoneToolName, args: Record<string, unknown>): Promise<PhoneToolResult>
  getCapabilityStatuses(): Promise<PhoneCapabilityStatuses>
  requestCapabilityPermission(capability: PhoneCapability): Promise<PhonePermissionRequestResult>
  isDeviceLocked(): Promise<boolean>
  openSystemPermissionSettings(capability?: PhoneCapability): Promise<void>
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
