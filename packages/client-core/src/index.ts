import {
  DEFAULT_MAX_ATTACHMENT_BYTES,
  applyResponseEventsToSnapshot,
  mergeResponseSnapshots,
  type ChatPreset,
  type EmbeddedResponseSnapshot,
  type ManagementInfo,
  type ManagementAccountSettingsDocument,
  type ManagementInstanceSettingsDocument,
  type ManagementSettingsChange,
  type ManagementSettingsDocument,
  type ManagementSettingsPlan,
  type ManagementToken,
  type NativeAuthResponse,
  type ResponseEvent,
  type ResponseSnapshot,
  type StateInvalidationScope,
  type TwoFactorEnrollment,
  type TwoFactorRecoveryCodes,
  type TwoFactorStatus,
  type User,
} from '@pulpo/contracts'

export {
  linkMarkdownImages,
  normalizeMathDelimiters,
  preprocessMarkdown,
  splitMarkdownBlocks,
  unwrapBoxedMinipages,
  type MarkdownBlockSplit,
  type MathDelimiterOptions,
  type PreprocessMarkdownOptions,
} from './markdown.js'
export { deviceTimeZone } from './time-zone.js'
export { normalizeUsername, usernameFormatError } from './profile.js'
export { createUploadQueue, retryBusyUpload, type RetryBusyUploadOptions } from './upload-queue.js'
export { mergePendingAttachments } from './attachment-order.js'

export { LatestValueQueue } from './latest-value-queue.js'

export function hydrateEmbeddedResponseSnapshot(
  snapshot: ResponseSnapshot | EmbeddedResponseSnapshot,
  output: unknown[],
): ResponseSnapshot {
  return 'output' in snapshot ? snapshot : { ...snapshot, output }
}

export interface ChatTreeNode {
  id: string
  parentResponseId: string | null
  createdAt?: string
}

export interface ChatTreeIndex<T extends ChatTreeNode> {
  readonly byId: ReadonlyMap<string, T>
  readonly newestChild: ReadonlyMap<string, string>
  readonly childrenByParent: ReadonlyMap<string | null, readonly T[]>
  siblingsOf(nodeId: string): readonly T[]
}

const EMPTY_NODES: readonly never[] = Object.freeze([])

function buildByIdMap<T extends ChatTreeNode>(nodes: readonly T[]): Map<string, T> {
  const map = new Map<string, T>()
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!
    map.set(node.id, node)
  }
  return map
}

function compareNodeTimestamp(left: ChatTreeNode, right: ChatTreeNode): number {
  const a = left.createdAt
  const b = right.createdAt
  if (a === b || a === undefined || b === undefined) return 0
  return a < b ? -1 : 1
}

/**
 * Builds reusable O(1) lookup indices (`byId`, `newestChild`, and `childrenByParent` / `siblingsOf`)
 * for a chat response tree using fast lexicographic ISO-8601 timestamp comparisons.
 */
export function createChatTreeIndex<T extends ChatTreeNode>(nodes: readonly T[]): ChatTreeIndex<T> {
  const byId = new Map<string, T>()
  const newestChild = new Map<string, string>()
  const childrenByParent = new Map<string | null, T[]>()
  let newestCreatedAt: Map<string, string> | undefined
  let unsortedParents: Set<string | null> | undefined

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!
    const parentId = node.parentResponseId
    const createdAt = node.createdAt
    byId.set(node.id, node)

    let siblings = childrenByParent.get(parentId)
    if (!siblings) {
      siblings = [node]
      childrenByParent.set(parentId, siblings)
    } else {
      const prev = siblings[siblings.length - 1]!
      if (createdAt !== undefined && prev.createdAt !== undefined && createdAt < prev.createdAt) {
        unsortedParents ??= new Set()
        unsortedParents.add(parentId)
      }
      siblings.push(node)
    }

    if (parentId !== null) {
      if (createdAt !== undefined) {
        newestCreatedAt ??= new Map()
        const prevTime = newestCreatedAt.get(parentId)
        if (prevTime === undefined || createdAt >= prevTime) {
          newestCreatedAt.set(parentId, createdAt)
          newestChild.set(parentId, node.id)
        }
      } else {
        newestChild.set(parentId, node.id)
      }
    }
  }

  if (unsortedParents) {
    for (const parentId of unsortedParents) {
      childrenByParent.get(parentId)?.sort(compareNodeTimestamp)
    }
  }

  return {
    byId,
    newestChild,
    childrenByParent,
    siblingsOf(nodeId: string): readonly T[] {
      const node = byId.get(nodeId)
      if (!node) return EMPTY_NODES
      return childrenByParent.get(node.parentResponseId) ?? EMPTY_NODES
    },
  }
}

