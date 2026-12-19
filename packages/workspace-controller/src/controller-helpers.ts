export const LAST_USED_PATCH_INTERVAL_MS = 30_000
export const MAX_CONTROL_BODY_BYTES = 1024 * 1024
export const OPERATION_ID_HEADER = 'x-pulpo-operation-id'
export const OPERATION_STATUS_HEADER = 'x-pulpo-operation-status'

export class BodyTooLargeError extends Error {
  constructor(limitBytes = MAX_CONTROL_BODY_BYTES) {
    super(`Request body exceeds the ${limitBytes} byte limit`)
    this.name = 'BodyTooLargeError'
  }
}

export async function readBoundedBody(
  stream: AsyncIterable<Buffer | Uint8Array | string>,
  limitBytes = MAX_CONTROL_BODY_BYTES,
): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.byteLength
    if (total > limitBytes) throw new BodyTooLargeError(limitBytes)
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

/**
 * Updates `lease.lastUsedAt` in memory and returns true when Kubernetes pod metadata
 * should be patched (first use when `lastPatchedAt === 0`, or after `intervalMs`).
 */
export function touchLeaseLastUsed(
  lease: { lastUsedAt: number; lastPatchedAt: number },
  now = Date.now(),
  intervalMs = LAST_USED_PATCH_INTERVAL_MS,
): boolean {
  lease.lastUsedAt = now
  if (lease.lastPatchedAt === 0 || now - lease.lastPatchedAt >= intervalMs) {
    lease.lastPatchedAt = now
    return true
  }
  return false
}

/**
 * Extracts operation id/status from response headers in O(1) without cloning/parsing the body.
 * Falls back to `response.clone().json()` when headers are absent for rolling-upgrade compatibility.
 */
export async function extractOperationState(response: Response): Promise<{ id?: string; status?: string } | null> {
  const headerId = response.headers.get(OPERATION_ID_HEADER)
  const headerStatus = response.headers.get(OPERATION_STATUS_HEADER)
  if (headerId && headerStatus) return { id: headerId, status: headerStatus }
  return await response.clone().json().catch(() => null) as { id?: string; status?: string } | null
}

export function trackActiveOperation(
  activeOperations: Map<string, Set<string>>,
  leaseId: string,
  operation: { id?: string; status?: string } | null,
): void {
  if (!operation?.id) return
  const running = activeOperations.get(leaseId) ?? new Set<string>()
  if (operation.status === 'running') running.add(operation.id)
  else running.delete(operation.id)
  if (running.size) activeOperations.set(leaseId, running)
  else activeOperations.delete(leaseId)
}

export async function deleteExpiredLeases<T extends { id: string; podName: string }>(
  expired: readonly T[],
  leases: Map<string, T>,
  activeOperations: Map<string, Set<string>>,
  deletePod: (podName: string) => Promise<unknown>,
): Promise<void> {
  if (expired.length === 0) return
  await Promise.all(expired.map(async (lease) => {
    await deletePod(lease.podName).catch(() => undefined)
    leases.delete(lease.id)
    activeOperations.delete(lease.id)
  }))
}
