import { describe, expect, it, vi } from 'vitest'
import {
  NO_PENDING_PICKS,
  dismissAttachmentPick,
  pendingAttachmentPicks,
  revealAttachmentPicks,
  runAttachmentPick,
  settleAttachmentPick,
  startAttachmentPick,
  type AttachmentPickOutcome,
  type AttachmentPickTarget,
} from './pendingAttachmentPicks'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const draft: AttachmentPickTarget = { scope: 'account\u0000new', editSession: null }
const otherChat: AttachmentPickTarget = { scope: 'account\u0000chat-2', editSession: null }
const editing: AttachmentPickTarget = { scope: draft.scope, editSession: 'edit:m1:a' }

function started(id = 'pick-1', target = draft) {
  return startAttachmentPick(NO_PENDING_PICKS, { id, source: 'photos', target })
}

describe('pending attachment picks', () => {
  it('tracks a pick for the draft it was opened from and for no other', () => {
    const picks = started()
    expect(picks).toEqual([{ id: 'pick-1', source: 'photos', target: draft, revealed: false }])
    expect(pendingAttachmentPicks(picks, draft)).toHaveLength(1)
    expect(pendingAttachmentPicks(picks, otherChat)).toHaveLength(0)
    expect(pendingAttachmentPicks(picks, editing)).toHaveLength(0)
    expect(pendingAttachmentPicks(NO_PENDING_PICKS, draft)).toBe(NO_PENDING_PICKS)
  })

  it('reveals placeholders once and keeps the list identity when nothing changes', () => {
    const revealed = revealAttachmentPicks(started())
    expect(revealed.map((pick) => pick.revealed)).toEqual([true])
    expect(revealAttachmentPicks(revealed)).toBe(revealed)
    expect(revealAttachmentPicks(NO_PENDING_PICKS)).toBe(NO_PENDING_PICKS)
  })

  it('delivers to the same draft and removes the pick', () => {
    expect(settleAttachmentPick(started(), 'pick-1', draft)).toEqual({ picks: [], outcome: 'deliver' })
  })

  it('withholds a result whose draft changed: another chat, or into or out of a message edit', () => {
    expect(settleAttachmentPick(started(), 'pick-1', otherChat).outcome).toBe('draft-changed')
    expect(settleAttachmentPick(started(), 'pick-1', editing).outcome).toBe('draft-changed')
    expect(settleAttachmentPick(started('pick-1', editing), 'pick-1', draft).outcome).toBe('draft-changed')
    expect(settleAttachmentPick(started('pick-1', editing), 'pick-1', { ...editing, editSession: 'edit:m1:b' }).outcome).toBe('draft-changed')
  })

  it('discards the late result of a pick the user dismissed', () => {
    const picks = dismissAttachmentPick(started(), 'pick-1')
    expect(picks).toEqual([])
    expect(settleAttachmentPick(picks, 'pick-1', draft)).toEqual({ picks, outcome: 'dismissed' })
    expect(dismissAttachmentPick(picks, 'missing')).toBe(picks)
  })

  it('settles overlapping picks independently and out of launch order', () => {
    const both = startAttachmentPick(started(), { id: 'pick-2', source: 'camera', target: draft })
    const second = settleAttachmentPick(both, 'pick-2', draft)
    expect(second.outcome).toBe('deliver')
    expect(second.picks.map((pick) => pick.id)).toEqual(['pick-1'])
    expect(settleAttachmentPick(second.picks, 'pick-1', draft)).toEqual({ picks: [], outcome: 'deliver' })
  })
})

function fixture(outcome: AttachmentPickOutcome = 'deliver') {
  const picker = deferred<string[] | null>()
  const events: string[] = []
  const settle = vi.fn(() => { events.push('settle'); return outcome })
  const begin = vi.fn(() => { events.push('begin'); return settle })
  const deliver = vi.fn((_picked: string[]) => { events.push('deliver') })
  const misplaced = vi.fn(() => { events.push('misplaced') })
  const failed = vi.fn(() => { events.push('failed') })
  const run = () => runAttachmentPick({ begin, pick: () => picker.promise, deliver, misplaced, failed })
  return { picker, events, settle, begin, deliver, misplaced, failed, run }
}

describe('running an attachment pick', () => {
  it('is pending from launch and delivers the result when the picker hands it over', async () => {
    const f = fixture()
    const pending = f.run()
    expect(f.events).toEqual(['begin'])
    f.picker.resolve(['photo.jpg'])
    await pending
    expect(f.events).toEqual(['begin', 'settle', 'deliver'])
    expect(f.deliver).toHaveBeenCalledWith(['photo.jpg'])
  })

  it('ends the pick and adds its result in the same turn', async () => {
    const f = fixture()
    f.settle.mockImplementation(() => {
      f.events.push('settle')
      void Promise.resolve().then(() => f.events.push('next turn'))
      return 'deliver'
    })
    const pending = f.run()
    f.picker.resolve(['photo.jpg'])
    await pending
    await Promise.resolve()
    expect(f.events).toEqual(['begin', 'settle', 'deliver', 'next turn'])
  })

  it('ends a cancelled pick without adding or reporting anything', async () => {
    const f = fixture()
    const pending = f.run()
    f.picker.resolve(null)
    await pending
    expect(f.events).toEqual(['begin', 'settle'])
  })

  it('reports a result whose draft changed instead of adding it', async () => {
    const f = fixture('draft-changed')
    const pending = f.run()
    f.picker.resolve(['photo.jpg'])
    await pending
    expect(f.events).toEqual(['begin', 'settle', 'misplaced'])
  })

  it('drops the result of a dismissed pick silently, even when the picker failed', async () => {
    const delivered = fixture('dismissed')
    const first = delivered.run()
    delivered.picker.resolve(['photo.jpg'])
    await first
    expect(delivered.events).toEqual(['begin', 'settle'])

    const rejected = fixture('dismissed')
    const second = rejected.run()
    rejected.picker.reject(new Error('export failed'))
    await second
    expect(rejected.events).toEqual(['begin', 'settle'])
  })

  it('ends the pick and reports a picker failure', async () => {
    const f = fixture()
    const pending = f.run()
    f.picker.reject(new Error('export failed'))
    await pending
    expect(f.events).toEqual(['begin', 'settle', 'failed'])
  })

  it('reports a failure for a draft the user has left as a misplaced pick', async () => {
    const f = fixture('draft-changed')
    const pending = f.run()
    f.picker.reject(new Error('export failed'))
    await pending
    expect(f.events).toEqual(['begin', 'settle', 'misplaced'])
  })

  it('reports a result that could not be added', async () => {
    const f = fixture()
    f.deliver.mockImplementation(() => { throw new Error('bad asset') })
    const pending = f.run()
    f.picker.resolve(['photo.jpg'])
    await pending
    expect(f.failed).toHaveBeenCalledOnce()
  })
})