export interface CacheableResponseDetail extends ChatTreeNode {
  detailAvailable?: boolean
  status: ResponseSnapshot['status']
  input: unknown[]
  output: unknown[]
  presetSelections: unknown
  usage: unknown
  error: unknown
  snapshot: ResponseSnapshot | EmbeddedResponseSnapshot
}

export interface RevisionInvalidationBatch {
  revision: number
  chatIds: string[]
  scopes: StateInvalidationScope[]
  /** Account revisions that have not been paired with a chat change. */
  accountOnlyRevisions: number[]
}

/** Merge the paired account/chat events emitted for one server revision. */
export function mergeRevisionInvalidation(
  current: RevisionInvalidationBatch | undefined,
  event: { revision: number; chatId?: string; scopes?: StateInvalidationScope[] },
): RevisionInvalidationBatch {
  let chatIds = current?.chatIds ?? []
  let scopes = current?.scopes ?? []
  let accountOnlyRevisions = current?.accountOnlyRevisions ?? []

  if (event.scopes?.length) {
    let extra: StateInvalidationScope[] | undefined
    for (let i = 0; i < event.scopes.length; i += 1) {
      const scope = event.scopes[i]!
      if (!scopes.includes(scope) && (!extra || !extra.includes(scope))) {
        extra ??= []
        extra.push(scope)
      }
    }
    if (extra) scopes = scopes.length ? [...scopes, ...extra] : extra
  }

  if (event.chatId) {
    if (!chatIds.includes(event.chatId)) {
      chatIds = chatIds.length ? [...chatIds, event.chatId] : [event.chatId]
    }
    if (accountOnlyRevisions.length) {
      const idx = accountOnlyRevisions.indexOf(event.revision)
      if (idx !== -1) {
        accountOnlyRevisions = [
          ...accountOnlyRevisions.slice(0, idx),
          ...accountOnlyRevisions.slice(idx + 1),
        ]
      }
    }
  } else if (!event.scopes?.length && !accountOnlyRevisions.includes(event.revision)) {
    accountOnlyRevisions = accountOnlyRevisions.length
      ? [...accountOnlyRevisions, event.revision]
      : [event.revision]
  }

  const revision = Math.max(current?.revision ?? 0, event.revision)
  if (
    current
    && revision === current.revision
    && chatIds === current.chatIds
    && scopes === current.scopes
    && accountOnlyRevisions === current.accountOnlyRevisions
  ) {
    return current
  }

  return { revision, chatIds, scopes, accountOnlyRevisions }
}

function resolveByIdMap<T extends ChatTreeNode>(
  nodes: readonly T[],
  byIdOrIndex?: ReadonlyMap<string, T> | ChatTreeIndex<T>,
): ReadonlyMap<string, T> {
  if (!byIdOrIndex) return buildByIdMap(nodes)
  return 'byId' in byIdOrIndex ? byIdOrIndex.byId : byIdOrIndex
}

export function lineageFromLeaf<T extends ChatTreeNode>(
  nodes: readonly T[],
  leafId: string | null,
  byId?: ReadonlyMap<string, T> | ChatTreeIndex<T>,
): T[] {
  if (!leafId) return []
  const lookup = resolveByIdMap(nodes, byId)
  const lineage: T[] = []
  const seen = new Set<string>()
  let cursor: string | null = leafId
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    const node = lookup.get(cursor)
    if (!node) break
    lineage.push(node)
    cursor = node.parentResponseId
  }
  return lineage.reverse()
}

export function newestDescendantId<T extends ChatTreeNode>(
  nodes: readonly T[],
  selectedId: string,
  index?: Pick<ChatTreeIndex<T>, 'newestChild'>,
): string {
  // The last child in server order (or latest createdAt) wins. Index once instead of scanning
  // every response for every generation after an early version (quadratic for a long conversation).
  let newestChild: ReadonlyMap<string, string>
  if (index) {
    newestChild = index.newestChild
  } else {
    const map = new Map<string, string>()
    let newestCreatedAt: Map<string, string> | undefined
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i]!
      const parentId = node.parentResponseId
      if (parentId === null) continue
      const createdAt = node.createdAt
      if (createdAt !== undefined) {
        newestCreatedAt ??= new Map()
        const prevTime = newestCreatedAt.get(parentId)
        if (prevTime === undefined || createdAt >= prevTime) {
          newestCreatedAt.set(parentId, createdAt)
          map.set(parentId, node.id)
        }
      } else {
        map.set(parentId, node.id)
      }
    }
    newestChild = map
  }
  let leafId = selectedId
  const seen = new Set<string>()
  while (!seen.has(leafId)) {
    seen.add(leafId)
    const next = newestChild.get(leafId)
    if (!next || seen.has(next)) return leafId
    leafId = next
  }
  return leafId
}

