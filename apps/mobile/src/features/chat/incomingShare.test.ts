import { describe, expect, it, vi } from 'vitest'
import { queueIncomingShare } from './incomingShare'

function fixture() {
  const order: string[] = []
  const queue = {
    enqueue: vi.fn(async (uri: string) => { order.push(uri) }),
    enqueueText: vi.fn(async (text: string) => { order.push(`text:${text}`) }),
  }
  return { queue, order }
}

describe('queueing what another app shared', () => {
  it('queues the text first, then the files in the order they were shared', async () => {
    const f = fixture()
    f.queue.enqueue.mockImplementationOnce(async (uri) => { await Promise.resolve(); f.order.push(uri) })
    expect(await queueIncomingShare({ text: ' Look at these ', uris: ['content://a/1', 'content://a/2'] }, f.queue)).toBe(0)
    expect(f.order).toEqual(['text:Look at these', 'content://a/1', 'content://a/2'])
  })

  it.each([null, '', '  \n '])('queues only the files when the text is %j', async (text) => {
    const f = fixture()
    await queueIncomingShare({ text, uris: ['content://a/1'] }, f.queue)
    expect(f.queue.enqueueText).not.toHaveBeenCalled()
    expect(f.order).toEqual(['content://a/1'])
  })

  it('keeps going after a failure and counts what was lost', async () => {
    const f = fixture()
    f.queue.enqueueText.mockRejectedValueOnce(new Error('Disk full'))
    f.queue.enqueue.mockRejectedValueOnce(new Error('Disk full'))
    expect(await queueIncomingShare({ text: 'note', uris: ['content://a/1', 'content://a/2'] }, f.queue)).toBe(2)
    expect(f.order).toEqual(['content://a/2'])
  })
})
