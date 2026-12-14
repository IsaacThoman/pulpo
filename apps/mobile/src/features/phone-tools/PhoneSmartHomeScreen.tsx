import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform, Button as RNButton, StyleSheet, Text } from 'react-native'
import { usePreventRemove } from '@react-navigation/native'
import { showAlert } from '../../platform/materialActions'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { Button, Form, Host, Section, Text as NativeText, TextField, useNativeState } from '@expo/ui/swift-ui'
import { accessibilityLabel, autocorrectionDisabled, disabled, foregroundStyle, scrollDismissesKeyboard, textInputAutocapitalization, tint } from '@expo/ui/swift-ui/modifiers'
import { Card, Field, PageHeader, Screen } from '../../mockup5/src/components/PrototypeUI'
import { useAppTheme } from '../../mockup5/src/theme'
import type { RootStackParamList } from '../../mockup5/src/navigation'
import { MaterialButton } from '../../platform/MaterialUI'
import { getSmartHomeToken, normalizeSmartHomeUrl, setSmartHomeToken, testSmartHomeConnection } from './smartHome'
import { usePhoneToolsStore } from './store'

const URL_HINT = 'Your Home Assistant address, like http://homeassistant.local:8123 or https://home.example.com. Pulpo connects directly from this phone.'
const TOKEN_HINT = 'Create a Long-Lived Access Token at the bottom of your Home Assistant profile. It is stored securely on this phone and never sent to Pulpo.'

function NativeTextRow({ label, value, onChange, placeholder, maxLength }: { label: string; value: string; onChange: (value: string) => void; placeholder: string; maxLength: number }) {
  const text = useNativeState(value)
  const [focused, setFocused] = useState(false)
  useEffect(() => { if (!focused && text.get() !== value) text.set(value) }, [focused, text, value])
  return <TextField text={text} onFocusChange={setFocused} onTextChange={onChange} placeholder={placeholder} maxLength={maxLength}
    modifiers={[accessibilityLabel(label), textInputAutocapitalization('never'), autocorrectionDisabled()]} />
}

