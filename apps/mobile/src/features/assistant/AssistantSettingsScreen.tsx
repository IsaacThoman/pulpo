import { useCallback, useEffect, useState } from 'react'
import { AppState, Platform, Text } from 'react-native'
import { Button, Section, Text as NativeText } from '@expo/ui/swift-ui'
import { foregroundStyle } from '@expo/ui/swift-ui/modifiers'
import { phoneCapabilitiesFor, type AssistantChatMode, type PhoneCapability, type PhoneCapabilityPolicy, type PhonePlatform } from '@pulpo/contracts'
import { isDefaultAssistant, isPulpoAssistantAvailable, openDefaultAssistantSettings } from '../../../modules/pulpo-assistant'
import { usePrototypeStore } from '../../mockup5/src/store/prototypeStore'
import { useAppTheme } from '../../mockup5/src/theme'
import { Card, ListRow, SectionTitle } from '../../mockup5/src/components/PrototypeUI'
import { NativeSettingsLink, NativeToggleRow } from '../../mockup5/src/components/NativeSettingsRows'
import { MaterialButton, MaterialToggleRow } from '../../platform/MaterialUI'
import { NativeChoiceRow } from '../../platform/NativeChoiceRow'
import { showActions, showAlert } from '../../platform/materialActions'
import { showSnackbar } from '../../platform/snackbar'
import { SpeechPicker as ModelPicker } from '../speech/SpeechPicker'
import { getPulpoDeviceToolsBridge, PHONE_EXTRA_PERMISSIONS, type CapabilityStatus, type PhoneExtraPermission, type PhonePermissionKey } from '../phone-tools/nativeBridge'
import { OPT_IN_CAPABILITIES, PHONE_CAPABILITY_META, PHONE_EXTRA_PERMISSION_META, resolveAssistantChatOptions } from '../phone-tools/settings'
import { usePhoneToolsStore } from '../phone-tools/store'
import { PHONE_CAPABILITY_SYMBOLS, PHONE_EXTRA_PERMISSION_SYMBOLS } from '../phone-tools/icons'
import { capabilitiesNeedingAccess, requestAccessInTurn, type AccessChoice } from './recommendedAccess'
import { confirmRestrictedSetting } from './restrictedSettings'

const POLICY_OPTIONS: readonly { value: PhoneCapabilityPolicy; label: string; detail: string }[] = [
  { value: 'off', label: 'Off', detail: 'Pulpo can’t use it.' },
  { value: 'ask', label: 'Ask first', detail: 'Pulpo asks in the chat each time.' },
  { value: 'allow', label: 'Allow', detail: 'Pulpo uses it without asking.' },
]

const CHAT_MODES: readonly { value: AssistantChatMode; label: string; footer: string }[] = [
  { value: 'temporary', label: 'Temporary', footer: 'Assistant chats aren’t saved to your chat history or used for memories.' },
  { value: 'normal_follow_default', label: 'Like new chats', footer: 'Assistant chats are saved, and expire when new chats you start do, using Automatic expiration in Data Controls.' },
  { value: 'normal_expiring', label: 'Saved, then expire', footer: 'Assistant chats are saved, then moved to Trash after the Automatic expiration period in Data Controls.' },
  { value: 'normal_not_expiring', label: 'Saved', footer: 'Assistant chats are saved to your chat history until you delete them.' },
]

const EXPIRATION_LABELS = { disabled: 'Disabled', '24h': '24 hours', '7d': '7 days' } as const
const CHAT_DEFAULT_MODEL = ''
const MAX_SHORTCUTS = 20

const IN_CHATS_DETAIL = 'Let Pulpo use the tools below in chats with agent models.'
const LOCKED_DETAIL = 'Timers, alarms, media, and device controls only. Personal data always needs you to unlock.'
const PHONE_TOOLS_FOOTER = 'These settings stay on this phone. Pulpo only uses a tool after you allow it here and in system settings.'
const PHONE_TOOLS_OFF = 'Phone tools are turned off on this Pulpo instance.'
const RECOMMENDED_FOOTER = 'Recommended settings allow the everyday tools and ask first before opening apps or running shortcuts.'
const SHORTCUTS_FOOTER = 'A shortcut opens a link or app, filling in values Pulpo chooses, like a smart-home webhook or a Shortcuts automation.'
const PERSONAL_DATA_FOOTER = 'These stay off until you turn them on. Recommended settings don’t change them.'

/** Access Android grants on a system settings screen, not in a prompt: asking opens that screen. */
const SETTINGS_SCREEN_PERMISSIONS: ReadonlySet<PhonePermissionKey> = new Set<PhonePermissionKey>(['health', 'screen_time', 'notification_access', 'screen_control', 'dnd', 'write_settings'])

