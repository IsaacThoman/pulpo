import { accountDeletionRequirementsSchema, type AccountDeletionRequirements } from '@pulpo/contracts'
import { useAppTheme } from '../mockup5/src/theme'
import { useEffect, useState } from 'react'
import { Button as RNButton, KeyboardAvoidingView, Linking, Modal, Platform, ScrollView, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { MaterialButton, MaterialField } from '../platform/MaterialUI'
import { showAlert } from '../platform/materialActions'
import { Card, ListRow, LoadError, LoadingState, PageHeader, Screen } from '../mockup5/src/components/PrototypeUI'
import { useQueryClient } from '@tanstack/react-query'
import { apiRequest, mobileApi } from '../api/client'
import { useSessionStore } from '../store/session'
import { cacheNamespace } from '../data/database'
import { APP_STORE_SUBSCRIPTIONS_URL } from '../features/app-store/availability'
import { storeKit } from '../features/app-store/storeKit'
import { useCreditsAvailable } from '../features/credits/useCredits'

function manageAppStoreSubscription() {
  const open = () => Linking.openURL(APP_STORE_SUBSCRIPTIONS_URL)
  void (storeKit ? storeKit.showManageSubscriptions().catch(open) : open())
}

function Button({ title, color, ...props }: { title: string; color?: string; disabled?: boolean; onPress: () => void }) {
  return Platform.OS === 'android' ? <MaterialButton label={title} variant={color ? 'destructive' : 'secondary'} {...props} /> : <RNButton title={title} color={color} {...props} />
}

export function DeleteAccountForm({ onClose }: { onClose: () => void }) {
  const theme = useAppTheme()
  const user = useSessionStore((state) => state.user)
  const instanceUrl = useSessionStore((state) => state.instanceUrl)
  const queryClient = useQueryClient()
  const credits = useCreditsAvailable()
  const [settings, setSettings] = useState<{ accountDeletionEnabled?: boolean; adminEmail?: string } | null>(null)
  const [requirements, setRequirements] = useState<AccountDeletionRequirements | null>(null)
  const [checking, setChecking] = useState(false)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    void apiRequest<{ accountDeletionEnabled?: boolean; adminEmail?: string }>('/api/auth/settings')
      .then(async (value) => {
        if (!active) return
        setSettings(value)
        if (value.accountDeletionEnabled) {
          const status = accountDeletionRequirementsSchema.parse(await apiRequest('/api/me/deletion'))
          if (active) setRequirements(status)
        }
      })
      .catch(() => { if (active) setError('Could not load account deletion settings.') })
    return () => { active = false }
  }, [])
  const loadRequirements = async () => {
    setChecking(true); setRequirements(null); setCode('')
    try {
      const availability = await apiRequest<{ accountDeletionEnabled?: boolean; adminEmail?: string }>('/api/auth/settings')
      setSettings(availability)
      if (availability.accountDeletionEnabled) setRequirements(accountDeletionRequirementsSchema.parse(await apiRequest('/api/me/deletion')))
    } catch { setError('Could not load account deletion settings.') }
    finally { setChecking(false) }
  }
  const submit = async () => {
    if (busy || checking || !requirements || !settings?.accountDeletionEnabled || !password || (requirements.twoFactorEnabled && !code.trim())) return
    setBusy(true); setError('')
    try {
      await mobileApi.deleteAccount(password, requirements.twoFactorEnabled ? code.trim() : undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete account.')
      await loadRequirements()
      setBusy(false)
      return
    }
    const namespace = user ? cacheNamespace(instanceUrl, user.id) : null
    let cleanupFailed = false
    try {
      if (namespace) {
        try { await queryClient.cancelQueries({ predicate: (query) => query.queryKey.includes(namespace) }) }
        finally { queryClient.removeQueries({ predicate: (query) => query.queryKey.includes(namespace) }) }
      }
    } catch { cleanupFailed = true }
    try { await useSessionStore.getState().logout(true) }
    catch { cleanupFailed = true }
    if (cleanupFailed) {
      showAlert('Account deletion started', 'Your access has ended and server cleanup will continue. Some data on this device could not be removed. Clear this app’s local storage to remove it.')
      return
    }
    showAlert('Account deletion started', 'Your access has ended. Permanent cleanup and subscription cancellation will continue automatically.')
  }
  const android = Platform.OS === 'android'
  const unavailable = settings && !settings.accountDeletionEnabled ? <View style={{ gap: 12 }}>
    <Text style={{ color: theme.secondary }}>{settings.accountDeletionEnabled === false ? 'Account deletion is disabled by the instance administrator.' : 'This server does not support account deletion.'}</Text>
    {settings.adminEmail ? <Button title={settings.adminEmail} onPress={() => { void Linking.openURL(`mailto:${settings.adminEmail}`) }} /> : null}
  </View> : null
  const retry = () => { setError(''); void loadRequirements() }
  const form = settings?.accountDeletionEnabled && requirements ? <>
    <Text style={{ color: theme.secondary }}>{`Deletion is permanent. Your chats, files, memories, and shared links will be removed. Subscriptions billed by Pulpo will be canceled${credits ? ' and unused credits forfeited' : ''}, with no automatic refunds. Access ends immediately; background cleanup may take time. Backups and payment records follow existing retention policies.`}</Text>
    {requirements.appStoreSubscriptionRenews ? <View accessibilityRole="alert" style={{ gap: 8, padding: 12, borderRadius: 8, borderWidth: 1, borderColor: theme.orange }}>
      <Text style={{ color: theme.text }}>Your App Store subscription keeps renewing after you delete your account. Cancel it in your Apple Account to stop being charged.</Text>
      {/* The App Store's subscription settings only open on Apple devices. */}
      {android ? <Text style={{ color: theme.secondary }}>Cancel it from Settings on an iPhone, iPad, or Mac signed in to that Apple Account, or contact Apple Support.</Text> : <Button title="Manage Subscription" onPress={manageAppStoreSubscription} />}
    </View> : null}
    {android ? <MaterialField label="Current password" secureTextEntry autoComplete="current-password" value={password} onChangeText={setPassword} editable={!busy} /> : <><Text style={{ color: theme.text }}>Current password</Text>
    <TextInput accessibilityLabel="Current password" secureTextEntry textContentType="password" autoCapitalize="none" value={password} onChangeText={setPassword} editable={!busy} style={{ borderWidth: 1, borderColor: theme.separator, padding: 12, borderRadius: 8, color: theme.text }} /></>}
    {requirements.twoFactorEnabled ? android ? <MaterialField label="Authenticator or recovery code" autoComplete="one-time-code" autoCapitalize="none" autoCorrect={false} value={code} onChangeText={setCode} editable={!busy} /> : <><Text style={{ color: theme.text }}>Authenticator or recovery code</Text>
    <TextInput accessibilityLabel="Authenticator or recovery code" textContentType="oneTimeCode" autoCapitalize="none" autoCorrect={false} value={code} onChangeText={setCode} editable={!busy} style={{ borderWidth: 1, borderColor: theme.separator, padding: 12, borderRadius: 8, color: theme.text }} />
    </> : null}
    <Button title={busy ? 'Deleting…' : 'Permanently delete account'} color="#b91c1c" disabled={busy || !password || (requirements.twoFactorEnabled && !code.trim())} onPress={() => showAlert('Permanently delete account?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Delete account', style: 'destructive', onPress: () => { void submit() } },
    ])} />
  </> : null
  if (android) return <Screen>
    <PageHeader title="Delete account" onBack={onClose} />
    <Card style={{ marginBottom: 16 }}><ListRow icon="person.crop.circle" title={user?.email ?? ''} detail={instanceUrl} /></Card>
    <View style={{ gap: 16 }}>
      {/* A rejected deletion keeps its error while the requirements are checked again. */}
      {(!settings || (settings.accountDeletionEnabled && !requirements)) && (!error || checking) ? <LoadingState label="Loading account deletion settings" /> : null}
      {unavailable}
      {!requirements && error && !checking ? <LoadError title="Couldn’t check account deletion" message={error} onRetry={retry} /> : null}
      {form}
      {requirements && error ? <Text accessibilityRole="alert" style={{ color: theme.red }}>{error}</Text> : null}
    </View>
  </Screen>
  return <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}><KeyboardAvoidingView style={{ flex: 1 }}><ScrollView contentContainerStyle={{ padding: 24, gap: 16 }} keyboardShouldPersistTaps="handled">
    <Text accessibilityRole="header" style={{ fontSize: 24, fontWeight: '600', color: theme.text }}>Delete account</Text>
    <Text style={{ color: theme.secondary }}>{user?.email}{'\n'}{instanceUrl}</Text>
    {!settings && !error ? <Text style={{ color: theme.secondary }}>Loading…</Text> : null}
    {unavailable}
    {settings?.accountDeletionEnabled && !requirements && !error ? <Text style={{ color: theme.secondary }}>Loading…</Text> : null}
    {!requirements && error ? <Button title="Retry" disabled={checking} onPress={retry} /> : null}
    {form}
    {error ? <Text accessibilityRole="alert" style={{ color: theme.red }}>{error}</Text> : null}
    <Button title="Cancel" disabled={busy} onPress={onClose} />
  </ScrollView></KeyboardAvoidingView></SafeAreaView>
}

export function DeleteAccountAction() {
  const [open, setOpen] = useState(false)
  return <>
    <Button title="Delete account" color="#b91c1c" onPress={() => setOpen(true)} />
    <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)} statusBarTranslucent navigationBarTranslucent>
      {open ? <DeleteAccountForm onClose={() => setOpen(false)} /> : null}
    </Modal>
  </>
}
