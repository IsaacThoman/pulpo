import {
  AGENT_COST_LIMIT_MAX_MICROS,
  AGENT_COST_LIMIT_MIN_MICROS,
  CHAT_TITLE_MAX_LENGTH,
  DEFAULT_AGENT_COST_LIMIT_MICROS,
  WORKSPACE_CONTINUE_WITHOUT_AGENT_DELAY_MS,
} from './constants.js'
import { isIsoDateTimeString } from './iso-date.js'
import { eventHasAssistantReplyText } from './response-timing.js'

export { imageBatchNeedsWorkspace } from './attachment-limits.js'
export { unsafeThemeCssReason } from './color-theme-constants.js'
export {
  clientFeaturesHeaderValue,
  parseClientFeaturesHeader,
  parseClientPlatformHeader,
} from './client-headers.js'
export {
  appendFileReferences,
  fileNameError,
  fileReferenceHref,
  fileReferenceIds,
  fileReferenceMarkdown,
  findFilesPermissionItems,
  isMarkdownName,
  nextAvailableName,
  normalizeFileName,
  splitFileReferences,
  type FileNameError,
  type FileReference,
  type FilesPermissionDecision,
  type FilesPermissionItem,
} from './files-runtime.js'
export {
  findPhoneConfirmationItems,
  isPhoneScreenTool,
  isPhoneTool,
  phoneCapabilitiesFor,
  type PhoneConfirmationDecision,
  type PhoneConfirmationDetail,
  type PhoneConfirmationItem,
} from './phone-runtime.js'
export {
  eventHasAssistantReplyText,
  hasAssistantReplyText,
  initialResponseDurationMs,
  type ResponseTiming,
} from './response-timing.js'
export { isValidTimeZone } from './time-zone.js'
export { citationKey, responseWebSources, type WebSource } from './web-sources-runtime.js'

export function workspaceContinueWithoutAgentAvailableAtMs(workspace: {
  continueWithoutAgentAvailableAt?: string
  startedAt?: string
}): number | undefined {
  const explicit = workspace.continueWithoutAgentAvailableAt
    ? Date.parse(workspace.continueWithoutAgentAvailableAt)
    : Number.NaN
  if (Number.isFinite(explicit)) return explicit
  const startedAt = workspace.startedAt ? Date.parse(workspace.startedAt) : Number.NaN
  return Number.isFinite(startedAt) ? startedAt + WORKSPACE_CONTINUE_WITHOUT_AGENT_DELAY_MS : undefined
}

/** A banner window is valid when it is open-ended on either side or ends after it starts. */
export function bannerWindowIsValid(startsAt: string | null | undefined, endsAt: string | null | undefined): boolean {
  return !startsAt || !endsAt || Date.parse(endsAt) > Date.parse(startsAt)
}

export type ResponseStatus =
  | 'queued'
  | 'in_progress'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'incomplete'

export type ExecutionMode = 'stream' | 'background'

export interface ResponseUsage {
  inputTokens: number
  cachedInputTokens: number
  cacheWriteTokens: number
  outputTokens: number
  reasoningTokens: number
  totalTokens: number
}

export interface ResponseEvent {
  requestReceivedAt?: string | null | undefined
  firstReplyTextAt?: string | null | undefined
  responseId: string
  sequence: number
  type: string
  payload: unknown
  emittedAt: string
}

export interface ResponseSnapshot {
  requestReceivedAt?: string | null | undefined
  firstReplyTextAt?: string | null | undefined
  responseId: string
  status: ResponseStatus
  sequence: number
  output: unknown[]
  usage: ResponseUsage | null
  error: unknown | null
  updatedAt: string
}

export interface CostLimitItem {
  id: string
  type: 'pulpo_cost_limit'
  status: 'awaiting_confirmation' | 'continued'
  threshold_micros: number
  limit_micros: number
  cost_micros: number
  paused_at: string
  /** The Agent turn whose work preceded the pause; the item is shown after that turn's tool calls. */
  agent_turn?: number | undefined
}

/** Parses a typed dollar amount ("2.5", "$0.13") into a clamped Agent cost limit in USD micros, or undefined when it is not a number. */
export function parseAgentCostLimit(raw: string): number | undefined {
  const dollars = Number(raw.trim().replace(/^\$/, ''))
  if (!raw.trim() || !Number.isFinite(dollars)) return undefined
  const micros = Math.round(dollars * 100) * 10_000
  return Math.min(AGENT_COST_LIMIT_MAX_MICROS, Math.max(AGENT_COST_LIMIT_MIN_MICROS, micros))
}

