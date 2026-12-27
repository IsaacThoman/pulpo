import assert from 'node:assert/strict'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { toPublicChat } from '../../src/chats/public.js'

// Only run via run.sh, which creates and destroys its own Unix-socket-only cluster.
const socket = process.env.PULPO_CHAT_SEARCH_SOCKET
const mode = vi.hoisted(() => ({ baseline: false, fallback: false }))
vi.mock('../../src/jobs.js', () => ({}))
vi.mock('../../src/redis.js', () => ({}))
vi.mock('../../src/database/client.js', async () => {
  assert.match(socket!, /^\/tmp\/pulpo-chat-search\.[a-zA-Z0-9]+$/)
  const { default: postgres } = await import('postgres')
  const { drizzle } = await import('drizzle-orm/postgres-js')
  const queryClient = postgres({ host: socket, port: 55791, user: 'pulpo_bench', database: 'postgres', max: 1, prepare: false })
  return { db: drizzle(queryClient), queryClient }
})
vi.mock('../../src/chats/search.js', async (load) => {
  const real = await load<typeof import('../../src/chats/search.js')>()
  return {
    ...real,
    searchRecentChats: async (...args: Parameters<typeof real.searchRecentChats>) => {
      const result = mode.baseline ? null : await real.searchRecentChats(...args)
      mode.fallback = result === null
      return result
    },
  }
})

type Result = { data: ReturnType<typeof toPublicChat>[] }
type Handler = (request: FastifyRequest) => Promise<Result>
let handler: Handler
let client: typeof import('../../src/database/client.js').queryClient
const runs = Number(process.env.RUNS ?? 15)

async function compare(account: string, q: string) {
  const [user] = await client`select md5(${account})::uuid as id`
  const request = { user, query: { q } } as unknown as FastifyRequest
  mode.baseline = true
  const expected = await handler(request)
  mode.baseline = false
  assert.deepEqual(await handler(request), expected)
  const path = mode.fallback ? 'fallback' : 'recent'
  const before: number[] = []
  const after: number[] = []
  for (let i = 0; i < runs; i++) {
    for (const baseline of i % 2 ? [false, true] : [true, false]) {
      mode.baseline = baseline
      const start = performance.now()
      const result = await handler(request)
      const elapsed = performance.now() - start
      ;(baseline ? before : after).push(elapsed)
      assert.deepEqual(result, expected)
    }
  }
  const median = (times: number[]) => times.sort((a, b) => a - b)[Math.floor(times.length / 2)]!
  console.log(account, q, expected.data.length, path, median(before).toFixed(3), median(after).toFixed(3),
    (median(before) / median(after)).toFixed(2) + 'x')
  return { path, data: expected.data }
}

describe.skipIf(!socket)('GET /api/chats/search on disposable PostgreSQL', () => {
  beforeAll(async () => {
    const { registerChatRoutes } = await import('../../src/chats/routes.js')
    client = (await import('../../src/database/client.js')).queryClient
    await registerChatRoutes({
      get: (path: string, fn: Handler) => { if (path === '/api/chats/search') handler = fn },
      post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn(),
    } as unknown as FastifyInstance)
  }, 60_000)
  afterAll(async () => { await client?.end() })

  it('compares warm alternating handler calls against the full indexed query', async () => {
    console.log('account query hits path baseline_ms candidate_ms speedup')
    for (const q of ['deploy', 'project', 'review', 'code', 'neptune', 'absent', 'project review', 'project neptune']) {
      const { path } = await compare('u1', q)
      expect(path).toBe(['deploy', 'project', 'review', 'code'].includes(q) ? 'recent' : 'fallback')
    }
    for (const q of ['deploy', 'absent']) expect((await compare('small', q)).path).toBe('recent')
  }, 120_000)

  it('keeps the same top 50 with ties, mixed matches, and hidden chats and responses', async () => {
    await client`insert into users (id, email, name, username)
      values (md5('ties')::uuid, 'ties@example.invalid', 'Ties', 'ties')`
    await client`insert into chats (id, user_id, model_id, title, sort_order, updated_at, temporary, deleted_at, expires_at)
      select lpad(n::text, 32, '0')::uuid, md5(case when n=297 then 'u2' else 'ties' end)::uuid,
        'fixture', case when n=294 then 'Notes' when n=291 then 'Scarlet cobalt'
                        when n=1 then 'Ancient' else 'Scarlet' end, n, '2026-01-01',
        n=299, case when n=300 then now() end,
        case when n=298 then now()-interval '1 day' when n in (292,299) then now()+interval '1 day' end
      from generate_series(1,300) n`
    await client`insert into responses (id, chat_id, user_id, model_id, status, input, search_vector, deleted_at)
      select gen_random_uuid(), lpad(n::text, 32, '0')::uuid, md5(case when n=296 then 'u2' else 'ties' end)::uuid,
        'fixture', 'completed', '[]', case when n<>293 then to_tsvector('simple', 'cobalt') end,
        case when n=295 then now() end
      from generate_series(1,300) n where n<>291`
    // Two different responses must not combine to satisfy a multiword query.
    await client`insert into responses (id, chat_id, user_id, model_id, status, input, search_vector)
      values (gen_random_uuid(), lpad('294', 32, '0')::uuid, md5('ties')::uuid,
        'fixture', 'completed', '[]', to_tsvector('simple', 'scarlet'))`
    const mixed = await compare('ties', '  Scarlet COBALT  ')
    expect(mixed.path).toBe('recent')
    expect(mixed.data.map(row => row.sortOrder)).toEqual(Array.from({ length: 50 }, (_, i) => 292 - i))
    const old = await compare('ties', 'ancient')
    expect(old.path).toBe('fallback')
    expect(old.data.map(row => row.sortOrder)).toEqual([1])
    expect((await compare('ties', "cobalt' OR 1=1 --")).data).toEqual([])
  }, 60_000)

  it('falls back even with 50 newer-window hits when a very long chat could displace one', async () => {
    await client`insert into chats (id, user_id, model_id, title, updated_at)
      values (md5('long')::uuid, md5('u1')::uuid, 'fixture', 'Long chat', '2027-01-01')`
    await client`insert into responses (id, chat_id, user_id, model_id, status, input, search_vector)
      select gen_random_uuid(), md5('long')::uuid, md5('u1')::uuid, 'fixture', 'completed', '[]',
        to_tsvector('simple', case when n=100000 then 'deploy neptune' else 'unrelated' end)
      from generate_series(1,100000) n`
    await client`vacuum analyze responses`
    const deploy = await compare('u1', 'deploy')
    expect(deploy.path).toBe('fallback')
    expect(deploy.data[0]?.title).toBe('Long chat')
    expect((await compare('u1', 'neptune')).data[0]?.title).toBe('Long chat')
    expect((await compare('u1', 'absent')).data).toEqual([])
  }, 120_000)
})
