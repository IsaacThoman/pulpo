import { describe, expect, it, vi } from 'vitest'
import {
  ASSISTANT_SETTINGS_URL,
  assistantChatUrl,
  listenForAssistantLinks,
  parseAssistantLink,
  useAssistantLinkInbox,
} from './links'

const chatId = '0b7c6a1e-1f1d-4a53-9c3e-2f6f4f7d9a10'

describe('assistant links', () => {
  it('round-trips the links the assistant panel opens', () => {
    expect(parseAssistantLink(assistantChatUrl(chatId))).toEqual({ type: 'chat', chatId })
    expect(parseAssistantLink(assistantChatUrl(chatId.toUpperCase()))).toEqual({ type: 'chat', chatId })
    expect(parseAssistantLink(ASSISTANT_SETTINGS_URL)).toEqual({ type: 'settings' })
  })

  it('ignores anything else, which just opens the app', () => {
    for (const url of [
      'pulpo://assistant',
      'pulpo://assistant?source=tile',
      'pulpo://assistant?chatId=not-a-uuid',
      `pulpo://assistant/other?chatId=${chatId}`,
      `pulpo://shortcuts?chatId=${chatId}`,
      `https://pulpo.baby/assistant?chatId=${chatId}`,
      'not a url',
    ]) expect(parseAssistantLink(url)).toBeNull()
  })

  it('keeps the latest link from a cold start or a warm open until the app takes it', async () => {
    let onUrl!: (event: { url: string }) => void
    const remove = vi.fn()
    const stop = listenForAssistantLinks({
      addEventListener: (_type, callback) => { onUrl = callback; return { remove } },
      getInitialURL: async () => assistantChatUrl(chatId),
    })
    await vi.waitFor(() => expect(useAssistantLinkInbox.getState().pending).toEqual({ type: 'chat', chatId }))
    onUrl({ url: 'pulpo://files' })
    expect(useAssistantLinkInbox.getState().pending).toEqual({ type: 'chat', chatId })
    onUrl({ url: ASSISTANT_SETTINGS_URL })
    expect(useAssistantLinkInbox.getState().take()).toEqual({ type: 'settings' })
    expect(useAssistantLinkInbox.getState().pending).toBeNull()
    stop()
    expect(remove).toHaveBeenCalledOnce()
    onUrl({ url: ASSISTANT_SETTINGS_URL })
    expect(useAssistantLinkInbox.getState().pending).toBeNull()
  })
})
