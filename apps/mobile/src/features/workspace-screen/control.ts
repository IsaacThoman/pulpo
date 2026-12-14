import { WORKSPACE_SCREEN_CONTROL_RENEW_MS, WORKSPACE_SCREEN_CONTROL_TTL_MS } from '@pulpo/contracts'

/** Why control ended without the user handing it back. */
export type ControlLoss = 'lost'

/** How soon a renewal that did not get through is tried again. */
export const CONTROL_RETRY_MS = 2_000
/**
 * Coming back after a pause, control counts as lapsed this long before the server would let it go:
 * the renewal sent on return takes a moment to get there.
 */
export const CONTROL_RESUME_MARGIN_MS = 4_000

export interface ControlSessionOptions {
  /** Posts `{ held }` and resolves to the `held` the server answered. */
  post: (held: boolean) => Promise<boolean>
  /** Control was taken, given back or lost. */
  onChange: (held: boolean, loss?: ControlLoss) => void
  /** The request failed because the server refused it, so asking again would not help. */
  isRefusal?: (error: unknown) => boolean
  renewMs?: number
  retryMs?: number
  /** How long renewals may keep failing before control counts as lost. */
  lapseMs?: number
  now?: () => number
}

/**
 * The viewer's hold on the workspace's screen. Control lapses on the server unless it is renewed,
 * so a viewer that holds it renews it every few seconds. A renewal the server refuses ends it at
 * once. One that does not get through (a change of network, a tunnel) is tried again, until it has
 * failed for so long that the server has let control lapse anyway.
 */
export class ControlSession {
  private held = false
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The generation whose renewal is out, so one left over from an earlier hold does not block this one's. */
  private renewing: number | null = null
  private paused = false
  /** When renewals started failing, while they still are; after `resume`, the last confirmed one. */
  private failingSince: number | null = null
  /**
   * When the last take or renewal the server confirmed was sent. The server counts the lapse from
   * when it got the request, a little after this, so judging from here errs on the safe side.
   */
  private confirmedAt: number | null = null
  /** Bumped by every take and release, so an answer that arrives late does not undo a newer one. */
  private generation = 0

  constructor(private readonly options: ControlSessionOptions) {}

  get isHeld(): boolean {
    return this.held
  }

  /**
   * `held`: control was taken. `refused`: the server did not give it. `cancelled`: it was handed
   * back (or the viewer closed) while the request was out. Throws when the request failed.
   */
  async take(): Promise<'held' | 'refused' | 'cancelled'> {
    const generation = ++this.generation
    const sentAt = this.now()
    const held = await this.options.post(true)
    if (generation !== this.generation) {
      if (held) void this.options.post(false).catch(() => undefined)
      return 'cancelled'
    }
    if (!held) return 'refused'
    this.held = true
    this.failingSince = null
    this.confirmedAt = sentAt
    this.schedule(this.renewMs)
    this.options.onChange(true)
    return 'held'
  }

  /** Gives control back, if it is held or being taken. Never throws: control lapses by itself anyway. */
  release(): void {
    // A take still in flight sees the new generation and gives control back when it lands.
    this.generation += 1
    this.stopRenewing()
    this.paused = false
    if (!this.held) return
    this.held = false
    void this.options.post(false).catch(() => undefined)
    this.options.onChange(false)
  }

  /** The server said control is not held (an input was refused): watch again without asking it. */
  lose(): void {
    if (!this.held) return
    this.generation += 1
    this.stopRenewing()
    this.paused = false
    this.held = false
    this.options.onChange(false, 'lost')
  }

  /**
   * Stops renewing without giving control back, for an app that is out of sight for a moment. The
   * server lets control lapse by itself if `renewNow` does not follow soon. Control that a request
   * already out gives meanwhile is not renewed either.
   */
  pause(): void {
    this.paused = true
    this.stopRenewing()
  }

  /**
   * Picks up after `pause`, when the app is back in front. Control the server may already have let
   * lapse is not asked for again: the agent may have acted on the screen meanwhile, or another
   * viewer taken it, so it counts as lost (true) and the user takes it again if they still want it.
   * Otherwise it is renewed at once (false). A renewal that does not get through then is tried again
   * only until the server lets control lapse, counted from the last renewal it confirmed.
   */
  resume(): boolean {
    if (!this.held || !this.paused) {
      this.renewNow()
      return false
    }
    if (this.mayHaveLapsed()) {
      this.lose()
      return true
    }
    const confirmedAt = this.confirmedAt
    this.renewNow()
    this.failingSince = confirmedAt
    return false
  }

  /**
   * Renews without waiting for the next turn: after `pause`, or when the network is back. The
   * server gives control again if it had lapsed meanwhile.
   */
  renewNow(): void {
    if (this.paused) {
      this.paused = false
      this.failingSince = null
    }
    if (!this.held || this.renewing === this.generation) return
    this.stopRenewing()
    void this.renew()
  }

  private get renewMs(): number {
    return this.options.renewMs ?? WORKSPACE_SCREEN_CONTROL_RENEW_MS
  }

  private get lapseMs(): number {
    return this.options.lapseMs ?? WORKSPACE_SCREEN_CONTROL_TTL_MS
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private mayHaveLapsed(): boolean {
    return this.confirmedAt === null || this.now() - this.confirmedAt >= this.lapseMs - CONTROL_RESUME_MARGIN_MS
  }

  private schedule(delay: number): void {
    this.stopRenewing()
    if (this.paused) return
    this.timer = setTimeout(() => { void this.renew() }, delay)
  }

  private stopRenewing(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private async renew(): Promise<void> {
    const generation = this.generation
    if (!this.held || this.renewing === generation) return
    this.renewing = generation
    const sentAt = this.now()
    let outcome: 'held' | 'refused' | 'failed'
    try {
      outcome = await this.options.post(true) ? 'held' : 'refused'
    } catch (error) {
      outcome = this.options.isRefusal?.(error) ? 'refused' : 'failed'
    } finally {
      if (this.renewing === generation) this.renewing = null
    }
    if (generation !== this.generation) return
    if (outcome === 'held') {
      this.failingSince = null
      this.confirmedAt = Math.max(this.confirmedAt ?? sentAt, sentAt)
      this.schedule(this.renewMs)
      return
    }
    const now = this.now()
    this.failingSince ??= now
    if (outcome === 'refused' || now - this.failingSince >= this.lapseMs) {
      this.lose()
      return
    }
    this.schedule(this.options.retryMs ?? CONTROL_RETRY_MS)
  }
}
