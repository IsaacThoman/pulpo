import { memo, useMemo } from 'react'
import { FlatList, Image, Platform, StyleSheet, Text, View, type ListRenderItem, type StyleProp, type ViewStyle } from 'react-native'
import type { SharedChat } from '@pulpo/contracts'
import { SafeMarkdown } from '../../components/SafeMarkdown'
import { useAppTheme } from '../../theme'
import { AssistantMarkdown } from '../quiz/AssistantMarkdown'
import { projectSharedMessages, type SharedMessage } from './shared'

function SharedTranscriptIntro({ title, count }: { title: string; count: number }) {
  const theme = useAppTheme()
  return <View style={styles.intro}>
    <Image accessible={false} source={require('../../mockup5/assets/pulpo-smiley.png')} style={styles.logo} />
    <Text style={[styles.eyebrow, { color: theme.blue }]}>SHARED FROM PULPO</Text>
    <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{title}</Text>
    <Text style={[styles.meta, { color: theme.secondary }]}>{count} messages</Text>
  </View>
}

const SharedMessageView = memo(function SharedMessageView({ message }: { message: SharedMessage }) {
  const theme = useAppTheme()
  return <View style={[styles.message, message.role === 'user' && { backgroundColor: theme.elevated, alignSelf: 'flex-end' }]}>
    <Text accessibilityRole="header" style={[styles.role, { color: theme.secondary }]}>{message.role === 'user' ? 'You' : message.modelId}</Text>
    {/* Android draws replies as the chat does, with code cards and their Copy buttons. */}
    {message.role === 'assistant' && Platform.OS === 'android'
      ? <AssistantMarkdown>{message.text}</AssistantMarkdown>
      : <SafeMarkdown>{message.text}</SafeMarkdown>}
  </View>
})

function SharedTranscriptFooter() {
  const theme = useAppTheme()
  return <Text style={[styles.privacy, { color: theme.secondary }]}>Public, read-only chat shared from Pulpo. Reasoning is not included.</Text>
}

export function SharedTranscript({ data }: { data: SharedChat }) {
  const messages = projectSharedMessages(data.responses)
  return <>
    <SharedTranscriptIntro title={data.chat.title} count={messages.length} />
    {messages.map((message) => <SharedMessageView key={message.id} message={message} />)}
    <SharedTranscriptFooter />
  </>
}

const sharedMessageKey = (message: SharedMessage) => message.id
const renderSharedMessage: ListRenderItem<SharedMessage> = ({ item }) => <SharedMessageView message={item} />

/** A shared chat on its own screen: a list that only draws the messages near the screen. */
export function SharedTranscriptList({ data, contentContainerStyle }: { data: SharedChat; contentContainerStyle?: StyleProp<ViewStyle> }) {
  const messages = useMemo(() => projectSharedMessages(data.responses), [data.responses])
  return <FlatList
    contentContainerStyle={contentContainerStyle}
    data={messages}
    keyExtractor={sharedMessageKey}
    ListFooterComponent={SharedTranscriptFooter}
    ListHeaderComponent={<SharedTranscriptIntro title={data.chat.title} count={messages.length} />}
    renderItem={renderSharedMessage}
  />
}

const styles = StyleSheet.create({
  intro: { alignItems: 'center', paddingVertical: 30 },
  logo: { width: 50, height: 50, borderRadius: 16, marginBottom: 13 },
  eyebrow: { fontSize: 11, fontWeight: '800', letterSpacing: 0.8 },
  title: { fontSize: 24, fontWeight: '800', letterSpacing: -0.6, textAlign: 'center', marginTop: 11 },
  meta: { fontSize: 12, marginTop: 6 },
  message: { maxWidth: 720, borderRadius: 19, padding: 13, marginBottom: 16 },
  role: { fontSize: 11, fontWeight: '800', marginBottom: 6 },
  privacy: { fontSize: 11, lineHeight: 16, textAlign: 'center', marginVertical: 20 },
})
