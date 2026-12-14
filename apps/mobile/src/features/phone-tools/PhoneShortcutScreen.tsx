import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Platform, Button as RNButton, StyleSheet, Text, View } from 'react-native'
import { usePreventRemove } from '@react-navigation/native'
import { showAlert } from '../../platform/materialActions'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import * as Crypto from 'expo-crypto'
import { Button, Form, Host, Section, Text as NativeText, TextField, Toggle, useNativeState } from '@expo/ui/swift-ui'
import { accessibilityLabel, autocorrectionDisabled, disabled, foregroundStyle, scrollDismissesKeyboard, textInputAutocapitalization, tint } from '@expo/ui/swift-ui/modifiers'
import { phoneCustomShortcutSchema, type PhoneCustomShortcut, type PhoneCustomShortcutParam } from '@pulpo/contracts'
import { Card, Field, ListRow, PageHeader, PrimaryButton, Screen, SectionTitle } from '../../mockup5/src/components/PrototypeUI'
import { NativeToggleRow } from '../../mockup5/src/components/NativeSettingsRows'
import { useAppTheme } from '../../mockup5/src/theme'
import type { RootStackParamList } from '../../mockup5/src/navigation'
import { MaterialButton, MaterialToggleRow } from '../../platform/MaterialUI'
import { usePhoneToolsStore } from './store'

const MAX_VALUES = 8
const NAME_HINT = 'Pulpo reads the description to decide when to run this shortcut.'
const LINK_HINT = 'A web address, app link, or intent. Put a value Pulpo fills in between double braces, like https://example.com/lights?room={{room}}.'
const VALUE_HINT = 'Name each value after its {{placeholder}} in the link, in lowercase letters, numbers, or underscores.'
const CONFIRM_DETAIL = 'Pulpo asks in the chat before opening this shortcut.'

type Draft = Omit<PhoneCustomShortcut, 'id'>

const emptyDraft = (): Draft => ({ name: '', description: '', urlTemplate: '', params: [], confirmBeforeRun: true })
const emptyValue = (): PhoneCustomShortcutParam => ({ name: '', description: '', required: false })

/** The first reason the shortcut can’t be saved, naming the value it is about. */
function draftError(id: string, draft: Draft): string | null {
  const parsed = phoneCustomShortcutSchema.safeParse({ id, ...draft })
  if (parsed.success) return null
  const issue = parsed.error.issues[0]
  if (issue?.path[0] === 'params' && typeof issue.path[1] === 'number') return `Value ${issue.path[1] + 1}: ${issue.message}`
  return issue?.message ?? 'Check the shortcut’s fields.'
}

function NativeTextRow({ label, value, onChange, placeholder, maxLength, plain = false, multiline = false }: { label: string; value: string; onChange: (value: string) => void; placeholder: string; maxLength: number; plain?: boolean; multiline?: boolean }) {
  const text = useNativeState(value)
  const [focused, setFocused] = useState(false)
  // Native text can advance ahead of React during typing; only apply external
  // values when editing ends so delayed renders cannot overwrite newer input.
  useEffect(() => { if (!focused && text.get() !== value) text.set(value) }, [focused, text, value])
  return <TextField text={text} onFocusChange={setFocused} onTextChange={onChange} placeholder={placeholder} maxLength={maxLength} axis={multiline ? 'vertical' : 'horizontal'}
    modifiers={[accessibilityLabel(label), ...(plain ? [textInputAutocapitalization('never'), autocorrectionDisabled()] : [])]} />
}

