import {
  WORKSPACE_SCREEN_INPUT_MAX_EVENTS,
  workspaceScreenTextChunks,
  type WorkspaceScreenInputEventInput,
} from '@pulpo/contracts'

/** Two taps this close in time and place are one double click. */
export const DOUBLE_CLICK_MS = 400
const DOUBLE_CLICK_DISTANCE = 8
const MAX_SCROLL_NOTCHES = 20

export interface InputQueueOptions {
  send: (events: WorkspaceScreenInputEventInput[]) => Promise<void>
  /** A request failed; what was still waiting has been dropped, since it followed on from it. */
  onError: (error: unknown) => void
  /** Requests started going out (true), or everything has been sent (false). */
  onBusy?: (busy: boolean) => void
  now?: () => number
}

/** Splits typed text into events no longer than one `text` event may be. */
export function textEvents(text: string): WorkspaceScreenInputEventInput[] {
  return workspaceScreenTextChunks(text).map((chunk) => ({ type: 'text', text: chunk }))
}

/** Told whether an event got to the workspace (true) or was dropped with a failed request or a clear (false). */
export type InputSettled = (sent: boolean) => void

interface QueuedInput {
  event: WorkspaceScreenInputEventInput
  at: number
  settled: InputSettled[]
}

/**
 * What the user does while in control, sent in the order it happened with one request at a time.
 * Whatever happens while a request is out goes in the next one, so a slow connection sends fewer,
 * larger batches instead of falling behind. Scroll notches at one point add up, only the latest of
 * several pointer moves goes, and a second tap right after the first, at the same spot, becomes a
 * double click.
 */
export class InputQueue {
  private queue: QueuedInput[] = []
  private sending = false
  /** When the last tap was, while it is the last thing waiting to be sent. */
  private lastClickAt: number | null = null
  private generation = 0

  constructor(private readonly options: InputQueueOptions) {}

  push(event: WorkspaceScreenInputEventInput, settled?: InputSettled): void {
    const at = this.options.now?.() ?? Date.now()
    const merged = this.merge(event, at)
    if (merged === 'cancelled') settled?.(true)
    else if (merged) {
      if (settled) merged.settled.push(settled)
    } else this.queue.push({ event, at, settled: settled ? [settled] : [] })
    this.lastClickAt = event.type === 'click' ? at : null
    void this.flush()
  }

  /** Drops what has not been sent, as when control ends. */
  clear(): void {
    this.generation += 1
    const dropped = this.queue
    this.queue = []
    this.lastClickAt = null
    settle(dropped, false)
  }

  get pending(): number {
    return this.queue.length
  }

  /**
   * Folds `event` into the last one waiting and returns that entry, when the two make one; or
   * `cancelled` when together they come to nothing.
   */
  private merge(event: WorkspaceScreenInputEventInput, at: number): QueuedInput | 'cancelled' | null {
    const last = this.queue.at(-1)
    if (!last) return null
    const previous = last.event
    if (event.type === 'move' && previous.type === 'move') {
      last.event = event
      return last
    }
    if (event.type === 'scroll' && previous.type === 'scroll' && previous.x === event.x && previous.y === event.y) {
      const dx = (previous.dx ?? 0) + (event.dx ?? 0)
      const dy = (previous.dy ?? 0) + (event.dy ?? 0)
      if (Math.abs(dx) > MAX_SCROLL_NOTCHES || Math.abs(dy) > MAX_SCROLL_NOTCHES) return null
      if (dx === 0 && dy === 0) {
        this.queue.pop()
        settle([last], true)
        return 'cancelled'
      }
      last.event = { ...previous, dx, dy }
      return last
    }
    if (event.type === 'click' && previous.type === 'click' && this.lastClickAt !== null
      && (previous.button ?? 'left') === (event.button ?? 'left')
      && at - this.lastClickAt <= DOUBLE_CLICK_MS
      && Math.abs(previous.x - event.x) <= DOUBLE_CLICK_DISTANCE
      && Math.abs(previous.y - event.y) <= DOUBLE_CLICK_DISTANCE) {
      const count = (previous.count ?? 1) + 1
      if (count > 3) return null
      last.event = { ...previous, count: count as 1 | 2 | 3 }
      return last
    }
    return null
  }

  private async flush(): Promise<void> {
    if (this.sending) return
    this.sending = true
    this.options.onBusy?.(true)
    try {
      while (this.queue.length) {
        const generation = this.generation
        const batch = this.queue.splice(0, WORKSPACE_SCREEN_INPUT_MAX_EVENTS)
        try {
          await this.options.send(batch.map((entry) => entry.event))
        } catch (error) {
          settle(batch, false)
          if (generation !== this.generation) continue
          this.clear()
          this.options.onError(error)
          continue
        }
        settle(batch, true)
      }
    } finally {
      this.sending = false
      this.options.onBusy?.(false)
    }
  }
}

function settle(entries: QueuedInput[], sent: boolean): void {
  for (const entry of entries) for (const settled of entry.settled) settled(sent)
}
