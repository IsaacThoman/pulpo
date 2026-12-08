import { LatestValueQueue } from '@pulpo/client-core'
import type {
  AssistantChatMode,
  PhoneCapability,
  PhoneCapabilityPolicy,
  PhoneCustomShortcut,
  PhonePlatform,
} from '@pulpo/contracts'
import { create } from 'zustand'
import { getValue, setValue } from '../../data/database'
import { registerAccountCleanup } from '../../store/accountCleanup'
import {
  DEFAULT_CAPABILITY_POLICIES,
  DEFAULT_PHONE_TOOLS_SETTINGS,
  normalizePhoneToolsSettings,
  recommendedCapabilityPolicies,
  type PhoneToolsSettings,
} from './settings'

export const PHONE_TOOLS_SETTINGS_STORAGE_KEY = 'phone-tools-settings'

const persistenceQueue = new LatestValueQueue<string, PhoneToolsSettings, void>()
let hydrationGeneration = 0

function freshDefaultSettings(): PhoneToolsSettings {
  return {
    ...DEFAULT_PHONE_TOOLS_SETTINGS,
    capabilities: { ...DEFAULT_CAPABILITY_POLICIES },
    customShortcuts: [],
  }
}

export interface PhoneToolsStoreState {
  namespace: string | null
  hydrated: boolean
  settings: PhoneToolsSettings
  hydrate: (namespace: string | null) => Promise<void>
  reset: () => void
  setCapabilityPolicy: (cap: PhoneCapability, policy: PhoneCapabilityPolicy) => Promise<void>
  enableCoreAssistant: (platform: PhonePlatform) => Promise<void>
  setEnabledInChats: (value: boolean) => Promise<void>
  setAllowWhileLocked: (value: boolean) => Promise<void>
  setAssistantChatMode: (mode: AssistantChatMode) => Promise<void>
  setAssistantModelId: (id: string | null) => Promise<void>
  setAssistantAutoListen: (value: boolean) => Promise<void>
  setAssistantAutoSpeak: (value: boolean) => Promise<void>
  upsertCustomShortcut: (shortcut: PhoneCustomShortcut) => Promise<void>
  removeCustomShortcut: (id: string) => Promise<void>
  setSmartHomeUrl: (url: string | null) => Promise<void>
}

export const usePhoneToolsStore = create<PhoneToolsStoreState>((set, get) => {
  const updateSettings = async (
    updater: (current: PhoneToolsSettings) => PhoneToolsSettings,
  ): Promise<void> => {
    const namespace = get().namespace
    const next = normalizePhoneToolsSettings(updater(get().settings))
    set({ settings: next })
    if (!namespace) return
    await persistenceQueue.enqueue(namespace, next, (latest) =>
      setValue(namespace, PHONE_TOOLS_SETTINGS_STORAGE_KEY, latest),
    )
  }

  return {
    namespace: null,
    hydrated: false,
    settings: freshDefaultSettings(),

    hydrate: async (namespace) => {
      const generation = ++hydrationGeneration
      if (!namespace) {
        set({ namespace: null, hydrated: true, settings: freshDefaultSettings() })
        return
      }
      // Immediately clear previous account settings when switching namespaces so settings never bleed across accounts.
      set((state) => (
        state.namespace === namespace
          ? state
          : { namespace, hydrated: false, settings: freshDefaultSettings() }
      ))
      try {
        const stored = await getValue<unknown>(namespace, PHONE_TOOLS_SETTINGS_STORAGE_KEY)
        if (generation !== hydrationGeneration) return
        set({
          namespace,
          hydrated: true,
          settings: normalizePhoneToolsSettings(stored),
        })
      } catch {
        if (generation !== hydrationGeneration) return
        set({
          namespace,
          hydrated: true,
          settings: freshDefaultSettings(),
        })
      }
    },

    reset: () => {
      hydrationGeneration += 1
      set({
        namespace: null,
        hydrated: false,
        settings: freshDefaultSettings(),
      })
    },

    setCapabilityPolicy: (cap, policy) =>
      updateSettings((current) => ({
        ...current,
        capabilities: {
          ...current.capabilities,
          [cap]: policy,
        },
      })),

    enableCoreAssistant: (platform) =>
      updateSettings((current) => ({
        ...current,
        enabledInChats: true,
        capabilities: recommendedCapabilityPolicies(current.capabilities, platform),
      })),

    setEnabledInChats: (enabledInChats) =>
      updateSettings((current) => ({ ...current, enabledInChats })),

    setAllowWhileLocked: (allowWhileLocked) =>
      updateSettings((current) => ({ ...current, allowWhileLocked })),

    setAssistantChatMode: (assistantChatMode) =>
      updateSettings((current) => ({ ...current, assistantChatMode })),

    setAssistantModelId: (assistantModelId) =>
      updateSettings((current) => ({
        ...current,
        assistantModelId: assistantModelId && assistantModelId.trim().length > 0
          ? assistantModelId.trim()
          : null,
      })),

    setAssistantAutoListen: (assistantAutoListen) =>
      updateSettings((current) => ({ ...current, assistantAutoListen })),

    setAssistantAutoSpeak: (assistantAutoSpeak) =>
      updateSettings((current) => ({ ...current, assistantAutoSpeak })),

    upsertCustomShortcut: (shortcut) =>
      updateSettings((current) => {
        const index = current.customShortcuts.findIndex((item) => item.id === shortcut.id)
        const nextList = index >= 0
          ? current.customShortcuts.map((item, i) => (i === index ? shortcut : item))
          : [...current.customShortcuts, shortcut]
        return {
          ...current,
          customShortcuts: nextList,
        }
      }),

    removeCustomShortcut: (id) =>
      updateSettings((current) => ({
        ...current,
        customShortcuts: current.customShortcuts.filter((item) => item.id !== id),
      })),

    setSmartHomeUrl: (smartHomeUrl) =>
      updateSettings((current) => ({
        ...current,
        smartHomeUrl: smartHomeUrl && smartHomeUrl.trim().length > 0 ? smartHomeUrl.trim() : null,
      })),
  }
})

registerAccountCleanup((namespace) => {
  if (usePhoneToolsStore.getState().namespace === namespace) {
    usePhoneToolsStore.getState().reset()
  }
})
