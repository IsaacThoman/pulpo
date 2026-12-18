import { describe, expect, it, vi } from 'vitest'
import type { ImportedFile } from '../../../modules/pulpo-file-import'
import { IncomingFileQueue, type IncomingFile } from './incomingFileQueue'
import { queueIncomingShare } from './incomingShare'

function fixture() {
  const order: string[] = []
  const queue = {
    enqueue: vi.fn(async (uri: string) => { order.push(uri) }),
    enqueueText: vi.fn(async (text: string) => { order.push(`text:${text}`) }),
  }
  return { queue, order }
}

function queueFixture() {
  let disk: IncomingFile[] = []
  let id = 0
  const release = vi.fn()
  const copy = vi.fn(async (source: string): Promise<ImportedFile> => ({
    uri: `file:///owned/${source.split('/').pop()}`,
    name: source.split('/').pop()!,
    mimeType: 'application/octet-stream',
    size: 42,
  }))
  const queue = new IncomingFileQueue({
    uuid: () => `id-${++id}`,
    load: async () => disk,
    save: async (items) => { disk = structuredClone(items) },
    copy,
    release,
  })
  return { queue, copy, release, disk: () => disk }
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

  it('drops remaining files when switching accounts mid-share instead of queueing them for the new account', async () => {
    const f = queueFixture()
    const firstCopy = Promise.withResolvers<ImportedFile>()
    const started = Promise.withResolvers<void>()
    f.copy.mockImplementationOnce(() => {
      started.resolve()
      return firstCopy.promise
    })
    await f.queue.setIdentity('alice')

    const sharing = queueIncomingShare({ text: 'private note', uris: ['content://a/1', 'content://a/2'] }, f.queue)
    await started.promise
    await f.queue.setIdentity('bob')
    firstCopy.resolve({ uri: 'file:///owned/1', name: '1', mimeType: 'image/jpeg', size: 10 })

    expect(await sharing).toBe(0)
    expect(f.copy).toHaveBeenCalledTimes(1)
    expect(f.release).toHaveBeenCalledWith({ uri: 'file:///owned/1', name: '1', mimeType: 'image/jpeg', size: 10 })
    expect(f.queue.getSnapshot()).toEqual([])
    expect(f.disk()).toEqual([])
  })

  it('keeps all files in a share started while signed out once the user signs in', async () => {
    const f = queueFixture()
    const firstCopy = Promise.withResolvers<ImportedFile>()
    const started = Promise.withResolvers<void>()
    f.copy.mockImplementationOnce(() => {
      started.resolve()
      return firstCopy.promise
    })
    await f.queue.setIdentity(null)

    const sharing = queueIncomingShare({ text: null, uris: ['content://a/1', 'content://a/2'] }, f.queue)
    await started.promise
    await f.queue.setIdentity('alice')
    firstCopy.resolve({ uri: 'file:///owned/1', name: '1', mimeType: 'image/jpeg', size: 10 })

    expect(await sharing).toBe(0)
    expect(f.copy).toHaveBeenCalledTimes(2)
    expect(f.queue.getSnapshot().map((item) => [item.source, item.namespace])).toEqual([
      ['content://a/1', 'alice'],
      ['content://a/2', 'alice'],
    ])
  })
})