/** Configures the on-device Home Assistant connection for Smart Home tools. */
export function PhoneSmartHomeScreen({ navigation }: NativeStackScreenProps<RootStackParamList, 'PhoneSmartHome'>) {
  const theme = useAppTheme()
  const namespace = usePhoneToolsStore((state) => state.namespace)
  const storedUrl = usePhoneToolsStore((state) => state.settings.smartHomeUrl)
  const [url, setUrl] = useState(storedUrl ?? '')
  const [token, setToken] = useState('')
  const [savedToken, setSavedToken] = useState('')
  const [hasExistingToken, setHasExistingToken] = useState(false)
  const [testing, setTesting] = useState(false)
  // Set once the connection is saved or removed, so leaving the screen then doesn't ask to discard.
  const leaving = useRef(false)

  useEffect(() => {
    let active = true
    void getSmartHomeToken(namespace).then((existing) => {
      if (!active || !existing) return
      setToken(existing)
      setSavedToken(existing)
      setHasExistingToken(true)
    })
    return () => { active = false }
  }, [namespace])

  const canSave = Boolean(normalizeSmartHomeUrl(url) && token.trim())

  const save = useCallback(() => {
    const normalized = normalizeSmartHomeUrl(url)
    if (!normalized) {
      showAlert('Invalid URL', 'Enter an https:// URL, or an http:// local address like http://homeassistant.local:8123.')
      return
    }
    if (!token.trim()) {
      showAlert('Missing token', 'Enter a Home Assistant Long-Lived Access Token.')
      return
    }
    const store = usePhoneToolsStore.getState()
    void Promise.all([
      store.setSmartHomeUrl(normalized),
      setSmartHomeToken(store.namespace, token.trim()),
    ]).then(async () => {
      if (store.settings.capabilities.smart_home === 'off') {
        await store.setCapabilityPolicy('smart_home', 'ask')
      }
      leaving.current = true
      navigation.goBack()
    })
  }, [navigation, token, url])

  const test = useCallback(async () => {
    setTesting(true)
    try {
      const result = await testSmartHomeConnection(url, token)
      showAlert(result.ok ? 'Connected' : 'Connection failed', result.message)
    } finally {
      setTesting(false)
    }
  }, [token, url])

  const disconnect = useCallback(() => {
    showAlert('Disconnect Home Assistant?', 'Pulpo will remove the saved URL and token from this phone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Disconnect',
        style: 'destructive',
        onPress: () => {
          const store = usePhoneToolsStore.getState()
          void Promise.all([
            store.setSmartHomeUrl(null),
            setSmartHomeToken(store.namespace, null),
            store.setCapabilityPolicy('smart_home', 'off'),
          ]).then(() => { leaving.current = true; navigation.goBack() })
        },
      },
    ])
  }, [navigation])

  // Android's back button and gesture, like the close icon, would otherwise drop the edits without a word.
  usePreventRemove(Platform.OS === 'android' && (url !== (storedUrl ?? '') || token !== savedToken), ({ data }) => {
    if (leaving.current) { navigation.dispatch(data.action); return }
    showAlert('Discard changes?', 'The Home Assistant connection hasn’t been saved.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(data.action) },
    ])
  })

  useLayoutEffect(() => {
    if (Platform.OS !== 'ios') return
    navigation.setOptions({
      title: 'Home Assistant',
      headerLeft: () => <RNButton title="Cancel" onPress={() => navigation.goBack()} />,
      headerRight: () => <RNButton title="Save" disabled={!canSave} onPress={save} />,
    })
  }, [canSave, navigation, save])

  if (Platform.OS === 'ios') return <Host modifiers={[tint(theme.blue)]} style={styles.flex}><Form modifiers={[scrollDismissesKeyboard('interactively')]}>
    <Section title="Server" footer={<NativeText modifiers={[foregroundStyle('secondary')]}>{URL_HINT}</NativeText>}>
      <NativeTextRow label="Home Assistant URL" placeholder="http://homeassistant.local:8123" maxLength={300} value={url} onChange={setUrl} />
    </Section>
    <Section title="Access Token" footer={<NativeText modifiers={[foregroundStyle('secondary')]}>{TOKEN_HINT}</NativeText>}>
      <NativeTextRow label="Access Token" placeholder="Long-lived access token" maxLength={500} value={token} onChange={setToken} />
    </Section>
    <Section>
      <Button label={testing ? 'Testing…' : 'Test Connection'} systemImage="bolt.horizontal" onPress={() => void test()} modifiers={[disabled(!canSave || testing)]} />
    </Section>
    {storedUrl || hasExistingToken ? <Section><Button label="Disconnect Home Assistant" role="destructive" systemImage="trash" onPress={disconnect} /></Section> : null}
  </Form></Host>

  return <Screen>
    <PageHeader title="Home Assistant" backIcon="xmark" backLabel="Close" onBack={() => navigation.goBack()}
      right={<MaterialButton label="Save" variant="plain" dense disabled={!canSave} onPress={save} />} />
    <Field label="Home Assistant URL" autoCapitalize="none" autoCorrect={false} keyboardType="url" placeholder="http://homeassistant.local:8123" maxLength={300} value={url} onChangeText={setUrl} />
    <Text style={[styles.helper, { color: theme.secondary }]}>{URL_HINT}</Text>
    <Field label="Long-Lived Access Token" autoCapitalize="none" autoCorrect={false} secureTextEntry placeholder="Paste token" maxLength={500} value={token} onChangeText={setToken} />
    <Text style={[styles.helper, { color: theme.secondary }]}>{TOKEN_HINT}</Text>
    <Card>
      <MaterialButton label={testing ? 'Testing…' : 'Test connection'} variant="secondary" disabled={!canSave || testing} onPress={() => void test()} />
    </Card>
    {storedUrl || hasExistingToken ? <Card><MaterialButton label="Disconnect Home Assistant" variant="secondary" onPress={disconnect} /></Card> : null}
  </Screen>
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  helper: { fontSize: 13, lineHeight: 18, marginTop: -6, marginBottom: 14, paddingHorizontal: 4 },
})
