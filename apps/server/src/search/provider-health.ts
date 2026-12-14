const FAILURE_LIMIT = 3
const SKIP_MS = 60_000
const STORAGE_TTL_SECONDS = 120
const POLL_MS = 2_000
const LATENCY_WINDOW = 24
const EMA_ALPHA = 0.25
const MIN_ESTIMATE_SAMPLES = 2
const MIN_HEDGE_SAMPLES = 3
const MIN_HEDGE_MS = 150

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

interface LatencyStats {
  samples: number[]
  index: number
  ema: number
}

interface Mirror {
  state?: HealthState
  latency?: LatencyStats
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

function keyFor(provider: string, category = '') {
  return 'search:health:v1:' + JSON.stringify([provider, category])
}

function recordLatency(mirror: Mirror, durationMs: number) {
  let stats = mirror.latency
  if (!stats) {
    stats = { samples: [durationMs], index: 1 % LATENCY_WINDOW, ema: durationMs }
    mirror.latency = stats
    return
  }
  stats.ema = stats.ema * (1 - EMA_ALPHA) + durationMs * EMA_ALPHA
  if (stats.samples.length < LATENCY_WINDOW) {
    stats.samples.push(durationMs)
  } else {
    stats.samples[stats.index] = durationMs
  }
  stats.index = (stats.index + 1) % LATENCY_WINDOW
}

function percentile(samples: readonly number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1))
  return sorted[idx]!
}

function median(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2
}

/** Reads the local circuit immediately and reconciles it with the shared state in the background. */
export function createProviderHealth(now = Date.now, redis?: HealthRedis) {
  const mirrors = new Map<string, Mirror>()
  function entry(provider: string, category = '') {
    const key = keyFor(provider, category)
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
    succeeded(provider: string, category?: string, durationMs?: number): void {
      const { key, mirror } = entry(provider, category)
      mirror.state = undefined
      if (durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0) {
        recordLatency(mirror, durationMs)
      }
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
    estimatedLatencyMs(provider: string, category?: string): number | undefined {
      const stats = mirrors.get(keyFor(provider, category))?.latency
      if (!stats || stats.samples.length < MIN_ESTIMATE_SAMPLES) return undefined
      return Math.round(median(stats.samples))
    },
    adaptiveHedgeMs(provider: string, category: string | undefined, defaultMs: number, secondary?: string): number {
      const stats = mirrors.get(keyFor(provider, category))?.latency
      if (!stats || stats.samples.length < MIN_HEDGE_SAMPLES) return defaultMs
      const primaryMedian = median(stats.samples)
      if (secondary && primaryMedian >= 2_000) {
        const peerStats = mirrors.get(keyFor(secondary, category))?.latency
        if (peerStats && peerStats.samples.length >= MIN_ESTIMATE_SAMPLES && median(peerStats.samples) * 2 <= primaryMedian) {
          return MIN_HEDGE_MS
        }
      }
      const target = Math.round(percentile(stats.samples, 0.75) * 1.1)
      return Math.min(defaultMs, Math.max(MIN_HEDGE_MS, target))
    },
  }
}

export type ProviderHealth = ReturnType<typeof createProviderHealth>
