import { router, useLocalSearchParams } from 'expo-router'
import { SharedChatView } from '@/features/chat/SharedChatView'

export default function SharedChatRoute() {
  const { token } = useLocalSearchParams<{ token: string }>()
  return <SharedChatView token={token} onClose={() => router.replace('/')} />
}