/** A branch can render locally only when every response in its lineage has a cached body. */
export function responseLineageDetailsAvailable<T extends ChatTreeNode & { detailAvailable?: boolean }>(
  nodes: readonly T[],
  leafId: string | null,
  byId?: ReadonlyMap<string, T> | ChatTreeIndex<T>,
): boolean {
  if (!leafId) return false
  if (byId) {
    const lookup = 'byId' in byId ? byId.byId : byId
    const leaf = lookup.get(leafId)
    if (!leaf || leaf.detailAvailable === false) return false
    let cursor = leaf.parentResponseId
    if (!cursor) return true
    const seen = new Set<string>([leafId])
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor)
      const node = lookup.get(cursor)
      if (!node) break
      if (node.detailAvailable === false) return false
      cursor = node.parentResponseId
    }
    return true
  }

  // Fast path: locate the leaf from the tail (usually the last element) and walk a linear
  // parent chain without allocating a Map, Set, or lineage array.
  let hint = -1
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    if (nodes[i]!.id === leafId) {
      hint = i
      break
    }
  }
  if (hint < 0) return false
  const leaf = nodes[hint]!
  if (leaf.detailAvailable === false) return false
  let cursor = leaf.parentResponseId
  while (cursor && hint > 0 && nodes[hint - 1]!.id === cursor) {
    hint -= 1
    const node = nodes[hint]!
    if (node.detailAvailable === false) return false
    cursor = node.parentResponseId
  }
  if (!cursor) return true

  // Branched or out-of-order parent: fall back to a Map lookup with cycle guard.
  const lookup = buildByIdMap(nodes)
  const seen = new Set<string>()
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    const node = lookup.get(cursor)
    if (!node) break
    if (node.detailAvailable === false) return false
    cursor = node.parentResponseId
  }
  return true
}

/**
 * Merge an active-only response graph without downgrading previously fetched
 * bodies back to stubs. The incoming graph remains authoritative for topology
 * and deletion, while response snapshots retain the newest known sequence.
 */
export function mergeCachedResponseDetails<T extends CacheableResponseDetail>(
  cached: T[] | undefined,
  incoming: T[] | undefined,
): T[] | undefined {
  if (!incoming) return cached
  if (!cached?.length) return [...incoming]
  const cachedById = buildByIdMap(cached)
  let allIdenticalToCached = incoming.length === cached.length
  const result = new Array<T>(incoming.length)

  for (let i = 0; i < incoming.length; i += 1) {
    const response = incoming[i]!
    const existing = cachedById.get(response.id)
    let merged: T

    if (existing === response || !existing) {
      merged = response
    } else if (existing.detailAvailable === false) {
      // Another device may have selected a different answer while this one
      // is still visible locally. Keep the last known prompt and partial body
      // through repeated stubs. A full response always replaces the fallback.
      merged = response.detailAvailable === false && !response.input.length && !response.output.length
        && (existing.input.length || existing.output.length)
        ? { ...response, input: existing.input, output: existing.output, presetSelections: existing.presetSelections }
        : response
    } else {
      const incomingHasDetail = response.detailAvailable !== false
      const currentSnapshot = hydrateEmbeddedResponseSnapshot(existing.snapshot, existing.output)
      const currentActive = currentSnapshot.status === 'queued' || currentSnapshot.status === 'in_progress'
      const incomingSnapshot = incomingHasDetail
        ? hydrateEmbeddedResponseSnapshot(response.snapshot, response.output)
        : {
          ...response.snapshot,
          output: existing.output,
          // The server deliberately omits these fields from hidden versions.
          ...(response.snapshot.status === currentSnapshot.status && !currentActive
            ? { error: currentSnapshot.error, usage: currentSnapshot.usage }
            : {}),
        }
      const mergedSnapshot = mergeResponseSnapshots(currentSnapshot, incomingSnapshot)
      // A stub can move the stream past deltas we never received. It must
      // not make that partial body eligible for selection or realtime replay.
      const streamAdvancedWithoutDetail = !incomingHasDetail && currentActive && (
        mergedSnapshot.sequence > currentSnapshot.sequence
        || (mergedSnapshot.status !== 'queued' && mergedSnapshot.status !== 'in_progress')
      )

      if (
        incomingHasDetail
        && mergedSnapshot === incomingSnapshot
        && !('output' in response.snapshot)
        && response.detailAvailable === true
        && response.status === mergedSnapshot.status
        && response.usage === mergedSnapshot.usage
        && response.error === mergedSnapshot.error
        && response.output === mergedSnapshot.output
      ) {
        merged = response
      } else {
        let output: unknown[]
        let snapshot: EmbeddedResponseSnapshot
        if (mergedSnapshot === currentSnapshot && !('output' in existing.snapshot)) {
          output = existing.output
          snapshot = existing.snapshot
        } else if (incomingHasDetail && mergedSnapshot === incomingSnapshot && !('output' in response.snapshot)) {
          output = response.output
          snapshot = response.snapshot
        } else {
          const { output: mergedOutput, ...embedded } = mergedSnapshot
          output = mergedOutput
          snapshot = embedded
        }
        merged = {
          ...response,
          input: incomingHasDetail ? response.input : existing.input,
          output,
          presetSelections: incomingHasDetail ? response.presetSelections : existing.presetSelections,
          status: mergedSnapshot.status,
          usage: mergedSnapshot.usage,
          error: mergedSnapshot.error,
          snapshot,
          detailAvailable: !streamAdvancedWithoutDetail,
        } as T
      }
    }

    result[i] = merged
    if (allIdenticalToCached && merged !== cached[i]) allIdenticalToCached = false
  }

  return allIdenticalToCached ? cached : result
}

