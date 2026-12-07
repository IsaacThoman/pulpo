import { useLocalSearchParams } from 'expo-router'
import { AssistantOverlayScreen } from '@/features/assistant/AssistantOverlayScreen'

export default function AssistantRoute() {
  const params = useLocalSearchParams<{ source?: string | string[] }>()
  const source = Array.isArray(params.source) ? params.source[0] : params.source
  return <AssistantOverlayScreen source={source} />
}
