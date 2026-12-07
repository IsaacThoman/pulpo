import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AppState,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native'
import * as Crypto from 'expo-crypto'
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
  Zap,
} from 'lucide-react-native'
import {
  phoneCustomShortcutSchema,
  type AssistantChatMode,
  type PhoneCapability,
  type PhoneCapabilityPolicy,
  type PhoneCustomShortcut,
  type PhoneCustomShortcutParam,
  type PhonePlatform,
} from '@pulpo/contracts'
import { useAppTheme } from '../../theme'
import { usePreferencesStore } from '../../store/preferences'
import { usePrototypeStore } from '../../mockup5/src/store/prototypeStore'
import {
  capabilityIcon,
  getPulpoDeviceToolsBridge,
  PHONE_CAPABILITY_META,
  resolveAssistantChatOptions,
  usePhoneToolsStore,
  type CapabilityStatus,
} from '../phone-tools'
import { getPulpoAssistantBridge } from './nativeBridge'

export interface AssistantModelOption {
  id: string
  name: string
  provider?: string
  agentEnabled?: boolean
  enabled?: boolean
}

export interface AssistantSettingsScreenProps {
  onBack?: () => void
  onOpenDataControls?: () => void
  models?: AssistantModelOption[]
  platformOverride?: PhonePlatform
}

const CHAT_MODE_OPTIONS: ReadonlyArray<{
  mode: AssistantChatMode
  title: string
  description: string
}> = [
  {
    mode: 'temporary',
    title: 'Temporary chat',
    description: 'Default — excluded from chat history and memory.',
  },
  {
    mode: 'normal_follow_default',
    title: 'Normal chat (follow default)',
    description: 'Saved normally and follows your Data Controls auto-expire setting.',
  },
  {
    mode: 'normal_expiring',
    title: 'Normal chat (expiring)',
    description: 'Saved chat that always auto-expires after your chosen period.',
  },
  {
    mode: 'normal_not_expiring',
    title: 'Normal chat (never expires)',
    description: 'Always saved permanently in your chat history.',
  },
]

const POLICY_OPTIONS: ReadonlyArray<{ value: PhoneCapabilityPolicy; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'ask', label: 'Ask' },
  { value: 'allow', label: 'Allow' },
]

const CORE_CAPABILITIES_ORDER: readonly PhoneCapability[] = [
  'calendar',
  'clock',
  'contacts',
  'device',
  'actions',
  'reminders',
]

function detectPlatform(override?: PhonePlatform): PhonePlatform {
  if (override) return override
  return Platform.OS === 'ios' ? 'ios' : 'android'
}

interface ShortcutDraft {
  id: string
  name: string
  description: string
  urlTemplate: string
  params: PhoneCustomShortcutParam[]
  confirmBeforeRun: boolean
}

function emptyShortcutDraft(): ShortcutDraft {
  return {
    id: Crypto.randomUUID(),
    name: '',
    description: '',
    urlTemplate: '',
    params: [],
    confirmBeforeRun: true,
  }
}