/** The enabled Agent cost limit from stored account preferences, if any. Accounts that never chose are enabled. */
export function agentCostLimitMicros(preferences: Record<string, unknown>): number | undefined {
  if (preferences.agentCostLimitEnabled === false) return undefined
  const raw = preferences.agentCostLimitMicros
  if (raw === undefined) return DEFAULT_AGENT_COST_LIMIT_MICROS
  if (
    typeof raw === 'number'
    && Number.isInteger(raw)
    && raw >= AGENT_COST_LIMIT_MIN_MICROS
    && raw <= AGENT_COST_LIMIT_MAX_MICROS
  ) {
    return raw
  }
  return undefined
}

function isCostLimitItem(value: unknown): value is CostLimitItem {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  if (item.type !== 'pulpo_cost_limit') return false
  if (typeof item.id !== 'string' || item.id.length === 0) return false
  if (item.status !== 'awaiting_confirmation' && item.status !== 'continued') return false
  if (typeof item.threshold_micros !== 'number' || !Number.isInteger(item.threshold_micros) || item.threshold_micros <= 0) return false
  if (typeof item.limit_micros !== 'number' || !Number.isInteger(item.limit_micros) || item.limit_micros <= 0) return false
  if (typeof item.cost_micros !== 'number' || !Number.isInteger(item.cost_micros) || item.cost_micros < 0) return false
  if (!isIsoDateTimeString(item.paused_at)) return false
  if (item.agent_turn !== undefined && (typeof item.agent_turn !== 'number' || !Number.isInteger(item.agent_turn) || item.agent_turn <= 0)) {
    return false
  }
  return true
}

/** Every cost limit pause in a response, one per limit reached. */
export function findCostLimitItems(output: readonly unknown[] | undefined): CostLimitItem[] {
  if (!output?.length) return []
  const items: CostLimitItem[] = []
  for (let i = 0; i < output.length; i += 1) {
    const item = output[i]
    if (isCostLimitItem(item)) items.push(item)
  }
  return items
}

/** The latest pause (highest limit), which is the one a running response may be waiting on. */
export function findCostLimitItem(output: readonly unknown[] | undefined): CostLimitItem | undefined {
  if (!output?.length) return undefined
  let latest: CostLimitItem | undefined
  for (let i = 0; i < output.length; i += 1) {
    const item = output[i]
    if (isCostLimitItem(item) && (!latest || item.limit_micros > latest.limit_micros)) {
      latest = item
    }
  }
  return latest
}

export type ToolUsageLimitErrorCode = 'insufficient_balance' | 'daily_spend_limit_reached'

export interface ToolUsageLimitFailure {
  tool: string
  code: ToolUsageLimitErrorCode
}

const BILLABLE_TOOL_NAMES = new Set(['generate_image', 'web_search', 'web_fetch'])

function toolUsageLimitErrorCode(item: Record<string, unknown>): ToolUsageLimitErrorCode | undefined {
  if (item.errorCode === 'insufficient_balance' || item.errorCode === 'daily_spend_limit_reached') {
    return item.errorCode
  }
  // Compatibility for responses saved before errorCode was persisted on pulpo_tool items.
  if (typeof item.tool !== 'string' || !BILLABLE_TOOL_NAMES.has(item.tool)) return undefined
  if (typeof item.output !== 'string') return undefined
  if (/daily usage limit/i.test(item.output)) return 'daily_spend_limit_reached'
  if (/insufficient balance/i.test(item.output)) return 'insufficient_balance'
  return undefined
}

/**
 * Returns the latest failed billable tool call that stopped because of insufficient balance
 * or the daily spend limit, unless a later call to the same tool succeeded in the same response.
 */
export function findToolUsageLimitFailure(output: readonly unknown[] | undefined): ToolUsageLimitFailure | undefined {
  if (!output?.length) return undefined
  const succeededTools = new Set<string>()
  for (let i = output.length - 1; i >= 0; i -= 1) {
    const raw = output[i]
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    if (item.type !== 'pulpo_tool' || typeof item.tool !== 'string') continue
    const failed = item.isError === true || item.status === 'failed'
    if (!failed) {
      if (item.status === 'completed') succeededTools.add(item.tool)
      continue
    }
    if (succeededTools.has(item.tool)) continue
    const code = toolUsageLimitErrorCode(item)
    if (code) return { tool: item.tool, code }
  }
  return undefined
}