export function groupResponseEvents(events: readonly ResponseEvent[]): ResponseEvent[][] {
  if (events.length === 0) return []
  const firstId = events[0]!.responseId
  let grouped: Map<string, ResponseEvent[]> | undefined
  for (let i = 1; i < events.length; i += 1) {
    const event = events[i]!
    if (!grouped) {
      if (event.responseId === firstId) continue
      grouped = new Map<string, ResponseEvent[]>()
      grouped.set(firstId, events.slice(0, i))
    }
    let batch = grouped.get(event.responseId)
    if (!batch) {
      batch = []
      grouped.set(event.responseId, batch)
    }
    batch.push(event)
  }
  return grouped ? [...grouped.values()] : [events.slice()]
}

export function takeContiguousResponseEvents(
  events: readonly ResponseEvent[],
  afterSequence: number,
): { ready: ResponseEvent[]; pending: ResponseEvent[] } {
  if (events.length === 0) return { ready: [], pending: [] }

  // Check in a single pass whether events are already sorted and strictly after `afterSequence`.
  let alreadyOrdered = true
  let prevSeq = afterSequence
  for (let i = 0; i < events.length; i += 1) {
    const seq = events[i]!.sequence
    if (seq <= prevSeq) {
      alreadyOrdered = false
      break
    }
    prevSeq = seq
  }

  let ordered: readonly ResponseEvent[]
  if (alreadyOrdered) {
    ordered = events
  } else {
    const filtered: ResponseEvent[] = []
    for (let i = 0; i < events.length; i += 1) {
      const event = events[i]!
      if (event.sequence > afterSequence) filtered.push(event)
    }
    filtered.sort((left, right) => left.sequence - right.sequence)
    ordered = filtered
  }

  const ready: ResponseEvent[] = []
  const pending: ResponseEvent[] = []
  let expected = afterSequence + 1
  for (let i = 0; i < ordered.length; i += 1) {
    const event = ordered[i]!
    if (event.sequence < expected) continue
    if (event.sequence === expected) {
      ready.push(event)
      expected += 1
    } else {
      pending.push(event)
    }
  }
  return { ready, pending }
}

function sameEventDeltaTarget(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  return (left.item_id ?? left.itemId) === (right.item_id ?? right.itemId)
    && (left.output_index ?? left.outputIndex) === (right.output_index ?? right.outputIndex)
    && (left.content_index ?? left.contentIndex) === (right.content_index ?? right.contentIndex)
    && left.agent_turn === right.agent_turn
}

function isTextDeltaEventType(type: string): boolean {
  return type === 'response.output_text.delta' || type === 'response.reasoning_summary_text.delta'
}

/**
 * Collapse adjacent text/reasoning deltas and consecutive `pulpo.agent.tool.delta` updates
 * for the same tool before projecting them into durable local state.
 * The last sequence is retained so replay cursors still advance atomically.
 */
