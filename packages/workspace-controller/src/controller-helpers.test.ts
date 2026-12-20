import { describe, expect, it, vi } from 'vitest'
import {
  BodyTooLargeError,
  LAST_USED_PATCH_INTERVAL_MS,
  MAX_CONTROL_BODY_BYTES,
  OPERATION_ID_HEADER,
  OPERATION_STATUS_HEADER,
  deleteExpiredLeases,
  extractOperationState,
  readBoundedBody,
  touchLeaseLastUsed,
  trackActiveOperation,
} from './controller-helpers.js'

async function* streamOf(chunks: Array<Buffer | string>): AsyncIterable<Buffer | string> {
  for (const chunk of chunks) yield chunk
}

describe('touchLeaseLastUsed', () => {
  it('always updates lastUsedAt in memory and throttles pod patches to 30s intervals', () => {
    const lease = { lastUsedAt: 1_000, lastPatchedAt: 1_000 }
    expect(touchLeaseLastUsed(lease, 10_000)).toBe(false)
    expect(lease).toEqual({ lastUsedAt: 10_000, lastPatchedAt: 1_000 })

    expect(touchLeaseLastUsed(lease, 1_000 + LAST_USED_PATCH_INTERVAL_MS - 1)).toBe(false)
    expect(lease.lastUsedAt).toBe(1_000 + LAST_USED_PATCH_INTERVAL_MS - 1)
    expect(lease.lastPatchedAt).toBe(1_000)

    expect(touchLeaseLastUsed(lease, 1_000 + LAST_USED_PATCH_INTERVAL_MS)).toBe(true)
    expect(lease).toEqual({
      lastUsedAt: 1_000 + LAST_USED_PATCH_INTERVAL_MS,
      lastPatchedAt: 1_000 + LAST_USED_PATCH_INTERVAL_MS,
    })
  })

  it('always patches on first use when lastPatchedAt is 0', () => {
    const lease = { lastUsedAt: 5_000, lastPatchedAt: 0 }
    expect(touchLeaseLastUsed(lease, 5_100)).toBe(true)
    expect(lease).toEqual({ lastUsedAt: 5_100, lastPatchedAt: 5_100 })
  })
})

describe('extractOperationState & trackActiveOperation', () => {
  it('reads operation headers in O(1) without cloning or parsing the response body', async () => {
    const response = new Response(JSON.stringify({ id: 'body-id', status: 'completed' }), {
      status: 200,
      headers: {
        [OPERATION_ID_HEADER]: 'op-123',
        [OPERATION_STATUS_HEADER]: 'running',
      },
    })
    const cloneSpy = vi.spyOn(response, 'clone')
    const state = await extractOperationState(response)
    expect(state).toEqual({ id: 'op-123', status: 'running' })
    expect(cloneSpy).not.toHaveBeenCalled()
  })

  it('falls back to cloning and parsing JSON when operation headers are absent', async () => {
    const response = new Response(JSON.stringify({ id: 'legacy-op', status: 'running' }), { status: 200 })
    const state = await extractOperationState(response)
    expect(state).toEqual({ id: 'legacy-op', status: 'running' })
    // Original response body remains readable for downstream streaming.
    expect(await response.json()).toEqual({ id: 'legacy-op', status: 'running' })
  })

  it('tracks running and finished operations per lease cleanly', () => {
    const active = new Map<string, Set<string>>()
    trackActiveOperation(active, 'lease-1', { id: 'op-1', status: 'running' })
    expect([...active.get('lease-1')!]).toEqual(['op-1'])
    trackActiveOperation(active, 'lease-1', { id: 'op-2', status: 'running' })
    expect([...active.get('lease-1')!]).toEqual(['op-1', 'op-2'])
    trackActiveOperation(active, 'lease-1', { id: 'op-1', status: 'completed' })
    expect([...active.get('lease-1')!]).toEqual(['op-2'])
    trackActiveOperation(active, 'lease-1', { id: 'op-2', status: 'cancelled' })
    expect(active.has('lease-1')).toBe(false)
  })
})

describe('readBoundedBody', () => {
  it('accepts payloads up to the limit and rejects oversized bodies with BodyTooLargeError', async () => {
    const ok = await readBoundedBody(streamOf([Buffer.alloc(512, 1), Buffer.alloc(512, 2)]), 1024)
    expect(ok.byteLength).toBe(1024)

    await expect(
      readBoundedBody(streamOf([Buffer.alloc(MAX_CONTROL_BODY_BYTES), Buffer.from('x')])),
    ).rejects.toBeInstanceOf(BodyTooLargeError)
  })
})

describe('deleteExpiredLeases', () => {
  it('deletes expired pods in parallel and cleans up lease and active operation maps', async () => {
    const expired = [
      { id: 'l1', podName: 'pod-1' },
      { id: 'l2', podName: 'pod-2' },
      { id: 'l3', podName: 'pod-3' },
    ]
    const leases = new Map(expired.map((l) => [l.id, l]))
    const activeOperations = new Map(expired.map((l) => [l.id, new Set(['op-1'])]))

    let inFlight = 0
    let maxInFlight = 0
    await deleteExpiredLeases(expired, leases, activeOperations, async (podName) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 20))
      inFlight -= 1
      if (podName === 'pod-2') throw new Error('already deleted')
    })

    expect(maxInFlight).toBe(3)
    expect(leases.size).toBe(0)
    expect(activeOperations.size).toBe(0)
  })
})