type DeltaTarget = {
  item_id?: unknown
  itemId?: unknown
  output_index?: unknown
  outputIndex?: unknown
  content_index?: unknown
  contentIndex?: unknown
  agent_turn?: unknown
}

function sameDeltaTarget(left: DeltaTarget, right: DeltaTarget): boolean {
  return (left.item_id ?? left.itemId) === (right.item_id ?? right.itemId)
    && (left.output_index ?? left.outputIndex) === (right.output_index ?? right.outputIndex)
    && (left.content_index ?? left.contentIndex) === (right.content_index ?? right.contentIndex)
    && left.agent_turn === right.agent_turn
}

function targetItemIndex(output: Array<Record<string, unknown>>, payload: DeltaTarget, type: string): number {
  const itemId = typeof payload.item_id === 'string' ? payload.item_id
    : typeof payload.itemId === 'string' ? payload.itemId : undefined
  if (itemId) {
    // Scan backwards from the tail so active streaming items resolve in O(1).
    for (let index = output.length - 1; index >= 0; index -= 1) {
      if (output[index]?.id === itemId) return index
    }
    // A targeted delta for an unseen item starts a new item. Falling through to
    // the active-tail heuristic would temporarily append a new agent turn to
    // the preceding turn until the next authoritative snapshot arrives.
    return -1
  }
  const outputIndex = typeof payload.output_index === 'number' ? payload.output_index
    : typeof payload.outputIndex === 'number' ? payload.outputIndex : undefined
  if (outputIndex !== undefined && output[outputIndex]?.type === type) return outputIndex
  const agentTurn = typeof payload.agent_turn === 'number' ? payload.agent_turn : undefined
  const contentIndex = typeof payload.content_index === 'number' ? payload.content_index
    : typeof payload.contentIndex === 'number' ? payload.contentIndex : undefined
  if (agentTurn !== undefined && contentIndex !== undefined) {
    for (let index = output.length - 1; index >= 0; index -= 1) {
      const item = output[index]
      if (item?.type === type && item.agent_turn === agentTurn && item.agent_content_index === contentIndex) return index
    }
  }
  // Untargeted legacy/non-agent events always belong to the currently active tail item.
  for (let index = output.length - 1; index >= 0; index -= 1) {
    if (output[index]?.type === type && output[index]?.status === 'in_progress') return index
  }
  for (let index = output.length - 1; index >= 0; index -= 1) {
    if (output[index]?.type === type) return index
  }
  return -1
}

function appendOutputTextMut(
  output: Array<Record<string, unknown>>,
  delta: string,
  payload: DeltaTarget,
  owned?: Set<object>,
): void {
  const index = targetItemIndex(output, payload, 'message')
  let message: Record<string, unknown>
  if (index < 0) {
    const itemId = typeof payload.item_id === 'string' ? payload.item_id
      : typeof payload.itemId === 'string' ? payload.itemId : undefined
    message = { ...(itemId ? { id: itemId } : {}), type: 'message', role: 'assistant', status: 'in_progress', content: [] }
    owned?.add(message)
    owned?.add(message.content as object)
    output.push(message)
  } else {
    const existing = output[index]!
    if (owned?.has(existing)) {
      message = existing
    } else {
      message = { ...existing }
      owned?.add(message)
      output[index] = message
    }
  }
  let content: Array<Record<string, unknown>>
  if (Array.isArray(message.content)) {
    if (owned?.has(message.content)) {
      content = message.content as Array<Record<string, unknown>>
    } else {
      content = message.content.slice() as Array<Record<string, unknown>>
      owned?.add(content)
      message.content = content
    }
  } else {
    content = []
    owned?.add(content)
    message.content = content
  }
  const contentIndex = typeof payload.content_index === 'number' ? payload.content_index
    : typeof payload.contentIndex === 'number' ? payload.contentIndex : undefined
  const partIndex = contentIndex !== undefined && content[contentIndex]?.type === 'output_text'
    ? contentIndex
    : content.findIndex((item) => item.type === 'output_text')
  let part: Record<string, unknown>
  if (partIndex < 0) {
    part = { type: 'output_text', text: '' }
    owned?.add(part)
    content.push(part)
  } else {
    const existingPart = content[partIndex]!
    if (owned?.has(existingPart)) {
      part = existingPart
    } else {
      part = { ...existingPart }
      owned?.add(part)
      content[partIndex] = part
    }
  }
  part.text = `${typeof part.text === 'string' ? part.text : ''}${delta}`
}