export function coalesceResponseEvents(events: readonly ResponseEvent[]): ResponseEvent[] {
  if (events.length === 0) return []
  if (events.length === 1) return [events[0]!]

  const compacted: ResponseEvent[] = []
  for (let i = 0; i < events.length;) {
    const first = events[i]!
    const firstPayload = first.payload as Record<string, unknown>

    if (isTextDeltaEventType(first.type) && typeof firstPayload.delta === 'string') {
      let last = first
      let requestReceivedAt = first.requestReceivedAt
      let firstReplyTextAt = first.firstReplyTextAt
      let chunks: string[] | undefined
      let j = i + 1
      while (j < events.length) {
        const next = events[j]!
        if (next.responseId !== first.responseId || next.type !== first.type) break
        const nextPayload = next.payload as Record<string, unknown>
        if (typeof nextPayload.delta !== 'string' || !sameEventDeltaTarget(firstPayload, nextPayload)) break
        chunks ??= [firstPayload.delta]
        chunks.push(nextPayload.delta)
        requestReceivedAt = requestReceivedAt ?? next.requestReceivedAt
        firstReplyTextAt = firstReplyTextAt ?? next.firstReplyTextAt
        last = next
        j += 1
      }
      if (!chunks) {
        compacted.push(first)
      } else {
        const merged: ResponseEvent = {
          ...last,
          payload: { ...(last.payload as Record<string, unknown>), delta: chunks.join('') },
        }
        if (requestReceivedAt !== undefined && merged.requestReceivedAt === undefined) {
          merged.requestReceivedAt = requestReceivedAt
        }
        if (firstReplyTextAt !== undefined && merged.firstReplyTextAt === undefined) {
          merged.firstReplyTextAt = firstReplyTextAt
        }
        compacted.push(merged)
      }
      i = j
      continue
    }

    if (first.type === 'pulpo.agent.tool.delta' && typeof firstPayload.id === 'string') {
      const toolId = firstPayload.id
      let last = first
      let requestReceivedAt = first.requestReceivedAt
      let firstReplyTextAt = first.firstReplyTextAt
      let j = i + 1
      while (j < events.length) {
        const next = events[j]!
        if (next.responseId !== first.responseId || next.type !== 'pulpo.agent.tool.delta') break
        if ((next.payload as Record<string, unknown>).id !== toolId) break
        requestReceivedAt = requestReceivedAt ?? next.requestReceivedAt
        firstReplyTextAt = firstReplyTextAt ?? next.firstReplyTextAt
        last = next
        j += 1
      }
      if (j === i + 1) {
        compacted.push(first)
      } else if (
        (requestReceivedAt !== undefined && last.requestReceivedAt === undefined)
        || (firstReplyTextAt !== undefined && last.firstReplyTextAt === undefined)
      ) {
        const merged: ResponseEvent = { ...last }
        if (requestReceivedAt !== undefined && merged.requestReceivedAt === undefined) {
          merged.requestReceivedAt = requestReceivedAt
        }
        if (firstReplyTextAt !== undefined && merged.firstReplyTextAt === undefined) {
          merged.firstReplyTextAt = firstReplyTextAt
        }
        compacted.push(merged)
      } else {
        compacted.push(last)
      }
      i = j
      continue
    }

    compacted.push(first)
    i += 1
  }
  return compacted
}

export function reconcileResponseEvents(
  snapshot: ResponseSnapshot,
  events: ResponseEvent[],
  authoritative?: ResponseSnapshot,
): ResponseSnapshot {
  if (!events.length) {
    return authoritative ? mergeResponseSnapshots(snapshot, authoritative) : snapshot
  }
  let sorted = true
  for (let i = 1; i < events.length; i += 1) {
    if (events[i]!.sequence < events[i - 1]!.sequence) {
      sorted = false
      break
    }
  }
  const ordered = sorted ? events : [...events].sort((left, right) => left.sequence - right.sequence)
  const next = applyResponseEventsToSnapshot(snapshot, ordered)
  return authoritative ? mergeResponseSnapshots(next, authoritative) : next
}

export type PresetResolutionErrorCode = 'model_unavailable' | 'conflicting_redirects' | 'redirect_cycle'

export class PresetResolutionError extends Error {
  constructor(readonly code: PresetResolutionErrorCode, message: string) {
    super(message)
  }
}

export interface PresetResolutionModel {
  id: string
  enabled: boolean
  allowedParameters: string[]
  presets: ChatPreset[]
}

export interface ResolvedPresetActions {
  effectiveModelId: string
  parameters: Record<string, unknown>
  selections: Record<string, string>
}

const RESERVED_PARAMETERS = new Set(['model', 'input', 'stream', 'store', 'metadata'])

export async function resolvePresetActions(
  requestedModelId: string,
  requestedSelections: Record<string, string>,
  loadModel: (modelId: string) => Promise<PresetResolutionModel | undefined>,
): Promise<ResolvedPresetActions> {
  const visited = new Set<string>()
  const parameters: Record<string, unknown> = {}
  const selections = { ...requestedSelections }
  let currentId = requestedModelId
  let initial = true

  while (!visited.has(currentId)) {
    visited.add(currentId)
    const current = await loadModel(currentId)
    if (!current?.enabled) throw new PresetResolutionError('model_unavailable', 'The selected model is unavailable')
    const redirects = new Set<string>()
    for (const preset of current.presets) {
      const requestedChoice = preset.choices.find((choice) => choice.id === selections[preset.id])
      const choice = requestedChoice ?? (initial
        ? preset.choices.find((candidate) => candidate.id === preset.defaultChoiceId) ?? preset.choices[0]
        : undefined)
      if (!choice) continue
      selections[preset.id] = choice.id
      if (choice.action.type === 'params') Object.assign(parameters, choice.action.params)
      if (choice.action.type === 'redirect') redirects.add(choice.action.modelId)
    }
    if (redirects.size === 0) {
      const allowed = new Set(current.allowedParameters)
      return {
        effectiveModelId: current.id,
        parameters: Object.fromEntries(Object.entries(parameters)
          .filter(([key]) => allowed.has(key) && !RESERVED_PARAMETERS.has(key))),
        selections,
      }
    }
    if (redirects.size > 1) {
      throw new PresetResolutionError('conflicting_redirects', 'Preset choices redirect to different models')
    }
    currentId = [...redirects][0]!
    initial = false
  }
  throw new PresetResolutionError('redirect_cycle', 'Preset redirects contain a cycle')
}

