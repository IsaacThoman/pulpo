import { clearAttachmentThumbnailCache } from '@/lib/attachment-thumbnails'
import { clearAttachmentImageDimensions } from '@/components/chat/use-attachment-image-dimensions'
import { resetQuizStore } from '@/stores/quiz'

/**
 * Releases all in-memory session caches, pending timers, and object URLs on logout or
 * unauthorized reset so previous-account data cannot leak or accumulate across sessions.
 */
export async function resetSessionMemory(): Promise<void> {
  clearAttachmentThumbnailCache()
  clearAttachmentImageDimensions()
  resetQuizStore()
  const [chatModule, uploadOutboxModule] = await Promise.all([
    import('@/stores/chat'),
    import('@/stores/upload-outbox').catch(() => null),
  ])
  if (Object.prototype.hasOwnProperty.call(chatModule, 'resetChatMemory') && typeof chatModule.resetChatMemory === 'function') {
    chatModule.resetChatMemory()
  } else {
    chatModule.useChat.setState({
      chats: [],
      activeChatId: null,
      activeTemporaryChatId: null,
      streamingIds: [],
      responseSequences: {},
      responseChatIds: {},
    })
  }
  if (uploadOutboxModule
    && Object.prototype.hasOwnProperty.call(uploadOutboxModule, 'resetUploadOutbox')
    && typeof uploadOutboxModule.resetUploadOutbox === 'function') {
    uploadOutboxModule.resetUploadOutbox()
  }
}