function appendOutputText(output: unknown[], delta: string, payload: DeltaTarget): unknown[] {
  const copy = output.slice() as Array<Record<string, unknown>>
  appendOutputTextMut(copy, delta, payload)
  return copy
}

function appendReasoningMut(
  output: Array<Record<string, unknown>>,
  delta: string,
  payload: DeltaTarget,
  owned?: Set<object>,
): void {
  const index = targetItemIndex(output, payload, 'reasoning')
  let reasoning: Record<string, unknown>
  if (index < 0) {
    const itemId = typeof payload.item_id === 'string' ? payload.item_id
      : typeof payload.itemId === 'string' ? payload.itemId : undefined
    reasoning = { ...(itemId ? { id: itemId } : {}), type: 'reasoning', status: 'in_progress', summary: [] }
    owned?.add(reasoning)
    owned?.add(reasoning.summary as object)
    output.push(reasoning)
  } else {
    const existing = output[index]!
    if (owned?.has(existing)) {
      reasoning = existing
    } else {
      reasoning = { ...existing }
      owned?.add(reasoning)
      output[index] = reasoning
    }
  }
  let summary: Array<Record<string, unknown>>
  if (Array.isArray(reasoning.summary)) {
    if (owned?.has(reasoning.summary)) {
      summary = reasoning.summary as Array<Record<string, unknown>>
    } else {
      summary = reasoning.summary.slice() as Array<Record<string, unknown>>
      owned?.add(summary)
      reasoning.summary = summary
    }
  } else {
    summary = []
    owned?.add(summary)
    reasoning.summary = summary
  }
  const partIndex = summary.findIndex((item) => item.type === 'summary_text')
  let part: Record<string, unknown>
  if (partIndex < 0) {
    part = { type: 'summary_text', text: '' }
    owned?.add(part)
    summary.push(part)
  } else {
    const existingPart = summary[partIndex]!
    if (owned?.has(existingPart)) {
      part = existingPart
    } else {
      part = { ...existingPart }
      owned?.add(part)
      summary[partIndex] = part
    }
  }
  part.text = `${typeof part.text === 'string' ? part.text : ''}${delta}`
}

function appendReasoning(output: unknown[], delta: string, payload: DeltaTarget): unknown[] {
  const copy = output.slice() as Array<Record<string, unknown>>
  appendReasoningMut(copy, delta, payload)
  return copy
}

function findMatchingOutputIndex(
  output: readonly unknown[],
  match: (item: Record<string, unknown>) => boolean,
): number {
  for (let index = output.length - 1; index >= 0; index -= 1) {
    const item = output[index]
    if (item && typeof item === 'object' && match(item as Record<string, unknown>)) return index
  }
  return -1
}

function upsertOutputItemMut(
  output: unknown[],
  match: (item: Record<string, unknown>) => boolean,
  value: Record<string, unknown>,
  owned?: Set<object>,
): void {
  const index = findMatchingOutputIndex(output, match)
  if (index < 0) {
    // Do not mark `value` as owned because it may reference an immutable event payload.
    output.push(value)
  } else {
    const existing = output[index] as Record<string, unknown>
    if (owned?.has(existing)) {
      Object.assign(existing, value)
    } else {
      const merged = { ...existing, ...value }
      owned?.add(merged)
      output[index] = merged
    }
  }
}

function upsertOutputItem(
  output: unknown[],
  match: (item: Record<string, unknown>) => boolean,
  value: Record<string, unknown>,
): unknown[] {
  const copy = output.slice()
  upsertOutputItemMut(copy, match, value)
  return copy
}

