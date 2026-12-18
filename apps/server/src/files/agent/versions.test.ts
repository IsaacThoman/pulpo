import { gzipSync } from 'node:zlib'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadDocSnapshot, storeDocSnapshot, toDocSnapshotRef } from './versions.js'

const objects = vi.hoisted(() => new Map<string, Buffer>())
vi.mock('../../storage/index.js', async () => {
  const { memoryBlobStore } = await import('./test-blob-store.js')
  return { getBlobStore: () => memoryBlobStore(objects) }
})

describe('doc snapshot storage bounds & integrity (#20)', () => {
  beforeEach(() => {
    objects.clear()
  })

  it('round-trips a snapshot and verifies its SHA-256 checksum', async () => {
    const snap = await storeDocSnapshot('user-1', { hello: 'world', count: 42 })
    const ref = toDocSnapshotRef(snap)
    expect(ref.checksum).toBeTruthy()
    const loaded = await loadDocSnapshot<{ hello: string; count: number }>(ref.objectKey, { expectedChecksum: ref.checksum })
    expect(loaded).toEqual({ hello: 'world', count: 42 })

    // Corrupting stored bytes fails SHA-256 checksum check.
    const raw = objects.get(ref.objectKey)!
    const tampered = Buffer.from(raw)
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff
    objects.set(ref.objectKey, tampered)
    await expect(loadDocSnapshot(ref.objectKey, { expectedChecksum: ref.checksum }))
      .rejects.toMatchObject({ code: 'doc_snapshot_corrupt' })
  })

  it('enforces compressed and decompressed byte caps (zip-bomb defense)', async () => {
    // 1. Compressed cap
    const payload = Buffer.from(JSON.stringify({ data: 'x'.repeat(2048) }), 'utf8')
    const compressed = gzipSync(payload)
    objects.set('oversized-compressed', compressed)
    await expect(loadDocSnapshot('oversized-compressed', { maxCompressedBytes: 10 }))
      .rejects.toMatchObject({ code: 'doc_snapshot_too_large' })

    // 2. Decompressed cap (small compressed gzip that expands past limit)
    const bomb = gzipSync(Buffer.from(JSON.stringify({ pad: 'A'.repeat(200_000) }), 'utf8'))
    expect(bomb.byteLength).toBeLessThan(2048)
    objects.set('zip-bomb', bomb)
    await expect(loadDocSnapshot('zip-bomb', { maxCompressedBytes: 10_000, maxDecompressedBytes: 4096 }))
      .rejects.toMatchObject({ code: 'doc_snapshot_too_large' })
  })
})
