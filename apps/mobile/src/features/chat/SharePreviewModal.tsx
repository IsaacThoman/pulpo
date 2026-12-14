import { useEffect, useState } from 'react'
import { ActivityIndicator, Button, Modal, Platform, ScrollView, Share, StyleSheet, Switch, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { closeSharePreview as close, useShareTarget as useTarget, type ShareTarget as Target } from './shareTarget'
import { activeShares, prepareShare, type SharePreview, type ShareRecord, type SharedChat } from '@pulpo/contracts'
import { apiRequest } from '../../api/client'
import { useAppTheme } from '../../theme'
import { CHAT_CONTENT_MAX } from '../../responsive'
import { useSessionStore } from '../../store/session'
import { shareChat } from './api'
import { SharedTranscript } from './SharedTranscript'

export function SharePreviewModal() {
  const target = useTarget((state) => state.target)
  const userId = useSessionStore((state) => state.user?.id)
  const token = useSessionStore((state) => state.token)
  const instance = useSessionStore((state) => state.instanceUrl)
  useEffect(() => close, [userId, instance, token])
  return target ? <Preview key={target.chatId} {...target} /> : null
}

function Preview({ chatId, responseId }: Target) {
  const theme = useAppTheme()
  const [through, setThrough] = useState(responseId)
  const [live, setLive] = useState(false)
  const [preview, setPreview] = useState<SharePreview>()
  const [links, setLinks] = useState<ShareRecord[]>([])
  const [review, setReview] = useState<SharedChat>()
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    setError('')
    setPreview(undefined)
    void Promise.all([
      apiRequest<SharePreview>(`/api/chats/${chatId}/share-preview`),
      apiRequest<{ data: { share: ShareRecord }[] }>(`/api/chat-shares?chatId=${chatId}`),
    ]).then(([data, existing]) => {
      if (cancelled) return
      setThrough((current) => current ?? data.preview.responses.at(-1)?.id)
      setPreview(data)
      setLinks(activeShares(existing))
    }).catch((cause: Error) => { if (!cancelled) setError(cause.message) })
    return () => { cancelled = true }
  }, [chatId, refresh])

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await action() } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not share this chat.')
    } finally { setBusy(false) }
  }

  const draft = preview && prepareShare(preview, live ? 'live' : 'snapshot', through)
  const transcript = review ?? draft?.transcript
  const replies = preview?.preview.responses ?? []
  const count = draft?.transcript.responses.length ?? 0

  async function publish() {
    if (!draft) return
    const target = useTarget.getState().target
    const session = useSessionStore.getState()
    const url = await shareChat(chatId, draft.selection)
    const current = useSessionStore.getState()
    if (useTarget.getState().target !== target || session.token !== current.token ||
      session.user?.id !== current.user?.id || session.instanceUrl !== current.instanceUrl) return
    await Share.share({ message: `${draft.transcript.chat.title}\n\n${url}`, url })
    if (useTarget.getState().target === target) close()
  }

  // Android Back leaves a link's review before it closes the sheet; iOS swipes the sheet away.
  return <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={Platform.OS === 'android' && review ? () => setReview(undefined) : close}>
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <View style={styles.container}>
        <View style={styles.row}>
          <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>Share chat</Text>
          <Button title="Close" onPress={close} disabled={busy} />
        </View>
        {!review && <>
          <Text style={{ color: theme.secondary }}>Anyone with the link can read this text. Check for personal details before sharing. Files and tool activity stay private.</Text>
          <View style={styles.row}>
            <Text style={{ color: theme.text }}>Live link</Text>
            <Switch accessibilityLabel="Live link" value={live} onValueChange={setLive} disabled={busy} />
          </View>
          {live ? <Text style={{ color: theme.red }}>Live links also show future replies, edits and branch changes.</Text>
            : replies.length > 0 && <View style={styles.row}>
              <Button title="Earlier" disabled={busy || count <= 1} onPress={() => setThrough(replies[count - 2]?.id)} />
              <Text style={{ color: theme.text }}>Through reply {count} of {replies.length}</Text>
              <Button title={count ? 'Later' : 'Select first'} disabled={busy || count >= replies.length} onPress={() => setThrough(replies[count]?.id)} />
            </View>}
        </>}
        {error ? <Text accessibilityRole="alert" style={{ color: theme.red }}>{error}</Text> : null}
        <ScrollView style={[styles.transcript, { borderColor: theme.separator }]}>
          {transcript ? <SharedTranscript data={transcript} /> : preview ? <Text style={{ color: theme.secondary }}>Reply unavailable</Text> : !error && <ActivityIndicator />}
        </ScrollView>
        {review ? <Button title="Back" onPress={() => setReview(undefined)} /> : <>
          <View style={styles.row}>
            <Button title="Refresh" disabled={busy} onPress={() => setRefresh(refresh + 1)} />
            <Button title={live ? 'Create live link' : 'Create snapshot'} disabled={!draft || busy} onPress={() => void run(publish)} />
          </View>
          {links.length > 0 && <ScrollView style={styles.links}>
            <Text style={{ color: theme.secondary }}>Active links</Text>
            {links.map((link) => <View key={link.id} style={styles.row}>
              <Text style={{ flex: 1, color: theme.text }}>{link.mode === 'live' ? 'Live link' : 'Snapshot'} · {new Date(link.createdAt).toLocaleString()}</Text>
              <Button title="Review" disabled={busy} onPress={() => void run(async () => {
                setReview(await apiRequest<SharedChat>(`/api/chat-shares/${link.id}`))
              })} />
              <Button title="Revoke" color={theme.red} disabled={busy} onPress={() => void run(async () => {
                await apiRequest(`/api/chat-shares/${link.id}`, { method: 'DELETE' })
                setLinks(links.filter(({ id }) => id !== link.id))
              })} />
            </View>)}
          </ScrollView>}
        </>}
      </View>
    </SafeAreaView>
  </Modal>
}

const styles = StyleSheet.create({
  container: { flex: 1, width: '100%', maxWidth: CHAT_CONTENT_MAX, alignSelf: 'center', padding: 16, gap: 10 },
  title: { fontSize: 20, fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  transcript: { flex: 1, borderWidth: 1, borderRadius: 16, paddingHorizontal: 12 },
  links: { maxHeight: 140, flexGrow: 0 },
})
