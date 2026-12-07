import { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, Alert, AppState, Button, Platform, Text, View } from 'react-native'
import { useFocusEffect } from '@react-navigation/native'
import type { DeviceSession, DeviceSessionList } from '@pulpo/contracts'
import { mobileApi } from '../api/client'
import { useSessionStore } from '../store/session'
import { unsyncedEditsNote } from '../features/files/doc/accountSessions'
import { Card, PageHeader, Screen } from '../mockup5/src/components/PrototypeUI'
import { useAppTheme } from '../mockup5/src/theme'
import { MaterialButton } from '../platform/MaterialUI'

const platforms = { ios: 'iOS', android: 'Android', windows: 'Windows', macos: 'macOS', linux: 'Linux', unknown: 'Unknown platform' }
const apps = { web: 'Web', mobile: 'Mobile app', desktop: 'Desktop app', cli: 'CLI', search: 'Search', unknown: 'Unknown app' }

type DeviceButtonProps = { title: string; onPress: () => void; disabled?: boolean; accessibilityLabel?: string; variant?: 'primary' | 'secondary' | 'destructive' }

// Android's legacy Button is a full-width, all-caps slab in fixed colors; use the
// Material button the rest of the Android app uses. iOS keeps its native text button.
function DeviceButton({ title, onPress, disabled, accessibilityLabel, variant = 'primary' }: DeviceButtonProps) {
  const theme = useAppTheme()
  if (Platform.OS === 'android') return <MaterialButton label={title} accessibilityLabel={accessibilityLabel} onPress={onPress} disabled={disabled} variant={variant} />
  return <Button title={title} accessibilityLabel={accessibilityLabel} color={variant === 'destructive' ? theme.red : undefined} disabled={disabled} onPress={onPress} />
}

export function DevicesScreen({ navigation }: { navigation: { goBack(): void } }) {
  const theme = useAppTheme()
  const [data, setData] = useState<DeviceSessionList | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try { setData(await mobileApi.sessions()) }
    catch (next) { setError(next instanceof Error ? next.message : 'Could not load devices.') }
    finally { setLoading(false) }
  }, [])
  useFocusEffect(useCallback(() => { void refresh() }, [refresh]))
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') void refresh() })
    return () => subscription.remove()
  }, [refresh])
  const revoke = async (session: DeviceSession | 'others') => {
    setBusy(true)
    setError('')
    try {
      if (session === 'others') await mobileApi.revokeOtherSessions()
      else await mobileApi.revokeSession(session.id)
      if (session !== 'others' && session.isCurrent) await useSessionStore.getState().logout(true)
      else await refresh()
    } catch (next) { setError(next instanceof Error ? next.message : 'Could not sign out device.') }
    finally { setBusy(false) }
  }
  const confirm = async (session: DeviceSession | 'others') => {
    const current = session !== 'others' && session.isCurrent
    // Signing this device out deletes what it has not uploaded yet.
    const { instanceUrl, user } = useSessionStore.getState()
    const note = current && user ? await unsyncedEditsNote(instanceUrl, [user.id]).catch(() => '') : ''
    Alert.alert(
      session === 'others' ? 'Sign out all other devices?' : `Sign out ${session.deviceLabel}?`,
      current ? `This is your current device. You will return to sign-in.${note}` : 'These sessions will need to sign in again.',
      [{ text: 'Cancel', style: 'cancel' }, { text: 'Sign out', style: 'destructive', onPress: () => { void revoke(session) } }],
    )
  }
  return <Screen>
    <PageHeader title="Devices" onBack={() => navigation.goBack()} />
    <Text style={{ color: theme.secondary, marginBottom: 12 }}>Each entry is a signed-in session. Different browsers on one device can appear separately.</Text>
    <View style={Platform.OS === 'android' ? { gap: 8 } : undefined}>
      <DeviceButton title="Refresh" variant="secondary" disabled={loading || busy} onPress={() => void refresh()} />
      <DeviceButton title="Sign out all other devices" variant="destructive" disabled={busy || !data?.sessions.some((session) => !session.isCurrent)} onPress={() => { void confirm('others') }} />
    </View>
    {loading && <ActivityIndicator accessibilityLabel="Loading devices" />}
    {error ? <View accessibilityRole="alert"><Text style={{ color: theme.red }}>{error}</Text><DeviceButton title="Retry" disabled={busy} onPress={() => void refresh()} /></View> : null}
    {data?.sessions.length === 0 && <Text style={{ color: theme.secondary }}>No signed-in devices.</Text>}
    {data?.sessions.map((session) => <Card key={session.id} style={{ marginTop: 12 }}>
      <View style={{ padding: 16, gap: 6 }}>
        <Text style={{ color: theme.text, fontWeight: '600' }}>{session.deviceLabel}</Text>
        {session.isCurrent && <Text style={{ color: theme.blue }}>This device</Text>}
        <Text style={{ color: theme.secondary }}>{[apps[session.appType], platforms[session.platform], session.browser].filter(Boolean).join(' · ')}</Text>
        <Text selectable style={{ color: theme.secondary }}>Latest IP: {session.latestIp ?? 'Not yet observed'}</Text>
        <Text style={{ color: theme.secondary }}>Last active: {new Date(session.lastSeenAt).toLocaleString()}</Text>
        <DeviceButton title={expanded === session.id ? 'Hide details' : 'Details'} variant="secondary" onPress={() => setExpanded(expanded === session.id ? null : session.id)} />
        {expanded === session.id && <View><Text selectable style={{ color: theme.secondary }}>Sign-in IP: {session.signInIp ?? 'Unknown'}</Text><Text style={{ color: theme.secondary }}>Signed in: {new Date(session.createdAt).toLocaleString()}</Text></View>}
        <DeviceButton title="Sign out" accessibilityLabel={`Sign out ${session.deviceLabel}`} variant="destructive" disabled={busy} onPress={() => { void confirm(session) }} />
      </View>
    </Card>)}
  </Screen>
}
