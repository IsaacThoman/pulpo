const FAILURE_LIMIT = 3
const SKIP_MS = 60_000
const STORAGE_TTL_SECONDS = 120
const POLL_MS = 2_000

interface HealthRedis {
  readonly status: string
  get(key: string): Promise<string | null>
  del(key: string): Promise<unknown>
  eval(script: string, keys: number, key: string, ...args: number[]): Promise<unknown>
}

interface HealthState {
  failures: number
  skipUntil: number
}

interface Mirror {
  state?: HealthState
  pollAt: number
  revision: number
  writing: number
  dirtyUntil: number
}

const recordFailure = `
local raw = redis.call('GET', KEYS[1])
local state = raw and cjson.decode(raw) or {failures = 0, skipUntil = 0}
state.failures = state.failures + 1
if state.failures >= tonumber(ARGV[1]) then state.skipUntil = tonumber(ARGV[2]) end
local value = cjson.encode(state)
redis.call('SET', KEYS[1], value, 'EX', ARGV[3])
return value
`

function decode(value: unknown): HealthState | undefined {
  if (typeof value !== 'string') return
  const state = JSON.parse(value) as HealthState | null
  if (state && Number.isFinite(state.failures) && Number.isFinite(state.skipUntil)) return state
}

/** Reads the local circuit immediately and reconciles it with the shared state in the background. */
export function createProviderHealth(now = Date.now, redis?: HealthRedis) {
  const mirrors = new Map<string, Mirror>()
  function entry(provider: string, category = '') {
    const key = 'search:health:v1:' + JSON.stringify([provider, category])
    let mirror = mirrors.get(key)
    if (!mirror) {
      mirror = { pollAt: 0, revision: 0, writing: 0, dirtyUntil: 0 }
      mirrors.set(key, mirror)
    }
    return { key, mirror }
  }

  function write(mirror: Mirror, run: () => Promise<unknown>, update?: (value: unknown) => void) {
    const revision = ++mirror.revision
    mirror.pollAt = now() + POLL_MS
    mirror.dirtyUntil = now() + STORAGE_TTL_SECONDS * 1000
    if (redis?.status !== 'ready') return
    mirror.writing += 1
    void run().then(value => {
      if (mirror.revision === revision) {
        update?.(value)
        mirror.dirtyUntil = 0
      }
    }).catch(() => {}).finally(() => { mirror.writing -= 1 })
  }

  return {
    unhealthy(provider: string, category?: string): boolean {
      const { key, mirror } = entry(provider, category)
      if (redis?.status === 'ready' && !mirror.writing && mirror.pollAt <= now()) {
        mirror.pollAt = now() + POLL_MS
        const revision = mirror.revision
        void redis.get(key).then(value => {
          if (mirror.revision === revision && mirror.dirtyUntil <= now()) mirror.state = decode(value)
        }).catch(() => {})
      }
      return (mirror.state?.skipUntil ?? 0) > now()
    },
    succeeded(provider: string, category?: string): void {
      const { key, mirror } = entry(provider, category)
      mirror.state = undefined
      if (redis) write(mirror, () => redis.del(key))
    },
    failed(provider: string, category?: string): void {
      const { key, mirror } = entry(provider, category)
      const failures = (mirror.state?.failures ?? 0) + 1
      const skipUntil = now() + SKIP_MS
      mirror.state = { failures, skipUntil: failures >= FAILURE_LIMIT ? skipUntil : 0 }
      if (redis) write(mirror, () => redis.eval(recordFailure, 1, key, FAILURE_LIMIT, skipUntil, STORAGE_TTL_SECONDS),
        value => { mirror.state = decode(value) ?? mirror.state })
    },
  }
}

export type ProviderHealth = ReturnType<typeof createProviderHealth>
