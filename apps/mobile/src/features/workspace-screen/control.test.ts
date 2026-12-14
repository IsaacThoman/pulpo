import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONTROL_RESUME_MARGIN_MS, ControlSession } from './control'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

class Refusal extends Error {}

function session(post: (held: boolean) => Promise<boolean>) {
  const changes: Array<[boolean, string | undefined]> = []
  const posts: boolean[] = []
  const control = new ControlSession({
    post: (held) => {
      posts.push(held)
      return post(held)
    },
    onChange: (held, loss) => changes.push([held, loss]),
    isRefusal: (error) => error instanceof Refusal,
    renewMs: 5_000,
    retryMs: 2_000,
    lapseMs: 20_000,
  })
  return { control, changes, posts }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('ControlSession', () => {
  it('takes control and renews it while held', async () => {
    const { control, changes, posts } = session(async () => true)
    expect(await control.take()).toBe('held')
    expect(control.isHeld).toBe(true)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(posts).toEqual([true, true, true, true])
    expect(changes).toEqual([[true, undefined]])
  })

  it('hands control back and stops renewing', async () => {
    const { control, changes, posts } = session(async () => true)
    await control.take()
    control.release()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(posts).toEqual([true, false])
    expect(changes).toEqual([[true, undefined], [false, undefined]])
  })

  it('keeps control through a renewal that does not get through, and tries again sooner', async () => {
    let calls = 0
    const { control, changes } = session(async () => {
      calls += 1
      if (calls === 2 || calls === 3) throw new Error('offline')
      return true
    })
    await control.take()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(calls).toBe(2)
    expect(control.isHeld).toBe(true)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(calls).toBe(4)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(calls).toBe(4)
    await vi.advanceTimersByTimeAsync(1)
    expect(calls).toBe(5)
    expect(changes).toEqual([[true, undefined]])
  })

  it('falls back to watching once renewals have failed for as long as the server holds control', async () => {
    let calls = 0
    const { control, changes } = session(async () => {
      calls += 1
      if (calls > 1) throw new Error('offline')
      return true
    })
    await control.take()
    await vi.advanceTimersByTimeAsync(5_000 + 18_000)
    expect(control.isHeld).toBe(true)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(control.isHeld).toBe(false)
    expect(changes).toEqual([[true, undefined], [false, 'lost']])
    const made = calls
    await vi.advanceTimersByTimeAsync(30_000)
    expect(calls).toBe(made)
  })

  it('falls back to watching at once when the server refuses a renewal', async () => {
    let calls = 0
    const { control, changes } = session(async () => {
      calls += 1
      if (calls > 1) throw new Refusal('gone')
      return true
    })
    await control.take()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(changes).toEqual([[true, undefined], [false, 'lost']])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(calls).toBe(2)
  })

  it('falls back to watching when the server stops holding it', async () => {
    let calls = 0
    const { control, changes } = session(async () => (calls += 1) === 1)
    await control.take()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(changes.at(-1)).toEqual([false, 'lost'])
  })

  it('reports a refusal without holding anything', async () => {
    const { control, changes } = session(async () => false)
    expect(await control.take()).toBe('refused')
    expect(control.isHeld).toBe(false)
    expect(changes).toEqual([])
  })

  it('gives back control that arrives after the viewer let go', async () => {
    const answer = deferred<boolean>()
    const { control, changes, posts } = session((held) => held ? answer.promise : Promise.resolve(false))
    const taking = control.take()
    control.release()
    answer.resolve(true)
    expect(await taking).toBe('cancelled')
    expect(posts).toEqual([true, false])
    expect(control.isHeld).toBe(false)
    expect(changes).toEqual([])
  })

  it('watches again without asking when an input was refused', async () => {
    const { control, changes, posts } = session(async () => true)
    await control.take()
    control.lose()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(posts).toEqual([true])
    expect(changes).toEqual([[true, undefined], [false, 'lost']])
  })

  it('does not lose control to a renewal answer that arrives after a new take', async () => {
    const renewal = deferred<boolean>()
    let calls = 0
    const { control, changes } = session(() => {
      calls += 1
      return calls === 2 ? renewal.promise : Promise.resolve(true)
    })
    await control.take()
    await vi.advanceTimersByTimeAsync(5_000)
    control.release()
    await control.take()
    renewal.reject(new Error('late'))
    await vi.advanceTimersByTimeAsync(0)
    expect(control.isHeld).toBe(true)
    expect(changes.map(([held]) => held)).toEqual([true, false, true])
  })

  it('stops renewing while paused and renews at once when asked to', async () => {
    const { control, changes, posts } = session(async () => true)
    await control.take()
    control.pause()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(posts).toEqual([true])
    expect(control.isHeld).toBe(true)
    control.renewNow()
    await vi.advanceTimersByTimeAsync(0)
    expect(posts).toEqual([true, true])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(posts).toEqual([true, true, true])
    expect(changes).toEqual([[true, undefined]])
  })

  it('does not start renewing control that arrives while paused', async () => {
    const answer = deferred<boolean>()
    const { control, posts } = session((held) => held && posts.length === 1 ? answer.promise : Promise.resolve(held))
    const taking = control.take()
    control.pause()
    answer.resolve(true)
    expect(await taking).toBe('held')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(posts).toEqual([true])
    control.renewNow()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(posts).toEqual([true, true, true])
  })

  it('renews again after control was handed back while paused and then taken anew', async () => {
    const { control, posts } = session(async (held) => held)
    await control.take()
    control.pause()
    control.release()
    await control.take()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(posts).toEqual([true, false, true, true])
  })

  it('gives a renewal after a pause the full time to get through', async () => {
    let failing = false
    const { control } = session(async () => {
      if (failing) throw new Error('offline')
      return true
    })
    await control.take()
    failing = true
    await vi.advanceTimersByTimeAsync(5_000 + 16_000)
    control.pause()
    control.renewNow()
    await vi.advanceTimersByTimeAsync(16_000)
    expect(control.isHeld).toBe(true)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(control.isHeld).toBe(false)
  })

  it('watches again when the server no longer gives control after a pause', async () => {
    let calls = 0
    const { control, changes } = session(async () => (calls += 1) === 1)
    await control.take()
    control.pause()
    control.renewNow()
    await vi.advanceTimersByTimeAsync(0)
    expect(changes).toEqual([[true, undefined], [false, 'lost']])
  })

  it('renews a new hold while a renewal of the one before is still out', async () => {
    const stuck = deferred<boolean>()
    let calls = 0
    const { control, posts } = session((held) => {
      if (!held) return Promise.resolve(false)
      calls += 1
      return calls === 2 ? stuck.promise : Promise.resolve(true)
    })
    await control.take()
    await vi.advanceTimersByTimeAsync(5_000)
    control.release()
    await control.take()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(posts).toEqual([true, true, false, true, true])
    expect(control.isHeld).toBe(true)
  })

  it('renews at once on coming back well before the server would let control lapse', async () => {
    const { control, changes, posts } = session(async () => true)
    await control.take()
    await vi.advanceTimersByTimeAsync(5_000)
    control.pause()
    await vi.advanceTimersByTimeAsync(20_000 - CONTROL_RESUME_MARGIN_MS - 1)
    expect(control.resume()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(posts).toEqual([true, true, true])
    expect(changes).toEqual([[true, undefined]])
  })

  it('counts control as lost, without asking for it again, after being away about as long as it lasts', async () => {
    const { control, changes, posts } = session(async () => true)
    await control.take()
    await vi.advanceTimersByTimeAsync(5_000)
    control.pause()
    await vi.advanceTimersByTimeAsync(20_000 - CONTROL_RESUME_MARGIN_MS)
    expect(control.resume()).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(posts).toEqual([true, true])
    expect(changes).toEqual([[true, undefined], [false, 'lost']])
  })

  it('judges the lapse from the last renewal the server confirmed, not the last one tried', async () => {
    let failing = false
    const { control } = session(async () => {
      if (failing) throw new Error('offline')
      return true
    })
    await control.take()
    failing = true
    await vi.advanceTimersByTimeAsync(5_000 + 2_000 + 2_000)
    control.pause()
    await vi.advanceTimersByTimeAsync(20_000 - CONTROL_RESUME_MARGIN_MS - 9_000)
    expect(control.resume()).toBe(true)
  })

  it('stops retrying a renewal that fails on coming back once the server would have let control lapse', async () => {
    let failing = false
    const { control, changes } = session(async () => {
      if (failing) throw new Error('offline')
      return true
    })
    await control.take()
    control.pause()
    await vi.advanceTimersByTimeAsync(10_000)
    failing = true
    expect(control.resume()).toBe(false)
    await vi.advanceTimersByTimeAsync(8_000)
    expect(control.isHeld).toBe(true)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(control.isHeld).toBe(false)
    expect(changes).toEqual([[true, undefined], [false, 'lost']])
  })

  it('only renews on resuming when it was not paused', async () => {
    const { control, posts } = session(async () => true)
    await control.take()
    await vi.advanceTimersByTimeAsync(60_000 + 1)
    expect(control.resume()).toBe(false)
    expect(control.isHeld).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(posts.length).toBeGreaterThan(12)
  })
})