function resolveAgentEventUpsert(event: ResponseEvent): {
  match: (item: Record<string, unknown>) => boolean
  value: Record<string, unknown>
} | null {
  if (!event.type.startsWith('pulpo.')) return null
  const payload = event.payload as Record<string, unknown>
  if (event.type === 'pulpo.recall.completed' && typeof payload.id === 'string') {
    return { match: (item) => item.type === 'pulpo_recall' && item.id === payload.id, value: payload }
  }
  if (event.type.startsWith('pulpo.agent.workspace.')) {
    return { match: (item) => item.type === 'pulpo_workspace', value: payload }
  }
  if (event.type === 'pulpo.compaction.updated' && typeof payload.id === 'string') {
    return { match: (item) => item.id === payload.id, value: payload }
  }
  if (event.type === 'pulpo.agent.cost_limit' && typeof payload.id === 'string') {
    return { match: (item) => item.type === 'pulpo_cost_limit' && item.id === payload.id, value: payload }
  }
  if (event.type === 'pulpo.agent.files_permission' && typeof payload.id === 'string') {
    return { match: (item) => item.type === 'pulpo_files_permission' && item.id === payload.id, value: payload }
  }
  if (event.type === 'pulpo.agent.phone_confirmation' && typeof payload.id === 'string') {
    return { match: (item) => item.type === 'pulpo_phone_confirmation' && item.id === payload.id, value: payload }
  }
  if (event.type === 'pulpo.agent.files.changed') {
    return { match: (item) => item.type === 'pulpo_file_changes', value: payload }
  }
  if (event.type === 'pulpo.agent.computer.changed') {
    return { match: (item) => item.type === 'pulpo_computer_changes', value: payload }
  }
  if (event.type === 'pulpo.agent.attachment.created' && typeof payload.attachment_id === 'string') {
    return { match: (item) => item.type === 'pulpo_attachment' && item.attachment_id === payload.attachment_id, value: payload }
  }
  if (event.type === 'pulpo.agent.reasoning.completed' && typeof payload.id === 'string') {
    return {
      match: (item) => item.id === payload.id,
      value: {
        ...payload,
        type: 'reasoning',
        status: 'completed',
      },
    }
  }
  if (!event.type.startsWith('pulpo.agent.tool.') || typeof payload.id !== 'string') return null
  if (event.type === 'pulpo.agent.tool.delta') {
    return {
      match: (item) => item.id === payload.id,
      value: {
        id: payload.id,
        type: 'pulpo_tool',
        output: typeof payload.delta === 'string' ? payload.delta : '',
        status: 'running',
      },
    }
  }
  if (event.type === 'pulpo.agent.tool.completed') {
    return {
      match: (item) => item.id === payload.id,
      value: {
        ...payload,
        type: 'pulpo_tool',
        status: payload.isError ? 'failed' : 'completed',
      },
    }
  }
  return { match: (item) => item.id === payload.id, value: payload }
}

function applyAgentEventOutput(output: unknown[], event: ResponseEvent): unknown[] {
  const upsert = resolveAgentEventUpsert(event)
  return upsert ? upsertOutputItem(output, upsert.match, upsert.value) : output
}

export function applyResponseEventToSnapshot(snapshot: ResponseSnapshot, event: ResponseEvent): ResponseSnapshot {
  if (event.sequence <= snapshot.sequence) return snapshot
  const payload = event.payload as DeltaTarget & { delta?: unknown }
  let output = snapshot.output
  if (event.type === 'response.output_text.delta') {
    const delta = typeof payload.delta === 'string' ? payload.delta : ''
    if (delta) output = appendOutputText(output, delta, payload)
  } else if (event.type === 'response.reasoning_summary_text.delta') {
    const delta = typeof payload.delta === 'string' ? payload.delta : ''
    if (delta) output = appendReasoning(output, delta, payload)
  } else {
    output = applyAgentEventOutput(output, event)
  }
  return {
    ...snapshot,
    status: snapshot.status === 'queued' ? 'in_progress' : snapshot.status,
    sequence: event.sequence,
    output,
    requestReceivedAt: snapshot.requestReceivedAt ?? event.requestReceivedAt,
    firstReplyTextAt: snapshot.firstReplyTextAt ?? event.firstReplyTextAt
      ?? (eventHasAssistantReplyText(event.type, event.payload) ? event.emittedAt : undefined),
    updatedAt: event.emittedAt,
  }
}

/**
 * Batch-applies a sequence of response events to `snapshot` with at most one shallow copy of
 * `output` and one clone per touched output item. Concatenates consecutive text/reasoning deltas
 * once and coalesces consecutive `pulpo.agent.tool.delta` updates per tool id, producing results
 * identical to sequential `applyResponseEventToSnapshot`.
 */
