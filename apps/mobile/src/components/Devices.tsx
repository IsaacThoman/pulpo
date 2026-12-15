import { useCallback, useEffect, useState } from 'react'
import { ActivityIndicator, AppState, Button, Platform, StyleSheet, Text, View } from 'react-native'
import { useFocusEffect } from '@react-navigation/native'
import type { DeviceSession, DeviceSessionList } from '@pulpo/contracts'
import { mobileApi } from '../api/client'
import { useSessionStore } from '../store/session'
import { unsyncedEditsNote } from '../features/files/doc/accountSessions'
import { Card, ListRow, LoadError, LoadingState, PageHeader, Screen } from '../mockup5/src/components/PrototypeUI'
import { useAppTheme } from '../mockup5/src/theme'
import { MaterialMenu } from '../platform/MaterialUI'
import { showAlert } from '../platform/materialActions'
import { sessionApps as apps, sessionDetails, sessionIcon, sessionPlatforms as platforms, sessionSummary } from './deviceSessions'

type DeviceButtonProps = { title: string; onPress: () => void; disabled?: boolean; accessibilityLabel?: string; variant?: 'primary' | 'secondary' | 'destructive' }

function DeviceButton({ title, onPress, disabled, accessibilityLabel, variant = 'primary' }: DeviceButtonProps) {
  const theme = useAppTheme()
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
    showAlert(
      session === 'others' ? 'Sign out all other devices?' : `Sign out ${session.deviceLabel}?`,
      current ? `This is your current device. You will return to sign-in.${note}` : 'These sessions will need to sign in again.',
      [{ text: 'Cancel', style: 'cancel' }, { text: 'Sign out', style: 'destructive', onPress: () => { void revoke(session) } }],
    )
  }
  // Refreshes on focus and resume keep the list in place; only the first load shows progress.
  if (Platform.OS === 'android') return <Screen onRefresh={refresh}>
    <PageHeader title="Devices" onBack={() => navigation.goBack()} />
    <Text style={[styles.intro, { color: theme.secondary }]}>Each entry is a signed-in session. Different browsers on one device can appear separately.</Text>
    {!data && loading ? <LoadingState label="Loading devices" /> : null}
    {!data && !loading && error ? <LoadError title="Devices couldn’t load" message={error} onRetry={() => void refresh()} /> : null}
    {data && error ? <Text accessibilityRole="alert" style={[styles.error, { color: theme.red }]}>{error}</Text> : null}
    {data?.sessions.length === 0 ? <Card><Text style={[styles.empty, { color: theme.secondary }]}>No signed-in devices.</Text></Card> : null}
    {data?.sessions.length ? <Card>{data.sessions.map((session) => <ListRow key={session.id} icon={sessionIcon(session)} title={session.deviceLabel} detail={sessionSummary(session)}>
      <MaterialMenu icon="ellipsis" label={`${session.deviceLabel} options`} disabled={busy} actions={[
        { label: 'Details', icon: 'info.circle', onPress: () => showAlert(session.deviceLabel, sessionDetails(session)) },
        { label: 'Sign out', icon: 'rectangle.portrait.and.arrow.right', destructive: true, onPress: () => { void confirm(session) } },
      ]} />
    </ListRow>)}</Card> : null}
    {data?.sessions.some((session) => !session.isCurrent) ? <Card style={styles.signOutOthers}>
      <ListRow icon="rectangle.portrait.and.arrow.right" iconColor={theme.red} title="Sign out all other devices" destructive disabled={busy} onPress={() => { void confirm('others') }} />
    </Card> : null}
  </Screen>
  return <Screen>
    <PageHeader title="Devices" onBack={() => navigation.goBack()} />
    <Text style={{ color: theme.secondary, marginBottom: 12 }}>Each entry is a signed-in session. Different browsers on one device can appear separately.</Text>
    <View>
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

const styles = StyleSheet.create({
  intro: { fontSize: 14, lineHeight: 20, marginBottom: 16, paddingHorizontal: 4 },
  error: { fontSize: 14, lineHeight: 20, marginBottom: 12, paddingHorizontal: 4 },
  empty: { fontSize: 14, lineHeight: 20, padding: 16 },
  signOutOthers: { marginTop: 16 },
})
