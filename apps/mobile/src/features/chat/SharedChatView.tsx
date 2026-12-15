import { useEffect, useState } from 'react'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { ActivityIndicator, Platform, ScrollView, Share, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { sharedChatSchema, type SharedChat } from '@pulpo/contracts'
import { GlassIconButton } from '../../components/GlassIconButton'
import { PageHeader } from '../../mockup5/src/components/PrototypeUI'
import { useAppTheme } from '../../theme'
import { CHAT_CONTENT_MAX } from '../../responsive'
import type { RootStackParamList } from '../../mockup5/src/navigation'
import { SharedTranscript, SharedTranscriptList } from './SharedTranscript'
import { SHARED_CHAT_INSTANCE } from './shareLinks'

/** A public shared chat, read from the default instance. `onClose` leaves it. */
export function SharedChatView({ token, onClose }: { token: string; onClose: () => void }) {
  const theme = useAppTheme()
  const [data, setData] = useState<SharedChat | null>(null)
  const [error, setError] = useState('')
  const instance = SHARED_CHAT_INSTANCE
  const url = `${instance.replace(/\/+$/, '')}/share/${token}`
  useEffect(() => {
    let cancelled = false
    setData(null)
    setError('')
    void fetch(`${instance.replace(/\/+$/, '')}/api/shares/${encodeURIComponent(token)}`)
      .then(async (response) => {
        if (!response.ok) throw new Error('This share does not exist or has expired.')
        const share = sharedChatSchema.parse(await response.json())
        if (!cancelled) setData(share)
      }).catch(() => { if (!cancelled) setError('This share does not exist or has expired.') })
    return () => { cancelled = true }
  }, [instance, token])
  const share = () => { void Share.share({ message: data ? `${data.chat.title}\n${url}` : url, url }) }
  return <SafeAreaView style={[styles.root, { backgroundColor: theme.background }]} edges={['top', 'bottom', 'left', 'right']}>
    {Platform.OS === 'android'
      ? <View style={styles.androidHeader}><PageHeader title="Shared chat" onBack={onClose} right={<GlassIconButton icon="square.and.arrow.up" label="Share link" onPress={share} />} /></View>
      : <View style={styles.header}><GlassIconButton icon="xmark" label="Close" onPress={onClose} /><Text accessibilityRole="header" style={[styles.headerTitle, { color: theme.text }]}>Shared Chat</Text><GlassIconButton icon="square.and.arrow.up" label="Share link" onPress={share} /></View>}
    {!data && !error ? <View style={styles.center}><ActivityIndicator /></View> : null}
    {error ? <View style={styles.center}><Text style={[styles.errorTitle, { color: theme.text }]}>Link unavailable</Text><Text style={[styles.error, { color: theme.secondary }]}>{error}</Text></View> : null}
    {data ? Platform.OS === 'android'
      ? <SharedTranscriptList data={data} contentContainerStyle={styles.content} />
      : <ScrollView contentContainerStyle={styles.content}>
        <SharedTranscript data={data} />
      </ScrollView> : null}
  </SafeAreaView>
}

/** A shared chat opened from a link over the signed-in app (Android); Back returns to where the user was. */
export function SharedChatScreen({ navigation, route }: NativeStackScreenProps<RootStackParamList, 'SharedChat'>) {
  return <SharedChatView token={route.params.token} onClose={() => navigation.goBack()} />
}

const styles = StyleSheet.create({
  root: { flex: 1 }, header: { width: '100%', maxWidth: CHAT_CONTENT_MAX, alignSelf: 'center', height: 62, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 8 }, androidHeader: { width: '100%', maxWidth: CHAT_CONTENT_MAX, alignSelf: 'center', paddingHorizontal: 18 }, headerTitle: { flex: 1, textAlign: 'center', fontSize: 17, fontWeight: '700' }, content: { width: '100%', maxWidth: CHAT_CONTENT_MAX, alignSelf: 'center', paddingHorizontal: 18, paddingBottom: 40 }, center: { flex: 1, maxWidth: CHAT_CONTENT_MAX, width: '100%', alignSelf: 'center', alignItems: 'center', justifyContent: 'center', padding: 30 }, errorTitle: { fontSize: 20, fontWeight: '700' }, error: { textAlign: 'center', marginTop: 8, lineHeight: 20 },
})