export function applyResponseEventsToSnapshot(
  snapshot: ResponseSnapshot,
  events: readonly ResponseEvent[],
): ResponseSnapshot {
  if (events.length === 0) return snapshot
  if (events.length === 1) return applyResponseEventToSnapshot(snapshot, events[0]!)

  let status = snapshot.status
  let sequence = snapshot.sequence
  let requestReceivedAt = snapshot.requestReceivedAt
  let firstReplyTextAt = snapshot.firstReplyTextAt
  let updatedAt = snapshot.updatedAt
  let appliedAny = false

  let draftOutput: Array<Record<string, unknown>> | null = null
  let owned: Set<object> | undefined
  const ensureDraftOutput = (): Array<Record<string, unknown>> => {
    if (!draftOutput) {
      draftOutput = snapshot.output.slice() as Array<Record<string, unknown>>
      owned = new Set<object>()
    }
    return draftOutput
  }

  const recordMetadata = (event: ResponseEvent) => {
    appliedAny = true
    if (status === 'queued') status = 'in_progress'
    sequence = event.sequence
    requestReceivedAt = requestReceivedAt ?? event.requestReceivedAt
    firstReplyTextAt = firstReplyTextAt ?? event.firstReplyTextAt
      ?? (eventHasAssistantReplyText(event.type, event.payload) ? event.emittedAt : undefined)
    updatedAt = event.emittedAt
  }

  for (let i = 0; i < events.length;) {
    const event = events[i]!
    if (event.sequence <= sequence) {
      i += 1
      continue
    }

    if (event.type === 'response.output_text.delta' || event.type === 'response.reasoning_summary_text.delta') {
      const eventType = event.type
      const firstPayload = event.payload as DeltaTarget & { delta?: unknown }
      let singleDelta = typeof firstPayload.delta === 'string' ? firstPayload.delta : ''
      let chunks: string[] | undefined
      recordMetadata(event)

      let j = i + 1
      while (j < events.length) {
        const next = events[j]!
        if (next.sequence <= sequence) {
          j += 1
          continue
        }
        if (next.type !== eventType) break
        const nextPayload = next.payload as DeltaTarget & { delta?: unknown }
        if (!sameDeltaTarget(firstPayload, nextPayload)) break
        recordMetadata(next)
        const nextDelta = typeof nextPayload.delta === 'string' ? nextPayload.delta : ''
        if (nextDelta) {
          if (chunks) {
            chunks.push(nextDelta)
          } else if (singleDelta) {
            chunks = [singleDelta, nextDelta]
          } else {
            singleDelta = nextDelta
          }
        }
        j += 1
      }

      const combined = chunks ? chunks.join('') : singleDelta
      if (combined) {
        const out = ensureDraftOutput()
        if (eventType === 'response.output_text.delta') appendOutputTextMut(out, combined, firstPayload, owned)
        else appendReasoningMut(out, combined, firstPayload, owned)
      }
      i = j
      continue
    }

    if (event.type === 'pulpo.agent.tool.delta') {
      const firstPayload = event.payload as Record<string, unknown>
      if (typeof firstPayload.id === 'string') {
        const toolId = firstPayload.id
        let latest = event
        recordMetadata(event)
        let j = i + 1
        while (j < events.length) {
          const next = events[j]!
          if (next.sequence <= sequence) {
            j += 1
            continue
          }
          if (next.type !== 'pulpo.agent.tool.delta') break
          if ((next.payload as Record<string, unknown>).id !== toolId) break
          recordMetadata(next)
          latest = next
          j += 1
        }
        const upsert = resolveAgentEventUpsert(latest)
        if (upsert) upsertOutputItemMut(ensureDraftOutput(), upsert.match, upsert.value, owned)
        i = j
        continue
      }
    }

    recordMetadata(event)
    const upsert = resolveAgentEventUpsert(event)
    if (upsert) upsertOutputItemMut(ensureDraftOutput(), upsert.match, upsert.value, owned)
    i += 1
  }

  if (!appliedAny) return snapshot
  return {
    ...snapshot,
    status,
    sequence,
    output: draftOutput ?? snapshot.output,
    requestReceivedAt,
    firstReplyTextAt,
    updatedAt,
  }
}