function phonePlatform(): PhonePlatform {
  return Platform.OS === 'ios' ? 'ios' : 'android'
}

/** Whether Pulpo is the default assistant, and which phone permissions it has. Refreshes on return from system settings. */
function usePhoneStatus(assistantAvailable: boolean) {
  const [defaultAssistant, setDefaultAssistant] = useState(false)
  const [statuses, setStatuses] = useState<Partial<Record<PhonePermissionKey, CapabilityStatus>>>({})
  const refresh = useCallback(async () => {
    const [isDefault, next] = await Promise.all([
      assistantAvailable ? isDefaultAssistant().catch(() => false) : false,
      getPulpoDeviceToolsBridge().getCapabilityStatuses().catch(() => ({})),
    ])
    setDefaultAssistant(isDefault)
    setStatuses(next)
  }, [assistantAvailable])
  useEffect(() => {
    void refresh()
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void refresh() })
    return () => subscription.remove()
  }, [refresh])
  return { defaultAssistant, statuses, refresh }
}

/** What a capability row says under its title: the OS permission it still needs, or what it does. */
function capabilityDetail(capability: PhoneCapability, policy: PhoneCapabilityPolicy, status: CapabilityStatus | undefined): string {
  if (policy !== 'off' && status?.permission === 'denied') return 'Allow access in system settings to use this.'
  if (policy !== 'off' && status?.permission === 'undetermined') return 'Needs access on this phone.'
  const meta = PHONE_CAPABILITY_META[capability]
  return meta.privacyNote ? `${meta.description} ${meta.privacyNote}` : meta.description
}

/** Asks for a permission, or opens the system screen where the user grants it. */
function requestAccess(key: PhonePermissionKey, status: CapabilityStatus | undefined, refresh: () => Promise<void>): void {
  const bridge = getPulpoDeviceToolsBridge()
  if (status?.permission === 'denied' && !SETTINGS_SCREEN_PERMISSIONS.has(key)) {
    void bridge.openSystemPermissionSettings(key)
    return
  }
  void confirmRestrictedSetting(key).then(async (proceed) => {
    if (!proceed) return
    await bridge.requestCapabilityPermission(key).catch(() => undefined)
    await refresh()
  })
}

/** The permission action a capability row offers, when it is on but the OS hasn’t granted access. */
function permissionAction(capability: PhoneCapability, policy: PhoneCapabilityPolicy, status: CapabilityStatus | undefined, refresh: () => Promise<void>) {
  if (policy === 'off') return null
  if (status?.permission === 'denied') return { label: 'Open system settings', onPress: () => requestAccess(capability, status, refresh) }
  if (status?.permission === 'undetermined') return { label: 'Allow access', onPress: () => requestAccess(capability, status, refresh) }
  return null
}

/** The extra permissions shown under `capability`'s row: ones this phone reports and that need granting. */
function extraPermissionsFor(capability: PhoneCapability, policy: PhoneCapabilityPolicy, statuses: Partial<Record<PhonePermissionKey, CapabilityStatus>>): PhoneExtraPermission[] {
  if (policy === 'off') return []
  return PHONE_EXTRA_PERMISSIONS.filter((permission) => PHONE_EXTRA_PERMISSION_META[permission].capability === capability
    && statuses[permission]?.supported === true && statuses[permission]?.permission !== 'not_required')
}

/** Granted access is turned off in system settings; otherwise the row asks for it. */
function extraPermissionPress(permission: PhoneExtraPermission, status: CapabilityStatus | undefined, refresh: () => Promise<void>): void {
  if (status?.permission === 'granted') {
    void getPulpoDeviceToolsBridge().openSystemPermissionSettings(permission)
    return
  }
  requestAccess(permission, status, refresh)
}

const extraPermissionValue = (status: CapabilityStatus | undefined) => status?.permission === 'granted' ? 'Allowed' : 'Off'

/** The in-app explainer shown before a tool's system permission prompt. Back or outside stops the run. */
function explainAccess(capability: PhoneCapability): Promise<AccessChoice> {
  const meta = PHONE_CAPABILITY_META[capability]
  return new Promise((resolve) => {
    showAlert(`Give Pulpo access to ${meta.label}?`, `${meta.description} Android asks you to confirm next.`, [
      { text: 'Not now', style: 'cancel', onPress: () => resolve('skip') },
      { text: 'Continue', onPress: () => resolve('allow') },
    ], { cancelable: true, onDismiss: () => resolve('stop') })
  })
}

