import { describe, expect, it } from 'vitest'
import { CONTROL_IDLE_MS, CONTROL_QUESTION_MS, keepAwake, PICTURE_IDLE_MS, WATCH_IDLE_MS } from './keepAwake'

describe('keepAwake', () => {
  it('keeps a watching phone awake while the picture changes, but not past a stretch without a touch', () => {
    const watching = { held: false, inputAt: 0 }
    expect(keepAwake(60_000, { ...watching, pictureAt: 59_000 })).toEqual({ kind: 'awake', until: 59_000 + PICTURE_IDLE_MS })
    expect(keepAwake(WATCH_IDLE_MS - 1, { ...watching, pictureAt: WATCH_IDLE_MS - 2 })).toEqual({ kind: 'awake', until: WATCH_IDLE_MS })
    expect(keepAwake(WATCH_IDLE_MS, { ...watching, pictureAt: WATCH_IDLE_MS - 1 })).toEqual({ kind: 'idle' })
  })

  it('lets a watching phone sleep once the picture stops changing', () => {
    expect(keepAwake(PICTURE_IDLE_MS + 1_000, { held: false, inputAt: 1_000, pictureAt: 999 })).toEqual({ kind: 'idle' })
  })

  it('in control counts only what the user does, then asks, then hands control back', () => {
    const inControl = { held: true, inputAt: 10_000, pictureAt: 10_000 + CONTROL_IDLE_MS + CONTROL_QUESTION_MS }
    expect(keepAwake(10_000 + CONTROL_IDLE_MS - 1, inControl)).toEqual({ kind: 'awake', until: 10_000 + CONTROL_IDLE_MS })
    expect(keepAwake(10_000 + CONTROL_IDLE_MS, inControl)).toEqual({ kind: 'asking', until: 10_000 + CONTROL_IDLE_MS + CONTROL_QUESTION_MS })
    expect(keepAwake(10_000 + CONTROL_IDLE_MS + CONTROL_QUESTION_MS, inControl)).toEqual({ kind: 'handBack' })
  })

  it('stays asleep after control went back unanswered until the user does something', () => {
    expect(keepAwake(1_000, { held: false, inputAt: null, pictureAt: 1_000 })).toEqual({ kind: 'idle' })
    expect(keepAwake(1_000, { held: true, inputAt: null, pictureAt: 1_000 })).toEqual({ kind: 'handBack' })
  })
})
