import { Image, StyleSheet, Text, View } from 'react-native'
import type { SharedChat } from '@pulpo/contracts'
import { SafeMarkdown } from '../../components/SafeMarkdown'
import { useAppTheme } from '../../theme'
import { projectSharedMessages } from './shared'

export function SharedTranscript({ data }: { data: SharedChat }) {
  const theme = useAppTheme()
  const messages = projectSharedMessages(data.responses)
  return <>
    <View style={styles.intro}>
      <Image accessible={false} source={require('../../mockup5/assets/pulpo-smiley.png')} style={styles.logo} />
      <Text style={[styles.eyebrow, { color: theme.blue }]}>SHARED FROM PULPO</Text>
      <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{data.chat.title}</Text>
      <Text style={[styles.meta, { color: theme.secondary }]}>{messages.length} messages</Text>
    </View>
    {messages.map((message) => <View key={message.id} style={[styles.message, message.role === 'user' && { backgroundColor: theme.elevated, alignSelf: 'flex-end' }]}>
      <Text accessibilityRole="header" style={[styles.role, { color: theme.secondary }]}>{message.role === 'user' ? 'You' : message.modelId}</Text>
      <SafeMarkdown>{message.text}</SafeMarkdown>
    </View>)}
    <Text style={[styles.privacy, { color: theme.secondary }]}>Public, read-only chat shared from Pulpo. Reasoning is not included.</Text>
  </>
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
