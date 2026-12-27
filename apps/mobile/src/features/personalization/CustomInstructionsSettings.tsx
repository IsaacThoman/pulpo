import { useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { Button, Section, Text as NativeText, TextField, Toggle, useNativeState } from '@expo/ui/swift-ui'
import { accessibilityLabel, foregroundStyle, lineLimit, textFieldStyle, tint } from '@expo/ui/swift-ui/modifiers'
import { useQuery } from '@tanstack/react-query'
import { CUSTOM_INSTRUCTIONS_MAX_LENGTH, type InstructionPreset } from '@pulpo/contracts'
import { instructionPresetEnabled } from '@pulpo/client-core'
import { apiRequest } from '../../api/client'
import { usePreferencesStore } from '../../store/preferences'
import { useSessionStore } from '../../store/session'
import { usePrototypeStore } from '../../mockup5/src/store/prototypeStore'
import { flushPendingSettingMutations } from '../../mockup5/src/production/settingMutations'
import { Card, Field, LoadError, SectionFooter, SectionTitle } from '../../mockup5/src/components/PrototypeUI'
import { MaterialToggleRow } from '../../platform/MaterialUI'

const placeholder = 'e.g. Be terse. Prefer code over prose. Never apologize.'
const instructionsHelp = 'Appended to every conversation as a system prompt.'
const presetsHelp = 'Turn on preset behaviors your administrator has set up. They apply to every conversation.'
const presetsError = 'Instruction presets could not be loaded. Tap to retry.'

function NativeInstructionsField({ value, onChange, onBlur }: { value: string; onChange: (value: string) => void; onBlur: () => void }) {
  const text = useNativeState(value)
  const [focused, setFocused] = useState(false)
  // Native text can advance ahead of React during typing; only apply external
  // values when editing ends so delayed renders cannot overwrite newer input.
  useEffect(() => { if (!focused && text.get() !== value) text.set(value) }, [focused, text, value])
  const handleFocusChange = (nextFocused: boolean) => {
    setFocused(nextFocused)
    if (!nextFocused) onBlur()
  }
  return <TextField text={text} onFocusChange={handleFocusChange} onTextChange={onChange} axis="vertical" maxLength={CUSTOM_INSTRUCTIONS_MAX_LENGTH}
    placeholder={placeholder} modifiers={[textFieldStyle('plain'), lineLimit({ min: 4, max: 12 }), accessibilityLabel('Custom instructions')]} />
}

/** Custom instructions and admin instruction presets, synced with the account like the web. */
export function CustomInstructionsSettings() {
  const customInstructions = usePreferencesStore(s => s.customInstructions)
  const selections = usePreferencesStore(s => s.instructionPresetSelections)
  const setPreference = usePrototypeStore(s => s.setPreference)
  const instanceUrl = useSessionStore(s => s.instanceUrl)
  const userId = useSessionStore(s => s.user?.id)
  const presets = useQuery({
    queryKey: ['instruction-presets', instanceUrl, userId],
    queryFn: () => apiRequest<{ instructionPresets?: InstructionPreset[] }>('/api/settings'),
    select: (data) => data.instructionPresets ?? [],
  })
  const flushInstructions = () => flushPendingSettingMutations('customInstructions')
  useEffect(() => flushInstructions, [])
  const setInstructions = (value: string) => setPreference('customInstructions', value)
  const togglePreset = (presetId: string, enabled: boolean) => setPreference('instructionPresetSelections', { ...selections, [presetId]: enabled })
  const presetList = presets.data ?? []

  if (Platform.OS === 'ios') return <>
    <Section title="Custom instructions" footer={<NativeText modifiers={[foregroundStyle('secondary')]}>{instructionsHelp}</NativeText>}>
      <NativeInstructionsField value={customInstructions} onChange={setInstructions} onBlur={flushInstructions} />
    </Section>
    {presets.isError ? <Section title="Instruction presets"><Button label={presetsError} onPress={() => void presets.refetch()} /></Section>
      : presetList.length > 0 && <Section title="Instruction presets" footer={<NativeText modifiers={[foregroundStyle('secondary')]}>{presetsHelp}</NativeText>}>
        {presetList.map(preset => <Toggle key={preset.id} label={preset.title} isOn={instructionPresetEnabled(preset, selections)}
          onIsOnChange={enabled => togglePreset(preset.id, enabled)} modifiers={[tint(preset.color)]} />)}
      </Section>}
  </>

  return <>
    <SectionTitle>Custom instructions</SectionTitle>
    <Field accessibilityLabel="Custom instructions" multiline maxLength={CUSTOM_INSTRUCTIONS_MAX_LENGTH} value={customInstructions} onChangeText={setInstructions} onBlur={flushInstructions} placeholder={placeholder} supportingText={instructionsHelp} />
    {presets.isError ? <><SectionTitle>Instruction presets</SectionTitle><LoadError title="Instruction presets couldn’t load" message="Check your connection and try again." onRetry={() => void presets.refetch()} /></>
      : presetList.length > 0 && <>
        <SectionTitle>Instruction presets</SectionTitle>
        <Card>{presetList.map(preset => <MaterialToggleRow key={preset.id} title={preset.title} value={instructionPresetEnabled(preset, selections)} onChange={enabled => togglePreset(preset.id, enabled)} />)}</Card>
        <SectionFooter>{presetsHelp}</SectionFooter>
      </>}
  </>
}
