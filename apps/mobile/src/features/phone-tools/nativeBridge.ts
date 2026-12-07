import { Linking } from 'react-native'
import {
  PHONE_CAPABILITIES,
  PHONE_ERROR_CODES,
  type PhoneCapability,
  type PhoneErrorCode,
  type PhoneToolName,
} from '@pulpo/contracts'

export type CapabilityPermissionStatus = 'granted' | 'denied' | 'undetermined' | 'not_required'

export interface CapabilityStatus {
  supported: boolean
  permission: CapabilityPermissionStatus
}

export type DeviceToolExecuteResult =
  | { ok: true; text: string; data?: Record<string, unknown> }
  | { ok: false; code: PhoneErrorCode; message: string }

export interface PulpoDeviceToolsBridge {
  isAvailable(): boolean
  executeTool(tool: PhoneToolName, args: Record<string, unknown>): Promise<DeviceToolExecuteResult>
  getCapabilityStatuses(): Promise<Record<PhoneCapability, CapabilityStatus>>
  requestCapabilityPermission(capability: PhoneCapability): Promise<'granted' | 'denied' | 'not_required'>
  isDeviceLocked(): Promise<boolean>
  openSystemPermissionSettings(capability?: PhoneCapability): Promise<void>
}

interface NativePulpoDeviceToolsModule {
  executeTool?: (tool: PhoneToolName, args: Record<string, unknown>) => Promise<
    | { ok: true; text: string; data?: Record<string, unknown> }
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

function toNativeCapabilityKey(capability: PhoneCapability): string {
  return capability === 'custom_shortcuts' ? 'shortcuts' : capability
}

function defaultCapabilityStatuses(): Record<PhoneCapability, CapabilityStatus> {
  return Object.fromEntries(
    PHONE_CAPABILITIES.map((capability) => [
      capability,
      {
        supported: false,
        permission: capability === 'custom_shortcuts' ? 'not_required' : 'undetermined',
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
          if (entry && typeof entry.supported === 'boolean') {
            merged[capability] = entry
          }
        }
        return merged
      } catch {
        return defaults
      }
    },
    requestCapabilityPermission: async (capability) => {
      const mod = loadNativeModule()
      if (!mod?.requestCapabilityPermission) {
        return capability === 'custom_shortcuts' ? 'not_required' : 'denied'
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
