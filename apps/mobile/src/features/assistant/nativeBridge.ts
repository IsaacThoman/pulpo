export interface AssistContext {
  text?: string
  packageName?: string
  title?: string
  screenshotPath?: string
  capturedAt: number
}

export interface SpeechPartialEvent {
  text: string
}

export interface SpeechResultEvent {
  text: string
}

export interface SpeechErrorEvent {
  code?: number | string
  message: string
}

export interface AssistantSubscription {
  remove: () => void
}

export interface PulpoAssistantBridge {
  isAvailable(): boolean
  isDefaultAssistant(): Promise<boolean>
  openDefaultAssistantSettings(): Promise<void>
  getPendingAssistContext(): Promise<AssistContext | null>
  clearPendingAssistContext(): Promise<void>
  startNativeSpeechRecognition(locale?: string): Promise<boolean>
  stopNativeSpeechRecognition(): Promise<void>
  dismissAssistantOverlay(): Promise<void>
  addSpeechPartialListener(listener: (event: SpeechPartialEvent) => void): AssistantSubscription
  addSpeechResultListener(listener: (event: SpeechResultEvent) => void): AssistantSubscription
  addSpeechErrorListener(listener: (event: SpeechErrorEvent) => void): AssistantSubscription
  addSpeechEndListener(listener: () => void): AssistantSubscription
}

interface NativePulpoAssistantModule {
  isDefaultAssistant?: () => Promise<boolean>
  openDefaultAssistantSettings?: () => Promise<void>
  getPendingAssistContext?: () => Promise<AssistContext | null>
  clearPendingAssistContext?: () => Promise<void>
  startNativeSpeechRecognition?: (locale?: string) => Promise<boolean>
  stopNativeSpeechRecognition?: () => Promise<void>
  dismissAssistantOverlay?: () => Promise<void>
  addSpeechPartialListener?: (listener: (event: SpeechPartialEvent) => void) => AssistantSubscription
  addSpeechResultListener?: (listener: (event: SpeechResultEvent) => void) => AssistantSubscription
  addSpeechErrorListener?: (listener: (event: SpeechErrorEvent) => void) => AssistantSubscription
  addSpeechEndListener?: (listener: () => void) => AssistantSubscription
  addListener?: (eventName: string, listener: (event: unknown) => void) => AssistantSubscription
}

const NOOP_SUBSCRIPTION: AssistantSubscription = { remove: () => undefined }

function loadNativeModule(): NativePulpoAssistantModule | null {
  if (typeof (globalThis as { __DEV__?: unknown }).__DEV__ === 'undefined') return null
  try {
    const core = require('expo-modules-core') as { requireOptionalNativeModule?: <T>(name: string) => T | null }
    return core.requireOptionalNativeModule?.<NativePulpoAssistantModule>('PulpoAssistant') ?? null
  } catch {
    return null
  }
}

function subscribeToNativeEvent<T>(
  mod: NativePulpoAssistantModule | null,
  helperName: 'addSpeechPartialListener' | 'addSpeechResultListener' | 'addSpeechErrorListener' | 'addSpeechEndListener',
  eventNames: readonly string[],
  listener: (event: T) => void,
): AssistantSubscription {
  if (!mod) return NOOP_SUBSCRIPTION
  const helper = mod[helperName]
  if (typeof helper === 'function') {
    try {
      return (helper as (cb: (event: T) => void) => AssistantSubscription)(listener)
    } catch {
      return NOOP_SUBSCRIPTION
    }
  }
  if (typeof mod.addListener === 'function' && eventNames.length > 0) {
    try {
      return mod.addListener(eventNames[0]!, (payload) => listener(payload as T))
    } catch {
      return NOOP_SUBSCRIPTION
    }
  }
  return NOOP_SUBSCRIPTION
}

function createDefaultBridge(): PulpoAssistantBridge {
  return {
    isAvailable: () => loadNativeModule() !== null,
    isDefaultAssistant: async () => {
      const mod = loadNativeModule()
      if (!mod?.isDefaultAssistant) return false
      try {
        return Boolean(await mod.isDefaultAssistant())
      } catch {
        return false
      }
    },
    openDefaultAssistantSettings: async () => {
      const mod = loadNativeModule()
      if (!mod?.openDefaultAssistantSettings) return
      await mod.openDefaultAssistantSettings()
    },
    getPendingAssistContext: async () => {
      const mod = loadNativeModule()
      if (!mod?.getPendingAssistContext) return null
      try {
        return await mod.getPendingAssistContext()
      } catch {
        return null
      }
    },
    clearPendingAssistContext: async () => {
      const mod = loadNativeModule()
      if (!mod?.clearPendingAssistContext) return
      await mod.clearPendingAssistContext().catch(() => undefined)
    },
    startNativeSpeechRecognition: async (locale) => {
      const mod = loadNativeModule()
      if (!mod?.startNativeSpeechRecognition) return false
      try {
        return Boolean(await mod.startNativeSpeechRecognition(locale))
      } catch {
        return false
      }
    },
    stopNativeSpeechRecognition: async () => {
      const mod = loadNativeModule()
      if (!mod?.stopNativeSpeechRecognition) return
      await mod.stopNativeSpeechRecognition().catch(() => undefined)
    },
    dismissAssistantOverlay: async () => {
      const mod = loadNativeModule()
      if (!mod?.dismissAssistantOverlay) return
      await mod.dismissAssistantOverlay().catch(() => undefined)
    },
    addSpeechPartialListener: (listener) =>
      subscribeToNativeEvent(
        loadNativeModule(),
        'addSpeechPartialListener',
        ['onSpeechPartial', 'speechPartial'],
        (raw) => {
          const text = typeof raw === 'string'
            ? raw
            : typeof (raw as { text?: unknown } | null)?.text === 'string'
              ? (raw as { text: string }).text
              : ''
          listener({ text })
        },
      ),
    addSpeechResultListener: (listener) =>
      subscribeToNativeEvent(
        loadNativeModule(),
        'addSpeechResultListener',
        ['onSpeechResult', 'speechResult'],
        (raw) => {
          const text = typeof raw === 'string'
            ? raw
            : typeof (raw as { text?: unknown } | null)?.text === 'string'
              ? (raw as { text: string }).text
              : ''
          listener({ text })
        },
      ),
    addSpeechErrorListener: (listener) =>
      subscribeToNativeEvent(
        loadNativeModule(),
        'addSpeechErrorListener',
        ['onSpeechError', 'speechError'],
        (raw) => {
          if (typeof raw === 'string') {
            listener({ message: raw })
            return
          }
          const obj = raw as { code?: number | string; message?: unknown } | null
          listener({
            code: obj?.code,
            message: typeof obj?.message === 'string' ? obj.message : 'Speech recognition error',
          })
        },
      ),
    addSpeechEndListener: (listener) =>
      subscribeToNativeEvent(
        loadNativeModule(),
        'addSpeechEndListener',
        ['onSpeechEnd', 'speechEnd'],
        () => listener(),
      ),
  }
}

const defaultBridge = createDefaultBridge()
let overrideBridge: PulpoAssistantBridge | null = null

export function getPulpoAssistantBridge(): PulpoAssistantBridge {
  return overrideBridge ?? defaultBridge
}

export function setPulpoAssistantBridgeForTesting(bridge: PulpoAssistantBridge | null): void {
  overrideBridge = bridge
}