export function normalizeInstanceUrl(value: string, allowLocalhost = false): string {
  const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`
  const url = new URL(withScheme)
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1'
  if (url.protocol !== 'https:' && !(allowLocalhost && local && url.protocol === 'http:')) {
    throw new Error('Pulpo instances must use HTTPS')
  }
  if (url.username || url.password || url.search || url.hash) throw new Error('Enter the instance origin only')
  url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  return url.origin + (url.pathname === '/' ? '' : url.pathname)
}

export interface AttachmentCandidate {
  name: string
  mimeType: string
  sizeBytes: number
}

export function formatAttachmentSizeLimit(sizeBytes: number): string {
  const sizeMb = sizeBytes / (1024 * 1024)
  return `${Number.isInteger(sizeMb) ? sizeMb : sizeMb.toFixed(1)} MB`
}

export function attachmentValidationError(
  candidate: AttachmentCandidate,
  maxAttachmentBytes = DEFAULT_MAX_ATTACHMENT_BYTES,
): string | null {
  if (!candidate.name.trim()) return 'Attachment name is required'
  if (!Number.isFinite(candidate.sizeBytes) || candidate.sizeBytes <= 0) return 'Attachment is empty'
  if (candidate.sizeBytes > maxAttachmentBytes) return `Attachment exceeds the ${formatAttachmentSizeLimit(maxAttachmentBytes)} limit`
  return null
}

export interface AttachmentUploadFailure {
  message?: string
  status?: number
  code?: string
  network?: boolean
}

const unreadableAttachmentMessage = 'Pulpo couldn’t read this file. Save a copy to Files, then select the copy and try again.'
const invalidAttachmentMessage = 'Pulpo couldn’t verify this file. Save a fresh copy to Files, then try again.'

function attachmentUploadStatus(message: string): number | undefined {
  const match = message.match(/^Upload failed \((\d{3})\)$/i)
  return match ? Number(match[1]) : undefined
}

export function attachmentUploadErrorMessage(failure: AttachmentUploadFailure): string {
  const message = failure.message?.trim() ?? ''
  if (failure.code === 'storage_quota_exceeded') return 'Not enough storage remains for this file. Free some storage and try again.'
  if (failure.code === 'attachment_too_large') return message
  if (failure.code === 'attachment_validation_failed' || failure.code === 'attachment_size_mismatch') return invalidAttachmentMessage
  if (failure.code === 'request_timeout') return 'The upload timed out. Check your connection and try again.'
  if (failure.status === 401 || failure.status === 403) return 'Your session can’t upload this file. Sign in again and retry.'
  if (failure.status === 413) return 'The server rejected this file’s size. Choose a smaller file or ask an administrator to raise the limit.'
  if (failure.status !== undefined && failure.status >= 500) return 'The server couldn’t accept the upload right now. Try again in a moment.'
  if (failure.network) return 'Connection lost during upload. Check your connection and try again.'

  // Native transfers report network failures as "Unable to upload…: <reason>"; match the
  // reason before that prefix is read as an unreadable file.
  if (/timed out/i.test(message)) return 'The upload timed out. Check your connection and try again.'
  if (/connection was lost|appears to be offline|not connected to the internet|could not connect to the server|hostname could not be found|network/i.test(message)) {
    return 'Connection lost during upload. Check your connection and try again.'
  }
  if (/attachment is empty|file does not exist|unable to upload|failed to access|couldn.t open|cannot read/i.test(message)) {
    return unreadableAttachmentMessage
  }
  if (/attachment exceeds|not enough storage|storage allowance/i.test(message)) return message

  const status = attachmentUploadStatus(message)
  if (status === 400 || status === 409 || status === 422) return invalidAttachmentMessage
  if (status === 401 || status === 403) return 'Your session can’t upload this file. Sign in again and retry.'
  if (status === 413) return 'The server rejected this file’s size. Choose a smaller file or ask an administrator to raise the limit.'
  if (status !== undefined && status >= 500) return 'The server couldn’t accept the upload right now. Try again in a moment.'

  return message || 'Upload failed. Try selecting the file again.'
}

export class ManagementApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body?: unknown,
  ) {
    super(message)
    this.name = 'ManagementApiError'
  }
}

export interface ManagementRequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown
  timeoutMs?: number
}

function combineAbortSignals(signal: AbortSignal | null | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  if (!signal) return timeoutSignal
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeoutSignal]) : signal
}

export class PulpoManagementClient {
  private token: string | null
  private readonly normalizedBaseUrl: string

  constructor(
    readonly baseUrl: string,
    token: string | null = null,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.token = token
    this.normalizedBaseUrl = `${baseUrl.replace(/\/+$/, '')}/`
  }

  setToken(token: string | null): void {
    this.token = token
  }

  async request<T>(path: string, options: ManagementRequestOptions = {}): Promise<T> {
    const headers = new Headers(options.headers)
    if (options.body !== undefined) headers.set('content-type', 'application/json')
    if (this.token) headers.set('authorization', `Bearer ${this.token}`)
    const response = await this.fetchImpl(new URL(path, this.normalizedBaseUrl), {
      ...options,
      headers,
      signal: combineAbortSignals(options.signal, options.timeoutMs ?? 30_000),
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
    if (response.status === 204) return undefined as T
    const body = await response.json().catch(() => undefined) as {
      error?: { code?: string; message?: string }
    } | undefined
    if (!response.ok) {
      throw new ManagementApiError(
        response.status,
        body?.error?.code ?? 'request_failed',
        body?.error?.message ?? `Request failed (${response.status})`,
        body,
      )
    }
    return body as T
  }

  async upload<T>(path: string, input: {
    bytes: Uint8Array
    filename: string
    contentType: string
    fields?: Record<string, string>
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<T> {
    const form = new FormData()
    for (const [name, value] of Object.entries(input.fields ?? {})) form.append(name, value)
    const part: BlobPart = input.bytes.buffer instanceof ArrayBuffer
      ? (input.bytes as Uint8Array<ArrayBuffer>)
      : new Uint8Array(input.bytes)
    form.append('file', new Blob([part], { type: input.contentType }), input.filename)
    const headers = new Headers()
    if (this.token) headers.set('authorization', `Bearer ${this.token}`)
    const response = await this.fetchImpl(new URL(path, this.normalizedBaseUrl), {
      method: 'POST',
      headers,
      body: form,
      signal: combineAbortSignals(input.signal, input.timeoutMs ?? 30_000),
    })
    const body = await response.json().catch(() => undefined) as {
      error?: { code?: string; message?: string }
    } | undefined
    if (!response.ok) {
      throw new ManagementApiError(
        response.status,
        body?.error?.code ?? 'upload_failed',
        body?.error?.message ?? `Upload failed (${response.status})`,
        body,
      )
    }
    return body as T
  }

  private async fetchDownload(
    path: string,
    timeoutMs: number,
    options?: { method: 'POST'; body: unknown },
  ): Promise<Response> {
    const headers = new Headers()
    if (options) headers.set('content-type', 'application/json')
    if (this.token) headers.set('authorization', `Bearer ${this.token}`)
    const response = await this.fetchImpl(new URL(path, this.normalizedBaseUrl), {
      headers,
      ...(options ? { method: options.method, body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) {
      const body = await response.json().catch(() => undefined) as { error?: { code?: string; message?: string } } | undefined
      throw new ManagementApiError(
        response.status,
        body?.error?.code ?? 'download_failed',
        body?.error?.message ?? `Download failed (${response.status})`,
        body,
      )
    }
    return response
  }

  async download(path: string, timeoutMs = 300_000, options?: { method: 'POST'; body: unknown }): Promise<{ bytes: Uint8Array; contentType: string | null; filename: string | null }> {
    const response = await this.fetchDownload(path, timeoutMs, options)
    const disposition = response.headers.get('content-disposition')
    return {
      bytes: new Uint8Array(await response.arrayBuffer()),
      contentType: response.headers.get('content-type'),
      filename: /filename="?([^";]+)"?/i.exec(disposition ?? '')?.[1] ?? null,
    }
  }

  async downloadStream(
    path: string,
    timeoutMs = 300_000,
    options?: { method: 'POST'; body: unknown },
  ): Promise<{ body: ReadableStream<Uint8Array> | null; contentType: string | null; filename: string | null }> {
    const response = await this.fetchDownload(path, timeoutMs, options)
    const disposition = response.headers.get('content-disposition')
    return {
      body: response.body,
      contentType: response.headers.get('content-type'),
      filename: /filename="?([^";]+)"?/i.exec(disposition ?? '')?.[1] ?? null,
    }
  }

  info(): Promise<ManagementInfo> {
    return this.request('/api/management/v1/info')
  }

  login(email: string, password: string, deviceLabel = 'Pulpo CLI', twoFactorCode?: string): Promise<NativeAuthResponse> {
    return this.request('/api/management/v1/auth/login', { method: 'POST', body: { email, password, deviceLabel, twoFactorCode, appType: 'cli' } })
  }

  logout(): Promise<void> {
    return this.request('/api/management/v1/auth/logout', { method: 'POST' })
  }

  me(): Promise<{ user: User }> {
    return this.request('/api/management/v1/auth/me')
  }

  twoFactorStatus(): Promise<TwoFactorStatus> {
    return this.request('/api/me/two-factor')
  }

  beginTwoFactorEnrollment(input: { currentPassword: string; verificationCode?: string }): Promise<TwoFactorEnrollment> {
    return this.request('/api/me/two-factor/enrollment', { method: 'POST', body: input })
  }

  confirmTwoFactorEnrollment(code: string): Promise<TwoFactorRecoveryCodes> {
    return this.request('/api/me/two-factor/enrollment/confirm', { method: 'POST', body: { code } })
  }

  regenerateTwoFactorRecoveryCodes(input: { currentPassword: string; verificationCode: string }): Promise<TwoFactorRecoveryCodes> {
    return this.request('/api/me/two-factor/recovery-codes', { method: 'POST', body: input })
  }

  disableTwoFactor(input: { currentPassword: string; verificationCode: string }): Promise<void> {
    return this.request('/api/me/two-factor', { method: 'DELETE', body: input })
  }

  tokens(): Promise<{ data: ManagementToken[] }> {
    return this.request('/api/management/v1/tokens')
  }

  createToken(input: { name: string; scopes: string[]; expiresInDays?: number }): Promise<ManagementToken & { secret: string }> {
    return this.request('/api/management/v1/tokens', { method: 'POST', body: input })
  }

  revokeToken(id: string): Promise<ManagementToken> {
    return this.request(`/api/management/v1/tokens/${encodeURIComponent(id)}/revoke`, { method: 'POST' })
  }

  settings(): Promise<ManagementSettingsDocument> {
    return this.request('/api/management/v1/settings')
  }

  accountSettings(): Promise<ManagementAccountSettingsDocument> {
    return this.request('/api/management/v1/settings/account')
  }

  instanceSettings(): Promise<ManagementInstanceSettingsDocument> {
    return this.request('/api/management/v1/settings/instance')
  }

  planAccountSettings(document: ManagementAccountSettingsDocument): Promise<{
    revision: string
    changes: ManagementSettingsChange[]
    document: ManagementAccountSettingsDocument
  }> {
    return this.request('/api/management/v1/settings/account/plan', { method: 'POST', body: { document } })
  }

  applyAccountSettings(document: ManagementAccountSettingsDocument, revision: string): Promise<ManagementAccountSettingsDocument> {
    return this.request('/api/management/v1/settings/account/apply', { method: 'POST', body: { document, revision } })
  }

  planInstanceSettings(document: ManagementInstanceSettingsDocument, secrets?: { webToolsApiKey?: string | null }): Promise<{
    revision: string
    changes: ManagementSettingsChange[]
    document: ManagementInstanceSettingsDocument
  }> {
    return this.request('/api/management/v1/settings/instance/plan', { method: 'POST', body: { document, secrets } })
  }

  applyInstanceSettings(
    document: ManagementInstanceSettingsDocument,
    revision: string,
    secrets?: { webToolsApiKey?: string | null },
  ): Promise<ManagementInstanceSettingsDocument> {
    return this.request('/api/management/v1/settings/instance/apply', { method: 'POST', body: { document, revision, secrets } })
  }

  planSettings(document: ManagementSettingsDocument, secrets?: { webToolsApiKey?: string | null }): Promise<ManagementSettingsPlan> {
    return this.request('/api/management/v1/settings/plan', { method: 'POST', body: { document, secrets } })
  }

  applySettings(document: ManagementSettingsDocument, revision: string, secrets?: { webToolsApiKey?: string | null }): Promise<ManagementSettingsDocument> {
    return this.request('/api/management/v1/settings/apply', { method: 'POST', body: { document, revision, secrets } })
  }
}

export * from "./composer-sync.js"
export * from './chat-started.js'

export { collapseIntermediateReplies, collapsedWorkDurationMs, initialActivityTiming, type IntermediateReplyStep } from './activity-timing.js'
export * from "./shelf.js"

export * from './dictation.js'

export * from "./speech.js"
export * from "./speech-file.js"

export * from './model-warnings.js'

export * from './friends.js'
export * from './instruction-presets.js'