/** Adds or edits a custom shortcut for the phone tools, opened from Settings → Assistant & Phone. */
export function PhoneShortcutScreen({ navigation, route }: NativeStackScreenProps<RootStackParamList, 'PhoneShortcut'>) {
  const theme = useAppTheme()
  const shortcutId = route.params?.shortcutId
  const existing = usePhoneToolsStore((state) => state.settings.customShortcuts.find((shortcut) => shortcut.id === shortcutId))
  const [id] = useState(() => existing?.id ?? Crypto.randomUUID())
  const [initialDraft] = useState<Draft>(() => existing ? { ...existing, params: existing.params.map((param) => ({ ...param })) } : emptyDraft())
  const [draft, setDraft] = useState<Draft>(initialDraft)
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(initialDraft), [draft, initialDraft])
  // Set once the shortcut is saved or deleted, so leaving the screen then doesn't ask to discard.
  const leaving = useRef(false)
  const title = Platform.OS === 'ios' ? (existing ? 'Edit Shortcut' : 'New Shortcut') : (existing ? 'Edit shortcut' : 'New shortcut')
  const filled = Boolean(draft.name.trim() && draft.description.trim() && draft.urlTemplate.trim())
    && draft.params.every((param) => param.name.trim() && param.description.trim())

  const change = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }))
  const changeValue = (index: number, patch: Partial<PhoneCustomShortcutParam>) => setDraft((current) => ({ ...current, params: current.params.map((param, i) => i === index ? { ...param, ...patch } : param) }))
  const addValue = () => setDraft((current) => current.params.length < MAX_VALUES ? { ...current, params: [...current.params, emptyValue()] } : current)
  const removeValue = (index: number) => setDraft((current) => ({ ...current, params: current.params.filter((_, i) => i !== index) }))

  const save = useCallback(() => {
    if (!filled) return
    const error = draftError(id, draft)
    if (error) { showAlert('Couldn’t save shortcut', error); return }
    const store = usePhoneToolsStore.getState()
    void store.upsertCustomShortcut(phoneCustomShortcutSchema.parse({ id, ...draft })).then(async () => {
      // A new shortcut is no use while shortcuts are off, so it starts out asking first.
      if (store.settings.capabilities.custom_shortcuts === 'off') await store.setCapabilityPolicy('custom_shortcuts', 'ask')
      leaving.current = true
      navigation.goBack()
    })
  }, [draft, filled, id, navigation])
  const remove = () => showAlert(`Delete “${existing?.name}”?`, 'Pulpo won’t be able to run this shortcut anymore.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: () => { void usePhoneToolsStore.getState().removeCustomShortcut(id); leaving.current = true; navigation.goBack() } },
  ])

  // Android's back button and gesture, like the close icon, would otherwise drop a long draft without a word.
  usePreventRemove(Platform.OS === 'android' && dirty, ({ data }) => {
    if (leaving.current) { navigation.dispatch(data.action); return }
    showAlert('Discard changes?', 'This shortcut hasn’t been saved.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(data.action) },
    ])
  })

  useLayoutEffect(() => {
    if (Platform.OS !== 'ios') return
    navigation.setOptions({
      title,
      headerLeft: () => <RNButton title="Cancel" onPress={() => navigation.goBack()} />,
      headerRight: () => <RNButton title="Save" disabled={!filled} onPress={save} />,
    })
  }, [filled, navigation, save, title])

  if (Platform.OS === 'ios') return <Host modifiers={[tint(theme.blue)]} style={styles.flex}><Form modifiers={[scrollDismissesKeyboard('interactively')]}>
    <Section title="Shortcut" footer={<NativeText modifiers={[foregroundStyle('secondary')]}>{NAME_HINT}</NativeText>}>
      <NativeTextRow label="Name" placeholder="Name" maxLength={80} value={draft.name} onChange={(name) => change({ name })} />
      <NativeTextRow label="Description" placeholder="What it does" maxLength={300} multiline value={draft.description} onChange={(description) => change({ description })} />
    </Section>
    <Section title="Link" footer={<NativeText modifiers={[foregroundStyle('secondary')]}>{LINK_HINT}</NativeText>}>
      <NativeTextRow label="Link" placeholder="https://" maxLength={1000} plain value={draft.urlTemplate} onChange={(urlTemplate) => change({ urlTemplate })} />
    </Section>
    {draft.params.map((param, index) => <Section key={index} title={`Value ${index + 1}`}>
      <NativeTextRow label={`Value ${index + 1} name`} placeholder="Name, like room" maxLength={32} plain value={param.name} onChange={(name) => changeValue(index, { name })} />
      <NativeTextRow label={`Value ${index + 1} description`} placeholder="What Pulpo should fill in" maxLength={200} value={param.description} onChange={(description) => changeValue(index, { description })} />
      <Toggle label="Required" isOn={param.required} onIsOnChange={(required) => changeValue(index, { required })} modifiers={[tint(theme.green)]} />
      <Button label="Remove Value" role="destructive" onPress={() => removeValue(index)} />
    </Section>)}
    <Section footer={<NativeText modifiers={[foregroundStyle('secondary')]}>{VALUE_HINT}</NativeText>}>
      <Button label="Add Value" systemImage="plus" onPress={addValue} modifiers={[disabled(draft.params.length >= MAX_VALUES)]} />
    </Section>
    <Section>
      <NativeToggleRow title="Ask before running" detail={CONFIRM_DETAIL} value={draft.confirmBeforeRun} onChange={(confirmBeforeRun) => change({ confirmBeforeRun })} />
    </Section>
    {existing ? <Section><Button label="Delete Shortcut" role="destructive" systemImage="trash" onPress={remove} /></Section> : null}
  </Form></Host>

  // Material's full-screen edit: close on the left, Save in the top app bar.
  return <Screen><PageHeader title={title} backIcon="xmark" backLabel="Close" onBack={() => navigation.goBack()}
    right={<MaterialButton label="Save" variant="plain" dense disabled={!filled} onPress={save} />} />
    <Field label="Name" maxLength={80} value={draft.name} onChangeText={(name) => change({ name })} />
    <Field label="Description" multiline maxLength={300} value={draft.description} onChangeText={(description) => change({ description })} />
    <Text style={[styles.helper, { color: theme.secondary }]}>{NAME_HINT}</Text>
    <Field label="Link" autoCapitalize="none" autoCorrect={false} keyboardType="url" maxLength={1000} value={draft.urlTemplate} onChangeText={(urlTemplate) => change({ urlTemplate })} />
    <Text style={[styles.helper, { color: theme.secondary }]}>{LINK_HINT}</Text>
    {draft.params.map((param, index) => <View key={index}>
      <SectionTitle>{`Value ${index + 1}`}</SectionTitle>
      <Field label="Name" autoCapitalize="none" autoCorrect={false} maxLength={32} value={param.name} onChangeText={(name) => changeValue(index, { name })} />
      <Field label="Description" maxLength={200} value={param.description} onChangeText={(description) => changeValue(index, { description })} />
      <Card>
        <MaterialToggleRow title="Required" value={param.required} onChange={(required) => changeValue(index, { required })} />
        <ListRow icon="trash" title="Remove value" destructive last onPress={() => removeValue(index)} />
      </Card>
    </View>)}
    <PrimaryButton label="Add value" icon="plus" variant="secondary" disabled={draft.params.length >= MAX_VALUES} onPress={addValue} />
    <Text style={[styles.helper, { color: theme.secondary }]}>{VALUE_HINT}</Text>
    <Card style={styles.confirm}><MaterialToggleRow title="Ask before running" detail={CONFIRM_DETAIL} value={draft.confirmBeforeRun} onChange={(confirmBeforeRun) => change({ confirmBeforeRun })} /></Card>
    {existing ? <PrimaryButton label="Delete shortcut" variant="destructive" onPress={remove} /> : null}
  </Screen>
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  helper: { fontSize: 12, lineHeight: 18, marginBottom: 16 },
  confirm: { marginVertical: 16 },
})
