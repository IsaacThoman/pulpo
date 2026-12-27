import { afterEach, expect, it, vi } from 'vitest'
import { ApiError, apiRequest } from '@/lib/api'
import { flushOutbox } from './outbox'

const queued = vi.hoisted(() => ({
  delete: vi.fn(), update: vi.fn(),
  where: () => ({ between: () => ({ sortBy: async () => [
    { id: 'one', path: '/api/settings', method: 'PATCH', attempts: 0 },
    { id: 'two', path: '/api/chats/start', method: 'POST', attempts: 0 },
  ] }) }),
}))
vi.mock('./database', () => ({ localDb: { outbox: queued }, localAccountKey: (id: string) => 'instance|' + id }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), apiRequest: vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('keeps the remaining writes queued when the account changes during a flush', async () => {
  vi.stubGlobal('navigator', { onLine: true })
  let active = true
  vi.mocked(apiRequest).mockImplementationOnce(async () => { active = false })
  expect(await flushOutbox('alice', () => active)).toEqual(['/api/settings'])
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith('/api/settings', expect.objectContaining({
    headers: { 'x-pulpo-outbox-user': 'alice' },
  }))
  expect(queued.delete).toHaveBeenCalledExactlyOnceWith('one')
})

it.each([[409, 'outbox_account_changed'], [401, 'unauthorized'], [429, 'rate_limit_exceeded']] as const)(
  'preserves pending writes on %s', async (status, code) => {
    vi.stubGlobal('navigator', { onLine: true })
    vi.mocked(apiRequest).mockRejectedValueOnce(new ApiError(status, code, code))
    expect(await flushOutbox('alice', () => true)).toEqual([])
    expect(apiRequest).toHaveBeenCalledOnce()
    expect(queued.delete).not.toHaveBeenCalled()
  },
)
