// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener: () => undefined }),
  })
})
const apiRequest = vi.hoisted(() => vi.fn(async () => ({ token: 'snapshot1_token' })))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), apiRequest }))
vi.mock('@/lib/runtime', async (original) => ({
  ...await original<typeof import('@/lib/runtime')>(), runtimeInstanceUrl: () => 'https://instance.example',
}))

const { useChat } = await import('./chat')

it('creates a reviewed share using the safe route and returns the public instance URL on desktop', async () => {
  const selection = { mode: 'snapshot' as const, throughResponseId: 'reply', revision: 'review' }
  const url = await useChat.getState().shareChat('chat', selection)
  expect(apiRequest).toHaveBeenCalledWith('/api/chat-shares/create', {
    method: 'POST', body: { chatId: 'chat', ...selection }, idempotencyKey: expect.any(String),
  })
  expect(url).toBe('https://instance.example/share/snapshot1_token')
})