/**
 * Settings → Assistant & Phone: the Android system assistant and the phone tools Pulpo can use.
 * Disabled on iOS for now pending App Store review work.
 */
export function AssistantSettings(props: { onOpenDataControls: () => void; onEditShortcut: (shortcutId?: string) => void; onConfigureSmartHome?: () => void }) {
  if (Platform.OS === 'ios') return null
  return <AssistantSettingsContent {...props} />
}

function AssistantSettingsContent({ onOpenDataControls, onEditShortcut, onConfigureSmartHome }: { onOpenDataControls: () => void; onEditShortcut: (shortcutId?: string) => void; onConfigureSmartHome?: () => void }) {
  const theme = useAppTheme()
  const platform = phonePlatform()
  const assistantAvailable = platform === 'android' && isPulpoAssistantAvailable()
  const { defaultAssistant, statuses, refresh } = usePhoneStatus(assistantAvailable)
  const settings = usePhoneToolsStore((state) => state.settings)
  const store = usePhoneToolsStore.getState
  const models = usePrototypeStore((state) => state.models)
  const automaticChatExpiration = usePrototypeStore((state) => state.preferences.automaticChatExpiration)
  const newChatAutoExpire = usePrototypeStore((state) => state.preferences.newChatAutoExpire)
  const phoneToolsAccess = usePrototypeStore((state) => state.phoneToolsAccess)

  const bridgeAvailable = getPulpoDeviceToolsBridge().isAvailable()
  // Only packs this platform runs, and that this build's native module supports.
  const available = phoneCapabilitiesFor(platform).filter((capability) => capability !== 'custom_shortcuts'
    && (!bridgeAvailable || statuses[capability]?.supported !== false))
  const capabilities = available.filter((capability) => !OPT_IN_CAPABILITIES.includes(capability))
  const personalCapabilities = available.filter((capability) => OPT_IN_CAPABILITIES.includes(capability))
  const modelOptions = [{ id: CHAT_DEFAULT_MODEL, label: 'Chat default' }, ...models.filter((model) => model.enabled && model.agentEnabled).map((model) => ({ id: model.id, label: model.name }))]
  const chatMode = CHAT_MODES.find((mode) => mode.value === settings.assistantChatMode) ?? CHAT_MODES[0]
  const expirationMissing = resolveAssistantChatOptions({ mode: settings.assistantChatMode, automaticChatExpiration, defaultNewChatAutoExpire: newChatAutoExpire }).missingExpirationPeriod
  const chatModeFooter = expirationMissing ? `${chatMode.footer} Automatic expiration is off, so they won’t expire.` : chatMode.footer
  const linksDataControls = settings.assistantChatMode === 'normal_follow_default' || settings.assistantChatMode === 'normal_expiring'
  const expirationValue = EXPIRATION_LABELS[automaticChatExpiration]

  const changePolicy = async (capability: PhoneCapability, policy: PhoneCapabilityPolicy) => {
    const wasOff = store().settings.capabilities[capability] === 'off'
    await store().setCapabilityPolicy(capability, policy)
    if (policy === 'off') return
    const permission = statuses[capability]?.permission
    // Access granted on a system screen is never "undetermined", so turning the pack on opens that screen.
    const opensSettings = wasOff && permission === 'denied' && SETTINGS_SCREEN_PERMISSIONS.has(capability)
    if (permission !== 'undetermined' && !opensSettings) return
    if (!await confirmRestrictedSetting(capability)) return
    await getPulpoDeviceToolsBridge().requestCapabilityPermission(capability).catch(() => undefined)
    await refresh()
  }
  const applyRecommended = async () => {
    await store().enableCoreAssistant(platform)
    const pending = capabilitiesNeedingAccess(capabilities, store().settings.capabilities, statuses)
    if (pending.length === 0) {
      showSnackbar({ message: 'Recommended settings are on' })
      return
    }
    await requestAccessInTurn(pending, explainAccess, async (capability) => {
      if (!await confirmRestrictedSetting(capability)) return
      await getPulpoDeviceToolsBridge().requestCapabilityPermission(capability).catch(() => undefined)
      await refresh()
    })
  }
  const defaultAssistantTitle = defaultAssistant ? 'Pulpo is your default assistant' : 'Set Pulpo as your default assistant'
  const defaultAssistantDetail = defaultAssistant
    ? 'Hold the power button or swipe up from a bottom corner to talk to Pulpo.'
    : 'Choose Pulpo as the digital assistant app in Android settings.'
  const shortcutsPolicy = settings.capabilities.custom_shortcuts
  const canAddShortcut = settings.customShortcuts.length < MAX_SHORTCUTS

  if (Platform.OS === 'ios') {
    const capabilityRows = (list: PhoneCapability[]) => list.flatMap((capability) => {
      const policy = settings.capabilities[capability]
      const action = permissionAction(capability, policy, statuses[capability], refresh)
      const smartHomeLink = capability === 'smart_home' && onConfigureSmartHome
        ? [<NativeSettingsLink key="smart_home_config" icon="link" title="Home Assistant" detail={settings.smartHomeUrl ?? 'Add your Home Assistant URL and access token.'} value={settings.smartHomeUrl ? 'Connected' : 'Set up'} onPress={onConfigureSmartHome} />]
        : []
      return [
        <NativeChoiceRow key={capability} icon={PHONE_CAPABILITY_SYMBOLS[capability]} title={PHONE_CAPABILITY_META[capability].label} detail={capabilityDetail(capability, policy, statuses[capability])} value={policy} options={POLICY_OPTIONS} onChange={(next) => void changePolicy(capability, next)}>
          {action ? <Button label={action.label} systemImage="gearshape" onPress={action.onPress} /> : null}
        </NativeChoiceRow>,
        ...smartHomeLink,
        ...extraPermissionsFor(capability, policy, statuses).map((permission) => <NativeSettingsLink key={permission} icon={PHONE_EXTRA_PERMISSION_SYMBOLS[permission]} title={PHONE_EXTRA_PERMISSION_META[permission].label} detail={PHONE_EXTRA_PERMISSION_META[permission].description} value={extraPermissionValue(statuses[permission])} onPress={() => extraPermissionPress(permission, statuses[permission], refresh)} />),
      ]
    })
    return <>
      <Section title="Phone tools" footer={<NativeText modifiers={[foregroundStyle('secondary')]}>{phoneToolsAccess ? PHONE_TOOLS_FOOTER : PHONE_TOOLS_OFF}</NativeText>}>
        <NativeToggleRow icon="bubble.left.and.bubble.right" title="Use in chats" detail={IN_CHATS_DETAIL} value={settings.enabledInChats} onChange={(value) => void store().setEnabledInChats(value)} />
        {capabilityRows(capabilities)}
      </Section>
      <Section footer={<NativeText modifiers={[foregroundStyle('secondary')]}>{RECOMMENDED_FOOTER}</NativeText>}>
        <Button label="Use Recommended Settings" systemImage="checkmark.shield" onPress={() => void applyRecommended()} />
      </Section>
      {personalCapabilities.length > 0 ? <Section title="Personal data" footer={<NativeText modifiers={[foregroundStyle('secondary')]}>{PERSONAL_DATA_FOOTER}</NativeText>}>
        {capabilityRows(personalCapabilities)}
      </Section> : null}
      <Section title="Custom shortcuts" footer={<NativeText modifiers={[foregroundStyle('secondary')]}>{SHORTCUTS_FOOTER}</NativeText>}>
        <NativeChoiceRow icon={PHONE_CAPABILITY_SYMBOLS.custom_shortcuts} title="Shortcuts" value={shortcutsPolicy} options={POLICY_OPTIONS} onChange={(next) => void changePolicy('custom_shortcuts', next)} />
        {settings.customShortcuts.map((shortcut) => <NativeSettingsLink key={shortcut.id} icon="link" title={shortcut.name} detail={shortcut.description} onPress={() => onEditShortcut(shortcut.id)} />)}
        {canAddShortcut ? <Button label="Add Shortcut" systemImage="plus" onPress={() => onEditShortcut()} /> : null}
      </Section>
    </>
  }

  const footnote = (text: string) => <Text style={{ color: theme.secondary, paddingHorizontal: 16 }}>{text}</Text>
  const capabilityRows = (list: PhoneCapability[]) => list.flatMap((capability, index) => {
    const policy = settings.capabilities[capability]
    const meta = PHONE_CAPABILITY_META[capability]
    const action = permissionAction(capability, policy, statuses[capability], refresh)
    const extras = extraPermissionsFor(capability, policy, statuses)
    const smartHomeRow = capability === 'smart_home' && onConfigureSmartHome
      ? [<ListRow key="smart_home_config" icon="link" title="Home Assistant" detail={settings.smartHomeUrl ?? 'Add your Home Assistant URL and access token.'} value={settings.smartHomeUrl ? 'Connected' : 'Set up'} last={list === personalCapabilities && index === list.length - 1 && extras.length === 0} onPress={onConfigureSmartHome} />]
      : []
    return [
      <ListRow key={capability} icon={PHONE_CAPABILITY_SYMBOLS[capability]} title={meta.label} detail={capabilityDetail(capability, policy, statuses[capability])} value={POLICY_OPTIONS.find((option) => option.value === policy)?.label} last={list === personalCapabilities && index === list.length - 1 && extras.length === 0 && smartHomeRow.length === 0} onPress={() => showActions(meta.label, [
        ...POLICY_OPTIONS.map((option) => ({ label: option.label, detail: option.detail, selected: option.value === policy, onPress: () => void changePolicy(capability, option.value) })),
        ...(action ? [{ label: action.label, icon: 'gearshape', onPress: action.onPress }] : []),
      ])} />,
      ...smartHomeRow,
      ...extras.map((permission) => <ListRow key={permission} icon={PHONE_EXTRA_PERMISSION_SYMBOLS[permission]} title={PHONE_EXTRA_PERMISSION_META[permission].label} detail={PHONE_EXTRA_PERMISSION_META[permission].description} value={extraPermissionValue(statuses[permission])} onPress={() => extraPermissionPress(permission, statuses[permission], refresh)} />),
    ]
  })
  return <>
    {assistantAvailable ? <>
      <SectionTitle>Default assistant</SectionTitle>
      <Card><ListRow icon="mic" title={defaultAssistantTitle} detail={defaultAssistantDetail} last onPress={() => void openDefaultAssistantSettings()} /></Card>
      <SectionTitle>Assistant</SectionTitle>
      <Card>
        <MaterialToggleRow title="Listen when opened" detail="Start listening as soon as the assistant opens." value={settings.assistantAutoListen} onChange={(value) => void store().setAssistantAutoListen(value)} />
        <MaterialToggleRow title="Read replies aloud" detail="Speak answers to requests you made by voice." value={settings.assistantAutoSpeak} onChange={(value) => void store().setAssistantAutoSpeak(value)} />
        <MaterialToggleRow title="Allow basic actions while locked" detail={LOCKED_DETAIL} value={settings.allowWhileLocked} onChange={(value) => void store().setAllowWhileLocked(value)} />
        <ListRow title="Model">
          <ModelPicker label="Model" value={settings.assistantModelId ?? CHAT_DEFAULT_MODEL} placeholder="Selected model unavailable" options={modelOptions} onChange={(id) => void store().setAssistantModelId(id || null)} />
        </ListRow>
        <ListRow icon="hourglass" title="Assistant chats" detail={chatModeFooter} value={chatMode.label} last={!linksDataControls} onPress={() => showActions('Assistant chats', CHAT_MODES.map((mode) => ({ label: mode.label, detail: mode.footer, selected: mode.value === settings.assistantChatMode, onPress: () => void store().setAssistantChatMode(mode.value) })))} />
        {linksDataControls ? <ListRow icon="externaldrive" title="Data Controls" detail="Automatic expiration" value={expirationValue} last onPress={onOpenDataControls} /> : null}
      </Card>
    </> : null}
    <SectionTitle>Phone tools</SectionTitle>
    <Card>
      <MaterialToggleRow title="Use in chats" detail={IN_CHATS_DETAIL} value={settings.enabledInChats} onChange={(value) => void store().setEnabledInChats(value)} />
      {capabilityRows(capabilities)}
      <MaterialButton label="Use recommended settings" variant="secondary" onPress={() => void applyRecommended()} />
    </Card>
    {footnote(phoneToolsAccess ? `${PHONE_TOOLS_FOOTER} ${RECOMMENDED_FOOTER}` : PHONE_TOOLS_OFF)}
    {personalCapabilities.length > 0 ? <>
      <SectionTitle>Personal data</SectionTitle>
      <Card>{capabilityRows(personalCapabilities)}</Card>
      {footnote(PERSONAL_DATA_FOOTER)}
    </> : null}
    <SectionTitle>Custom shortcuts</SectionTitle>
    <Card>
      <ListRow icon={PHONE_CAPABILITY_SYMBOLS.custom_shortcuts} title="Shortcuts" value={POLICY_OPTIONS.find((option) => option.value === shortcutsPolicy)?.label} onPress={() => showActions('Shortcuts', POLICY_OPTIONS.map((option) => ({ label: option.label, detail: option.detail, selected: option.value === shortcutsPolicy, onPress: () => void changePolicy('custom_shortcuts', option.value) })))} />
      {settings.customShortcuts.map((shortcut) => <ListRow key={shortcut.id} icon="link" title={shortcut.name} detail={shortcut.description} onPress={() => onEditShortcut(shortcut.id)} />)}
      {canAddShortcut ? <ListRow icon="plus" title="Add shortcut" last onPress={() => onEditShortcut()} /> : null}
    </Card>
    {footnote(SHORTCUTS_FOOTER)}
  </>
}
