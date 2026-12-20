import { apiRequest } from '@/lib/api'
import { historyUrl } from '@/lib/chat-history'
import { hydrateCachedChat } from '@/lib/local-first/database'
import { queryClient } from '@/lib/query-client'
import { useAuth } from '@/stores/auth'
import { mergeServerChatDetails, type ServerChat } from '@/stores/chat'

const PREFETCH_STALE_TIME_MS = 60_000

/** Warms IndexedDB + React Query cache on hover/pointerdown so chat switches render on Frame 1. */
export function prefetchChat(chatId: string): void {
  const userId = useAuth.getState().user?.id
  if (!userId || !chatId) return
  void (async () => {
    await hydrateCachedChat(userId, chatId)
    const key = ['chat', userId, chatId] as const
    await queryClient.prefetchQuery({
      queryKey: key,
      queryFn: async ({ signal }) => {
        const incoming = await apiRequest<ServerChat>(historyUrl(chatId), { signal })
        return mergeServerChatDetails(queryClient.getQueryData<ServerChat>(key), incoming)
      },
      staleTime: PREFETCH_STALE_TIME_MS,
    })
  })()
}
