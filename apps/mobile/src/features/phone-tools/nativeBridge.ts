import { Linking } from 'react-native'
import {
  PHONE_CAPABILITIES,
  PHONE_ERROR_CODES,
  type PhoneCapability,
  type PhoneErrorCode,
  type PhoneToolImage,
  type PhoneToolName,
} from '@pulpo/contracts'

export type CapabilityPermissionStatus = 'granted' | 'denied' | 'undetermined' | 'not_required'

export interface CapabilityStatus {
  supported: boolean
  permission: CapabilityPermissionStatus
}

/**
 * Native permissions that sit under a capability rather than gating all of it: direct calling
 * (`call_start` without the dialer), Do Not Disturb access and changing system settings
 * (brightness, auto-rotate). Each is requested on its own from Settings.
 */
export const PHONE_EXTRA_PERMISSIONS = ['calls', 'dnd', 'write_settings'] as const
export type PhoneExtraPermission = typeof PHONE_EXTRA_PERMISSIONS[number]
export type PhonePermissionKey = PhoneCapability | PhoneExtraPermission

/** Capability statuses, plus the extra permissions the native module reports on this platform. */
export type PhoneCapabilityStatuses = Record<PhoneCapability, CapabilityStatus>
  & Partial<Record<PhoneExtraPermission, CapabilityStatus>>

export type DeviceToolExecuteResult =
  | { ok: true; text: string; data?: Record<string, unknown>; image?: PhoneToolImage }
  | { ok: false; code: PhoneErrorCode; message: string }

export interface PulpoDeviceToolsBridge {
  isAvailable(): boolean
  executeTool(tool: PhoneToolName, args: Record<string, unknown>): Promise<DeviceToolExecuteResult>
  getCapabilityStatuses(): Promise<PhoneCapabilityStatuses>
  requestCapabilityPermission(capability: PhonePermissionKey): Promise<'granted' | 'denied' | 'not_required'>
  isDeviceLocked(): Promise<boolean>
  openSystemPermissionSettings(capability?: PhonePermissionKey): Promise<void>
}

interface NativePulpoDeviceToolsModule {
  executeTool?: (tool: PhoneToolName, args: Record<string, unknown>) => Promise<
    | { ok: true; text: string; data?: Record<string, unknown>; image?: PhoneToolImage }
    | { ok: false; code: string; message: string }
  >
  getCapabilityStatuses?: () => Promise<Record<string, CapabilityStatus | undefined>>
  requestCapabilityPermission?: (capability: string) => Promise<'granted' | 'denied' | 'not_required'>
  isDeviceLocked?: () => Promise<boolean>
  openSystemPermissionSettings?: (capability?: string) => Promise<void>
}

function normalizeNativeErrorCode(code: string): PhoneErrorCode {
  if ((PHONE_ERROR_CODES as readonly string[]).includes(code)) {
    return code as PhoneErrorCode
  }
  switch (code) {
    case 'invalid_arguments':
      return 'invalid_request'
    case 'cancelled':
      return 'user_denied'
    case 'execution_failed':
      return 'failed'
    default:
      return 'failed'
  }
}

/** Capabilities that never need an OS permission. */
const NO_PERMISSION_CAPABILITIES: ReadonlySet<PhonePermissionKey> = new Set<PhonePermissionKey>(['custom_shortcuts', 'media', 'smart_home'])

function toNativeCapabilityKey(capability: PhonePermissionKey): string {
  return capability === 'custom_shortcuts' ? 'shortcuts' : capability
}

function isCapabilityStatus(entry: unknown): entry is CapabilityStatus {
  return Boolean(entry) && typeof (entry as CapabilityStatus).supported === 'boolean'
    && typeof (entry as CapabilityStatus).permission === 'string'
}

function defaultCapabilityStatuses(): PhoneCapabilityStatuses {
  return Object.fromEntries(
    PHONE_CAPABILITIES.map((capability) => [
      capability,
      {
        supported: false,
        permission: NO_PERMISSION_CAPABILITIES.has(capability) ? 'not_required' : 'undetermined',
      },
    ]),
  ) as Record<PhoneCapability, CapabilityStatus>
}

function loadNativeModule(): NativePulpoDeviceToolsModule | null {
  if (typeof (globalThis as { __DEV__?: unknown }).__DEV__ === 'undefined') return null
  try {
    const core = require('expo-modules-core') as { requireOptionalNativeModule?: <T>(name: string) => T | null }
    return core.requireOptionalNativeModule?.<NativePulpoDeviceToolsModule>('PulpoDeviceTools') ?? null
  } catch {
    return null
  }
}

function createDefaultBridge(): PulpoDeviceToolsBridge {
  return {
    isAvailable: () => loadNativeModule() !== null,
    executeTool: async (tool, args) => {
      const mod = loadNativeModule()
      if (!mod?.executeTool) {
        return {
          ok: false,
          code: 'unavailable',
          message: 'Phone tools native module is not available on this build.',
        }
      }
      const result = await mod.executeTool(tool, args)
      if (result.ok) return result
      return {
        ok: false,
        code: normalizeNativeErrorCode(result.code),
        message: result.message,
      }
    },
    getCapabilityStatuses: async () => {
      const defaults = defaultCapabilityStatuses()
      const mod = loadNativeModule()
      if (!mod?.getCapabilityStatuses) return defaults
      try {
        const raw = await mod.getCapabilityStatuses()
        const merged = { ...defaults }
        for (const capability of PHONE_CAPABILITIES) {
          const entry = raw?.[capability] ?? raw?.[toNativeCapabilityKey(capability)]
          if (isCapabilityStatus(entry)) {
            merged[capability] = entry
          }
        }
        // Builds without a key leave it out, so Settings hides its row.
        for (const permission of PHONE_EXTRA_PERMISSIONS) {
          const entry = raw?.[permission]
          if (isCapabilityStatus(entry)) merged[permission] = entry
        }
        return merged
      } catch {
        return defaults
      }
    },
    requestCapabilityPermission: async (capability) => {
      const mod = loadNativeModule()
      if (!mod?.requestCapabilityPermission) {
        return NO_PERMISSION_CAPABILITIES.has(capability) ? 'not_required' : 'denied'
      }
      return mod.requestCapabilityPermission(toNativeCapabilityKey(capability))
    },
    isDeviceLocked: async () => {
      const mod = loadNativeModule()
      if (!mod?.isDeviceLocked) return false
      try {
        return Boolean(await mod.isDeviceLocked())
      } catch {
        return false
      }
    },
    openSystemPermissionSettings: async (capability) => {
      const mod = loadNativeModule()
      if (mod?.openSystemPermissionSettings) {
        await mod.openSystemPermissionSettings(capability ? toNativeCapabilityKey(capability) : undefined)
        return
      }
      await Linking.openSettings().catch(() => undefined)
    },
  }
}

const defaultBridge = createDefaultBridge()
let overrideBridge: PulpoDeviceToolsBridge | null = null

export function getPulpoDeviceToolsBridge(): PulpoDeviceToolsBridge {
  return overrideBridge ?? defaultBridge
}

export function setPulpoDeviceToolsBridgeForTesting(bridge: PulpoDeviceToolsBridge | null): void {
  overrideBridge = bridge
}