export function mergeResponseSnapshots(current: ResponseSnapshot, incoming: ResponseSnapshot): ResponseSnapshot {
  if (incoming.sequence < current.sequence) return current

  let winner: ResponseSnapshot
  let keepCurrentOutput = false

  if (incoming.sequence === current.sequence) {
    const currentTerminal = current.status !== 'queued' && current.status !== 'in_progress'
    const incomingTerminal = incoming.status !== 'queued' && incoming.status !== 'in_progress'
    if (currentTerminal && !incomingTerminal) {
      winner = current
    } else if (incomingTerminal && !currentTerminal) {
      winner = incoming
      keepCurrentOutput = incoming.output.length === 0 && current.output.length > 0
    } else if (incoming.updatedAt < current.updatedAt) {
      winner = current
    } else if (incoming.updatedAt === current.updatedAt) {
      winner = current.output.length === 0 && incoming.output.length > 0 ? incoming : current
      // An active-only history read can have the terminal clock but omit
      // the error and usage. A full replay can supply them even with no text.
      if (currentTerminal && current.status === incoming.status) {
        const other = winner === current ? incoming : current
        const error = winner.error ?? other.error
        const usage = winner.usage ?? other.usage
        if (error !== winner.error || usage !== winner.usage) winner = { ...winner, error, usage }
      }
    } else {
      winner = incoming
      keepCurrentOutput = incoming.output.length === 0 && current.output.length > 0
    }
  } else {
    winner = incoming
    const incomingIsActive = incoming.status === 'queued' || incoming.status === 'in_progress'
    keepCurrentOutput = incomingIsActive && incoming.output.length === 0 && current.output.length > 0
  }

  const requestReceivedAt = current.requestReceivedAt ?? incoming.requestReceivedAt
  const firstReplyTextAt = current.firstReplyTextAt ?? incoming.firstReplyTextAt
  const needsTiming = winner.requestReceivedAt !== requestReceivedAt || winner.firstReplyTextAt !== firstReplyTextAt
  if (!needsTiming && !keepCurrentOutput) return winner
  return {
    ...winner,
    ...(needsTiming ? { requestReceivedAt, firstReplyTextAt } : {}),
    ...(keepCurrentOutput ? { output: current.output } : {}),
  }
}

/** Fits a title within the API limit without splitting a surrogate pair. */
export function truncateChatTitle(title: string): string {
  return title.trim().slice(0, CHAT_TITLE_MAX_LENGTH).replace(/[\uD800-\uDBFF]$/, '').trimEnd()
}

/**
 * Whether a failed or stopped response recorded agent-loop progress (tool calls, attachments,
 * or mid-run compaction) worth continuing from where it left off instead of starting over.
 */
export function canContinueAgentOutput(input: {
  status: string | undefined
  output: readonly unknown[] | undefined
}): boolean {
  if (input.status !== 'failed' && input.status !== 'cancelled') return false
  if (!input.output?.length) return false
  return input.output.some((raw) => {
    if (!raw || typeof raw !== 'object') return false
    const item = raw as { type?: unknown; phase?: unknown; status?: unknown }
    if (item.type === 'pulpo_tool' || item.type === 'pulpo_attachment') return true
    return item.type === 'pulpo_compaction' && item.phase === 'agent_mid_run' && item.status === 'completed'
  })
}

/**
 * Copies the completed timeline items from a failed/stopped agent response so a continuation
 * starts with the prior work already visible and without stale pause/decision prompts.
 */
export function seedContinuedAgentOutput(output: readonly unknown[] | undefined): unknown[] {
  if (!output?.length) return []
  const seeded: unknown[] = []
  for (const raw of output) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const type = item.type
    if (type === 'pulpo_file_changes' || type === 'pulpo_computer_changes') continue
    if (type === 'pulpo_workspace') {
      if (item.state === 'ready') seeded.push({ ...item })
      continue
    }
    if (type === 'pulpo_compaction') {
      if (item.status === 'completed') seeded.push({ ...item })
      continue
    }
    if (type === 'pulpo_cost_limit') {
      seeded.push(item.status === 'awaiting_confirmation' ? { ...item, status: 'continued' } : { ...item })
      continue
    }
    if (type === 'pulpo_files_permission' || type === 'pulpo_phone_confirmation') {
      seeded.push(item.status === 'awaiting_decision' ? { ...item, status: 'expired' } : { ...item })
      continue
    }
    if (type === 'reasoning' || type === 'message') {
      seeded.push({ ...item, status: 'completed' })
      continue
    }
    seeded.push({ ...item })
  }
  return seeded
}