export function AssistantSettingsScreen({
  onBack,
  onOpenDataControls,
  models: propModels,
  platformOverride,
}: AssistantSettingsScreenProps) {
  const theme = useAppTheme()
  const platform = detectPlatform(platformOverride)

  const settings = usePhoneToolsStore((state) => state.settings)
  const setCapabilityPolicy = usePhoneToolsStore((state) => state.setCapabilityPolicy)
  const enableCoreAssistant = usePhoneToolsStore((state) => state.enableCoreAssistant)
  const setEnabledInChats = usePhoneToolsStore((state) => state.setEnabledInChats)
  const setAllowWhileLocked = usePhoneToolsStore((state) => state.setAllowWhileLocked)
  const setAssistantChatMode = usePhoneToolsStore((state) => state.setAssistantChatMode)
  const setAssistantModelId = usePhoneToolsStore((state) => state.setAssistantModelId)
  const setAssistantAutoListen = usePhoneToolsStore((state) => state.setAssistantAutoListen)
  const setAssistantAutoSpeak = usePhoneToolsStore((state) => state.setAssistantAutoSpeak)
  const upsertCustomShortcut = usePhoneToolsStore((state) => state.upsertCustomShortcut)
  const removeCustomShortcut = usePhoneToolsStore((state) => state.removeCustomShortcut)

  const automaticChatExpiration = usePreferencesStore((state) => state.automaticChatExpiration)
  const newChatAutoExpire = usePreferencesStore((state) => state.newChatAutoExpire)
  const storeModels = usePrototypeStore((state) => state.models)

  const [isDefaultAssistant, setIsDefaultAssistant] = useState(false)
  const [capabilityStatuses, setCapabilityStatuses] = useState<Partial<Record<PhoneCapability, CapabilityStatus>>>({})
  const [enablingCore, setEnablingCore] = useState(false)
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const [shortcutModalVisible, setShortcutModalVisible] = useState(false)
  const [editingShortcut, setEditingShortcut] = useState<ShortcutDraft | null>(null)
  const [shortcutError, setShortcutError] = useState<string | null>(null)

  const refreshNativeStatus = useCallback(async () => {
    const assistantBridge = getPulpoAssistantBridge()
    const deviceBridge = getPulpoDeviceToolsBridge()
    const [defaultStatus, statuses] = await Promise.all([
      platform === 'android' ? assistantBridge.isDefaultAssistant().catch(() => false) : Promise.resolve(false),
      deviceBridge.getCapabilityStatuses().catch(() => ({})),
    ])
    setIsDefaultAssistant(defaultStatus)
    setCapabilityStatuses(statuses)
  }, [platform])

  useEffect(() => {
    void refreshNativeStatus()
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshNativeStatus()
    })
    return () => sub.remove()
  }, [refreshNativeStatus])

  const availableModels = useMemo<AssistantModelOption[]>(() => {
    const source = propModels ?? storeModels
    const enabled = source.filter((model) => model.enabled !== false)
    const toolCapable = enabled.filter((model) => model.agentEnabled !== false)
    return toolCapable.length > 0 ? toolCapable : enabled
  }, [propModels, storeModels])

  const selectedModel = useMemo(
    () => availableModels.find((model) => model.id === settings.assistantModelId) ?? null,
    [availableModels, settings.assistantModelId],
  )

  const resolvedChatOptions = useMemo(
    () => resolveAssistantChatOptions({
      mode: settings.assistantChatMode,
      automaticChatExpiration,
      defaultNewChatAutoExpire: newChatAutoExpire,
    }),
    [automaticChatExpiration, newChatAutoExpire, settings.assistantChatMode],
  )

  const visibleCapabilities = useMemo(
    () => CORE_CAPABILITIES_ORDER.filter((cap) => !(platform === 'ios' && cap === 'clock')),
    [platform],
  )

  const handleEnableCoreAssistant = async () => {
    if (enablingCore) return
    setEnablingCore(true)
    try {
      await enableCoreAssistant(platform)
      const bridge = getPulpoDeviceToolsBridge()
      const coreToRequest: PhoneCapability[] = platform === 'ios'
        ? ['calendar', 'contacts', 'device', 'reminders']
        : ['calendar', 'clock', 'contacts', 'device', 'reminders']
      for (const cap of coreToRequest) {
        await bridge.requestCapabilityPermission(cap).catch(() => 'denied')
      }
      await refreshNativeStatus()
    } finally {
      setEnablingCore(false)
    }
  }

  const handleGrantPermission = async (cap: PhoneCapability) => {
    const bridge = getPulpoDeviceToolsBridge()
    const current = capabilityStatuses[cap]
    if (current?.permission === 'denied') {
      await bridge.openSystemPermissionSettings(cap)
    } else {
      await bridge.requestCapabilityPermission(cap)
    }
    await refreshNativeStatus()
  }

  const openNewShortcutModal = () => {
    setShortcutError(null)
    setEditingShortcut(emptyShortcutDraft())
    setShortcutModalVisible(true)
  }

  const openEditShortcutModal = (shortcut: PhoneCustomShortcut) => {
    setShortcutError(null)
    setEditingShortcut({
      id: shortcut.id,
      name: shortcut.name,
      description: shortcut.description,
      urlTemplate: shortcut.urlTemplate,
      params: shortcut.params.map((param) => ({ ...param })),
      confirmBeforeRun: shortcut.confirmBeforeRun,
    })
    setShortcutModalVisible(true)
  }

  const closeShortcutModal = () => {
    setShortcutModalVisible(false)
    setEditingShortcut(null)
    setShortcutError(null)
  }

  const saveShortcutDraft = async () => {
    if (!editingShortcut) return
    const parsed = phoneCustomShortcutSchema.safeParse({
      id: editingShortcut.id,
      name: editingShortcut.name,
      description: editingShortcut.description,
      urlTemplate: editingShortcut.urlTemplate,
      params: editingShortcut.params,
      confirmBeforeRun: editingShortcut.confirmBeforeRun,
    })
    if (!parsed.success) {
      setShortcutError(parsed.error.issues[0]?.message ?? 'Please check the shortcut fields.')
      return
    }
    await upsertCustomShortcut(parsed.data)
    if (settings.capabilities.custom_shortcuts === 'off') {
      await setCapabilityPolicy('custom_shortcuts', 'ask')
    }
    closeShortcutModal()
  }

  const addDraftParam = () => {
    setEditingShortcut((prev) => (
      prev && prev.params.length < 8
        ? {
            ...prev,
            params: [...prev.params, { name: '', description: '', required: false }],
          }
        : prev
    ))
  }

  const updateDraftParam = (index: number, patch: Partial<PhoneCustomShortcutParam>) => {
    setEditingShortcut((prev) => {
      if (!prev) return prev
      const next = prev.params.map((param, i) => (i === index ? { ...param, ...patch } : param))
      return { ...prev, params: next }
    })
  }

  const removeDraftParam = (index: number) => {
    setEditingShortcut((prev) => {
      if (!prev) return prev
      return { ...prev, params: prev.params.filter((_, i) => i !== index) }
    })
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.background }]}>
      {onBack ? (
        <View style={[styles.topBar, { borderBottomColor: theme.separator }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={onBack}
            style={({ pressed }) => [styles.backButton, pressed && { opacity: 0.7 }]}
          >
            <ChevronLeft color={theme.text} size={22} />
          </Pressable>
          <Text accessibilityRole="header" style={[styles.pageTitle, { color: theme.text }]}>
            Assistant & Phone Tools
          </Text>
          <View style={styles.backButton} />
        </View>
      ) : null}

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* 1. System Assistant */}
        <Text style={[styles.sectionHeader, { color: theme.secondary }]}>
          SYSTEM ASSISTANT
        </Text>
        <View style={[styles.card, { backgroundColor: theme.elevated, borderColor: theme.separator }]}>
          {platform === 'android' ? (
            <View style={styles.cardBody}>
              <View style={styles.rowBetween}>
                <View style={styles.titleWithIcon}>
                  <Sparkles color={theme.blue} size={18} />
                  <Text style={[styles.cardTitle, { color: theme.text }]}>
                    Default digital assistant
                  </Text>
                </View>
                <View
                  style={[
                    styles.pillBadge,
                    {
                      backgroundColor: theme.fill,
                      borderColor: isDefaultAssistant ? theme.green : theme.separator,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.pillBadgeText,
                      { color: isDefaultAssistant ? theme.green : theme.secondary },
                    ]}
                  >
                    {isDefaultAssistant ? 'Active' : 'Not default'}
                  </Text>
                </View>
              </View>
              <Text style={[styles.helperText, { color: theme.secondary }]}>
                Replace Google Assistant or Gemini so long-pressing the power button or corner swipe opens Pulpo instantly.
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Set Pulpo as Default Assistant"
                onPress={() => void getPulpoAssistantBridge().openDefaultAssistantSettings()}
                style={({ pressed }) => [
                  styles.primaryButton,
                  { backgroundColor: theme.blue, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                <Text style={[styles.primaryButtonText, { color: theme.accentText }]}>
                  Set Pulpo as Default Assistant
                </Text>
              </Pressable>
              <Text style={[styles.noteText, { color: theme.secondary }]}>
                Tip: You can also add the Pulpo Assistant Quick Settings Tile from your Android shade for one-tap access.
              </Text>
            </View>
          ) : (
            <View style={styles.cardBody}>
              <View style={styles.titleWithIcon}>
                <Sparkles color={theme.blue} size={18} />
                <Text style={[styles.cardTitle, { color: theme.text }]}>
                  iOS Shortcuts & Action Button
                </Text>
              </View>
              <Text style={[styles.helperText, { color: theme.secondary }]}>
                Bind “Ask Pulpo Assistant” in Apple Shortcuts to your Action Button, Back Tap, or Lock Screen widget for instant voice access.
              </Text>
            </View>
          )}
        </View>

        {/* 2. Assistant Chat History */}
        <Text style={[styles.sectionHeader, { color: theme.secondary }]}>
          ASSISTANT CHAT HISTORY
        </Text>
        <View style={[styles.card, { backgroundColor: theme.elevated, borderColor: theme.separator }]}>
          {CHAT_MODE_OPTIONS.map((option, index) => {
            const selected = settings.assistantChatMode === option.mode
            return (
              <Pressable
                key={option.mode}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={option.title}
                onPress={() => void setAssistantChatMode(option.mode)}
                style={({ pressed }) => [
                  styles.radioRow,
                  index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator },
                  pressed && { backgroundColor: theme.fill },
                ]}
              >
                <View style={styles.radioTextCol}>
                  <Text style={[styles.rowTitle, { color: theme.text }]}>
                    {option.title}
                  </Text>
                  <Text style={[styles.rowSubtitle, { color: theme.secondary }]}>
                    {option.description}
                  </Text>
                </View>
                <View
                  style={[
                    styles.radioDotOuter,
                    { borderColor: selected ? theme.blue : theme.tertiary },
                  ]}
                >
                  {selected ? (
                    <View style={[styles.radioDotInner, { backgroundColor: theme.blue }]} />
                  ) : null}
                </View>
              </Pressable>
            )
          })}

          {resolvedChatOptions.missingExpirationPeriod ? (
            <View
              style={[
                styles.warningBanner,
                { backgroundColor: theme.fill, borderTopColor: theme.separator },
              ]}
            >
              <AlertTriangle color={theme.orange} size={16} />
              <View style={styles.warningTextCol}>
                <Text style={[styles.warningTitle, { color: theme.orange }]}>
                  Auto-expiration period is disabled
                </Text>
                <Text style={[styles.warningDetail, { color: theme.secondary }]}>
                  Enable an automatic chat expiration window (24 hours or 7 days) in Data Controls so expiring assistant chats expire automatically.
                </Text>
                {onOpenDataControls ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={onOpenDataControls}
                    style={styles.inlineLinkButton}
                  >
                    <Text style={[styles.inlineLinkText, { color: theme.blue }]}>
                      Open Data Controls
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          ) : null}
        </View>

        {/* 3. Voice & Model */}
        <Text style={[styles.sectionHeader, { color: theme.secondary }]}>
          VOICE & MODEL
        </Text>
        <View style={[styles.card, { backgroundColor: theme.elevated, borderColor: theme.separator }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Assistant model"
            onPress={() => setModelPickerOpen((open) => !open)}
            style={({ pressed }) => [styles.settingRow, pressed && { backgroundColor: theme.fill }]}
          >
            <View style={styles.settingTextCol}>
              <Text style={[styles.rowTitle, { color: theme.text }]}>
                Assistant model
              </Text>
              <Text style={[styles.rowSubtitle, { color: theme.secondary }]}>
                {selectedModel ? selectedModel.name : 'Follow current chat model'}
              </Text>
            </View>
            {modelPickerOpen ? (
              <ChevronDown color={theme.secondary} size={18} />
            ) : (
              <ChevronRight color={theme.secondary} size={18} />
            )}
          </Pressable>

          {modelPickerOpen ? (
            <View style={[styles.modelPickerList, { borderTopColor: theme.separator }]}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Follow current chat model"
                onPress={() => {
                  void setAssistantModelId(null)
                  setModelPickerOpen(false)
                }}
                style={({ pressed }) => [styles.modelOptionRow, pressed && { backgroundColor: theme.fill }]}
              >
                <Text style={[styles.modelOptionText, { color: theme.text }]}>
                  Follow current chat model
                </Text>
                {settings.assistantModelId === null ? (
                  <Check color={theme.blue} size={16} />
                ) : null}
              </Pressable>
              {availableModels.map((model) => (
                <Pressable
                  key={model.id}
                  accessibilityRole="button"
                  accessibilityLabel={model.name}
                  onPress={() => {
                    void setAssistantModelId(model.id)
                    setModelPickerOpen(false)
                  }}
                  style={({ pressed }) => [
                    styles.modelOptionRow,
                    { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator },
                    pressed && { backgroundColor: theme.fill },
                  ]}
                >
                  <View style={styles.settingTextCol}>
                    <Text style={[styles.modelOptionText, { color: theme.text }]}>
                      {model.name}
                    </Text>
                    {model.provider ? (
                      <Text style={[styles.rowSubtitle, { color: theme.secondary }]}>
                        {model.provider}
                      </Text>
                    ) : null}
                  </View>
                  {settings.assistantModelId === model.id ? (
                    <Check color={theme.blue} size={16} />
                  ) : null}
                </Pressable>
              ))}
            </View>
          ) : null}

          <View style={[styles.switchRow, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator }]}>
            <View style={styles.settingTextCol}>
              <Text style={[styles.rowTitle, { color: theme.text }]}>
                Auto-listen when opened
              </Text>
              <Text style={[styles.rowSubtitle, { color: theme.secondary }]}>
                Start listening immediately when the assistant overlay opens.
              </Text>
            </View>
            <Switch
              accessibilityLabel="Auto-listen when opened"
              value={settings.assistantAutoListen}
              onValueChange={(value) => void setAssistantAutoListen(value)}
            />
          </View>

          <View style={[styles.switchRow, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator }]}>
            <View style={styles.settingTextCol}>
              <Text style={[styles.rowTitle, { color: theme.text }]}>
                Speak replies aloud
              </Text>
              <Text style={[styles.rowSubtitle, { color: theme.secondary }]}>
                Automatically read assistant answers aloud when triggered by voice.
              </Text>
            </View>
            <Switch
              accessibilityLabel="Speak replies aloud"
              value={settings.assistantAutoSpeak}
              onValueChange={(value) => void setAssistantAutoSpeak(value)}
            />
          </View>

          <View style={[styles.switchRow, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator }]}>
            <View style={styles.settingTextCol}>
              <Text style={[styles.rowTitle, { color: theme.text }]}>
                Allow basic actions while locked
              </Text>
              <Text style={[styles.rowSubtitle, { color: theme.secondary }]}>
                Timers, alarms, media & flashlight only. Personal data always requires unlock.
              </Text>
            </View>
            <Switch
              accessibilityLabel="Allow basic actions while locked"
              value={settings.allowWhileLocked}
              onValueChange={(value) => void setAllowWhileLocked(value)}
            />
          </View>
        </View>

        {/* 4. Phone Plugins ("This phone") */}
        <Text style={[styles.sectionHeader, { color: theme.secondary }]}>
          PHONE PLUGINS (“THIS PHONE”)
        </Text>
        <View style={[styles.card, { backgroundColor: theme.elevated, borderColor: theme.separator }]}>
          <View style={styles.cardBody}>
            <View style={styles.titleWithIcon}>
              <ShieldCheck color={theme.green} size={18} />
              <Text style={[styles.cardTitle, { color: theme.text }]}>
                On-device permissions
              </Text>
            </View>
            <Text style={[styles.helperText, { color: theme.secondary }]}>
              Phone plugin settings stay on this device and are never synced to the server.
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Enable Core Assistant"
              disabled={enablingCore}
              onPress={() => void handleEnableCoreAssistant()}
              style={({ pressed }) => [
                styles.primaryButton,
                { backgroundColor: theme.blue, opacity: enablingCore ? 0.6 : pressed ? 0.85 : 1 },
              ]}
            >
              <Text style={[styles.primaryButtonText, { color: theme.accentText }]}>
                {enablingCore ? 'Enabling Core Assistant…' : 'Enable Core Assistant'}
              </Text>
            </Pressable>
          </View>

          {visibleCapabilities.map((cap) => {
            const meta = PHONE_CAPABILITY_META[cap]
            const Icon = capabilityIcon(cap)
            const status = capabilityStatuses[cap]
            const policy = settings.capabilities[cap]
            const permLabel = status?.permission === 'granted'
              ? 'Granted'
              : status?.permission === 'not_required'
                ? 'Ready'
                : status?.permission === 'denied'
                  ? 'Denied'
                  : 'Needs permission'
            const permColor = status?.permission === 'granted' || status?.permission === 'not_required'
              ? theme.green
              : status?.permission === 'denied'
                ? theme.red
                : theme.orange
            const showGrantButton = status?.permission === 'undetermined' || status?.permission === 'denied'

            return (
              <View
                key={cap}
                style={[
                  styles.pluginCard,
                  { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator },
                ]}
              >
                <View style={styles.pluginHeader}>
                  <View style={[styles.pluginIconWrap, { backgroundColor: theme.fillStrong }]}>
                    <Icon color={policy === 'off' ? theme.secondary : theme.blue} size={17} />
                  </View>
                  <View style={styles.settingTextCol}>
                    <View style={styles.pluginTitleRow}>
                      <Text style={[styles.rowTitle, { color: theme.text }]}>
                        {meta.label}
                      </Text>
                      <View style={[styles.permBadge, { backgroundColor: theme.fill, borderColor: permColor }]}>
                        <Text style={[styles.permBadgeText, { color: permColor }]}>
                          {permLabel}
                        </Text>
                      </View>
                    </View>
                    <Text style={[styles.rowSubtitle, { color: theme.secondary }]}>
                      {meta.description}
                    </Text>
                  </View>
                </View>

                <View style={styles.pluginControlsRow}>
                  <View style={[styles.segmented, { backgroundColor: theme.fill, borderColor: theme.separator }]}>
                    {POLICY_OPTIONS.map((opt) => {
                      const active = policy === opt.value
                      return (
                        <Pressable
                          key={opt.value}
                          accessibilityRole="button"
                          accessibilityLabel={`${meta.label} policy ${opt.label}`}
                          accessibilityState={{ selected: active }}
                          onPress={() => void setCapabilityPolicy(cap, opt.value)}
                          style={[
                            styles.segmentItem,
                            active && { backgroundColor: theme.blue },
                          ]}
                        >
                          <Text
                            style={[
                              styles.segmentText,
                              { color: active ? theme.accentText : theme.text },
                            ]}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      )
                    })}
                  </View>

                  {showGrantButton ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Grant ${meta.label} permission`}
                      onPress={() => void handleGrantPermission(cap)}
                      style={({ pressed }) => [
                        styles.grantButton,
                        { backgroundColor: theme.fillStrong, opacity: pressed ? 0.75 : 1 },
                      ]}
                    >
                      <Text style={[styles.grantButtonText, { color: theme.blue }]}>
                        {status?.permission === 'denied' ? 'Settings' : 'Grant'}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            )
          })}

          <View style={[styles.switchRow, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator }]}>
            <View style={styles.settingTextCol}>
              <Text style={[styles.rowTitle, { color: theme.text }]}>
                Allow phone tools in regular chats
              </Text>
              <Text style={[styles.rowSubtitle, { color: theme.secondary }]}>
                Let normal Pulpo conversations use your enabled phone plugins, not just the Assistant overlay.
              </Text>
            </View>
            <Switch
              accessibilityLabel="Allow phone tools in regular chats"
              value={settings.enabledInChats}
              onValueChange={(value) => void setEnabledInChats(value)}
            />
          </View>
        </View>

        {/* 5. Custom Shortcuts (Plugins) */}
        <Text style={[styles.sectionHeader, { color: theme.secondary }]}>
          CUSTOM SHORTCUTS (PLUGINS)
        </Text>
        <View style={[styles.card, { backgroundColor: theme.elevated, borderColor: theme.separator }]}>
          <View style={styles.cardBody}>
            <View style={styles.rowBetween}>
              <View style={styles.titleWithIcon}>
                <Zap color={theme.blue} size={17} />
                <Text style={[styles.cardTitle, { color: theme.text }]}>
                  Custom shortcuts policy
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Add custom shortcut"
                onPress={openNewShortcutModal}
                style={({ pressed }) => [
                  styles.addShortcutButton,
                  { backgroundColor: theme.fillStrong, opacity: pressed ? 0.8 : 1 },
                ]}
              >
                <Plus color={theme.blue} size={15} />
                <Text style={[styles.addShortcutText, { color: theme.blue }]}>
                  Add
                </Text>
              </Pressable>
            </View>

            <View style={[styles.segmented, { backgroundColor: theme.fill, borderColor: theme.separator }]}>
              {POLICY_OPTIONS.map((opt) => {
                const active = settings.capabilities.custom_shortcuts === opt.value
                return (
                  <Pressable
                    key={opt.value}
                    accessibilityRole="button"
                    accessibilityLabel={`Custom Shortcuts policy ${opt.label}`}
                    accessibilityState={{ selected: active }}
                    onPress={() => void setCapabilityPolicy('custom_shortcuts', opt.value)}
                    style={[
                      styles.segmentItem,
                      active && { backgroundColor: theme.blue },
                    ]}
                  >
                    <Text
                      style={[
                        styles.segmentText,
                        { color: active ? theme.accentText : theme.text },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                )
              })}
            </View>

            {settings.customShortcuts.length === 0 ? (
              <Text style={[styles.helperText, { color: theme.secondary }]}>
                Add custom URL or intent templates (such as smart-home webhooks, Shortcuts, or deep links) using {'{{param}}'} placeholders.
              </Text>
            ) : null}
          </View>

          {settings.customShortcuts.map((shortcut) => (
            <View
              key={shortcut.id}
              style={[
                styles.shortcutRow,
                { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator },
              ]}
            >
              <View style={styles.settingTextCol}>
                <Text style={[styles.rowTitle, { color: theme.text }]}>
                  {shortcut.name}
                </Text>
                <Text style={[styles.rowSubtitle, { color: theme.secondary }]}>
                  {shortcut.description}
                </Text>
                <Text numberOfLines={1} style={[styles.urlPreview, { color: theme.secondary }]}>
                  {shortcut.urlTemplate}
                </Text>
              </View>
              <View style={styles.shortcutActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Edit ${shortcut.name}`}
                  onPress={() => openEditShortcutModal(shortcut)}
                  style={styles.iconActionButton}
                >
                  <Edit3 color={theme.secondary} size={16} />
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Delete ${shortcut.name}`}
                  onPress={() => void removeCustomShortcut(shortcut.id)}
                  style={styles.iconActionButton}
                >
                  <Trash2 color={theme.red} size={16} />
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      </ScrollView>

      {/* Add / Edit Custom Shortcut Modal */}
      <Modal
        visible={shortcutModalVisible}
        transparent
        animationType="slide"
        onRequestClose={closeShortcutModal}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, { backgroundColor: theme.elevated, borderColor: theme.separator }]}>
            <View style={[styles.modalHeader, { borderBottomColor: theme.separator }]}>
              <Text style={[styles.modalTitle, { color: theme.text }]}>
                {editingShortcut && settings.customShortcuts.some((s) => s.id === editingShortcut.id)
                  ? 'Edit custom shortcut'
                  : 'New custom shortcut'}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close shortcut modal"
                onPress={closeShortcutModal}
                style={styles.iconActionButton}
              >
                <X color={theme.secondary} size={20} />
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
              {editingShortcut ? (
                <>
                  <Text style={[styles.fieldLabel, { color: theme.secondary }]}>Name</Text>
                  <TextInput
                    accessibilityLabel="Shortcut name"
                    placeholder="Toggle living room lights"
                    placeholderTextColor={theme.tertiary}
                    value={editingShortcut.name}
                    onChangeText={(name) => setEditingShortcut((prev) => (prev ? { ...prev, name } : prev))}
                    style={[styles.input, { color: theme.text, backgroundColor: theme.fill, borderColor: theme.separator }]}
                  />

                  <Text style={[styles.fieldLabel, { color: theme.secondary }]}>Description</Text>
                  <TextInput
                    accessibilityLabel="Shortcut description"
                    placeholder="Runs a webhook to toggle room lights"
                    placeholderTextColor={theme.tertiary}
                    value={editingShortcut.description}
                    onChangeText={(description) => setEditingShortcut((prev) => (prev ? { ...prev, description } : prev))}
                    style={[styles.input, { color: theme.text, backgroundColor: theme.fill, borderColor: theme.separator }]}
                  />

                  <Text style={[styles.fieldLabel, { color: theme.secondary }]}>
                    URL / Intent template
                  </Text>
                  <TextInput
                    accessibilityLabel="Shortcut URL template"
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="https://example.local/lights?room={{room}}"
                    placeholderTextColor={theme.tertiary}
                    value={editingShortcut.urlTemplate}
                    onChangeText={(urlTemplate) => setEditingShortcut((prev) => (prev ? { ...prev, urlTemplate } : prev))}
                    style={[styles.input, { color: theme.text, backgroundColor: theme.fill, borderColor: theme.separator }]}
                  />
                  <Text style={[styles.noteText, { color: theme.secondary }]}>
                    Use {'{{param}}'} placeholders for dynamic values.
                  </Text>

                  <View style={styles.rowBetween}>
                    <Text style={[styles.fieldLabel, { color: theme.secondary }]}>Parameters</Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Add parameter"
                      onPress={addDraftParam}
                      style={styles.inlineLinkButton}
                    >
                      <Text style={[styles.inlineLinkText, { color: theme.blue }]}>+ Add parameter</Text>
                    </Pressable>
                  </View>

                  {editingShortcut.params.map((param, index) => (
                    <View
                      key={index}
                      style={[styles.paramCard, { backgroundColor: theme.fill, borderColor: theme.separator }]}
                    >
                      <View style={styles.rowBetween}>
                        <Text style={[styles.paramHeading, { color: theme.secondary }]}>
                          Parameter {index + 1}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Remove parameter ${index + 1}`}
                          onPress={() => removeDraftParam(index)}
                        >
                          <Trash2 color={theme.red} size={15} />
                        </Pressable>
                      </View>
                      <TextInput
                        accessibilityLabel={`Parameter ${index + 1} name`}
                        autoCapitalize="none"
                        autoCorrect={false}
                        placeholder="room (lowercase)"
                        placeholderTextColor={theme.tertiary}
                        value={param.name}
                        onChangeText={(name) => updateDraftParam(index, { name })}
                        style={[styles.input, { color: theme.text, backgroundColor: theme.elevated, borderColor: theme.separator }]}
                      />
                      <TextInput
                        accessibilityLabel={`Parameter ${index + 1} description`}
                        placeholder="Which room to toggle"
                        placeholderTextColor={theme.tertiary}
                        value={param.description}
                        onChangeText={(description) => updateDraftParam(index, { description })}
                        style={[styles.input, { color: theme.text, backgroundColor: theme.elevated, borderColor: theme.separator }]}
                      />
                      <View style={styles.rowBetween}>
                        <Text style={[styles.rowSubtitle, { color: theme.text }]}>Required</Text>
                        <Switch
                          accessibilityLabel={`Parameter ${index + 1} required`}
                          value={param.required}
                          onValueChange={(required) => updateDraftParam(index, { required })}
                        />
                      </View>
                    </View>
                  ))}

                  <View style={styles.modalToggleRow}>
                    <View style={styles.settingTextCol}>
                      <Text style={[styles.rowTitle, { color: theme.text }]}>Confirm before running</Text>
                      <Text style={[styles.rowSubtitle, { color: theme.secondary }]}>
                        Show an inline Allow / Cancel card before opening this shortcut.
                      </Text>
                    </View>
                    <Switch
                      accessibilityLabel="Confirm before running"
                      value={editingShortcut.confirmBeforeRun}
                      onValueChange={(confirmBeforeRun) =>
                        setEditingShortcut((prev) => (prev ? { ...prev, confirmBeforeRun } : prev))
                      }
                    />
                  </View>

                  {shortcutError ? (
                    <Text accessibilityRole="alert" style={[styles.errorText, { color: theme.red }]}>
                      {shortcutError}
                    </Text>
                  ) : null}

                  <View style={styles.modalFooter}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Cancel shortcut"
                      onPress={closeShortcutModal}
                      style={[styles.secondaryButton, { backgroundColor: theme.fillStrong }]}
                    >
                      <Text style={[styles.secondaryButtonText, { color: theme.text }]}>Cancel</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Save shortcut"
                      onPress={() => void saveShortcutDraft()}
                      style={[styles.primaryButton, styles.modalSaveButton, { backgroundColor: theme.blue }]}
                    >
                      <Text style={[styles.primaryButtonText, { color: theme.accentText }]}>Save shortcut</Text>
                    </Pressable>
                  </View>
                </>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pageTitle: {
    fontSize: 17,
    fontWeight: '600',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
    gap: 10,
  },
  sectionHeader: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.6,
    marginTop: 10,
    marginLeft: 4,
  },
  card: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  cardBody: {
    padding: 16,
    gap: 10,
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  titleWithIcon: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  helperText: {
    fontSize: 13,
    lineHeight: 19,
  },
  noteText: {
    fontSize: 12,
    lineHeight: 17,
  },
  pillBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pillBadgeText: {
    fontSize: 12,
    fontWeight: '600',
  },
  primaryButton: {
    minHeight: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  primaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  secondaryButton: {
    minHeight: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    paddingVertical: 10,
    flex: 1,
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  radioRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 13,
    gap: 12,
  },
  radioTextCol: {
    flex: 1,
    gap: 2,
  },
  radioDotOuter: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioDotInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  warningBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  warningTextCol: {
    flex: 1,
    gap: 4,
  },
  warningTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  warningDetail: {
    fontSize: 12,
    lineHeight: 17,
  },
  inlineLinkButton: {
    alignSelf: 'flex-start',
    paddingVertical: 2,
  },
  inlineLinkText: {
    fontSize: 13,
    fontWeight: '600',
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 13,
    gap: 12,
  },
  settingTextCol: {
    flex: 1,
    gap: 2,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: '500',
  },
  rowSubtitle: {
    fontSize: 12,
    lineHeight: 17,
  },
  modelPickerList: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
  },
  modelOptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 11,
    gap: 10,
  },
  modelOptionText: {
    fontSize: 14,
    fontWeight: '500',
  },
  pluginCard: {
    padding: 14,
    gap: 12,
  },
  pluginHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  pluginIconWrap: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  pluginTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  permBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  permBadgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  pluginControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  segmented: {
    flex: 1,
    flexDirection: 'row',
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 3,
    gap: 3,
  },
  segmentItem: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600',
  },
  grantButton: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
  },
  grantButtonText: {
    fontSize: 13,
    fontWeight: '600',
  },
  addShortcutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  addShortcutText: {
    fontSize: 13,
    fontWeight: '600',
  },
  shortcutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 10,
  },
  urlPreview: {
    fontSize: 11,
    marginTop: 2,
  },
  shortcutActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  iconActionButton: {
    padding: 8,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.52)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    maxHeight: '88%',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderTopWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '600',
  },
  modalBody: {
    padding: 18,
    gap: 10,
    paddingBottom: 28,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 4,
  },
  input: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  paramCard: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 8,
  },
  paramHeading: {
    fontSize: 12,
    fontWeight: '600',
  },
  modalToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 6,
  },
  errorText: {
    fontSize: 13,
    fontWeight: '500',
  },
  modalFooter: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 10,
  },
  modalSaveButton: {
    flex: 1,
  },
})
