import { ASSISTANT_AWAIT_REPLY_TOOL, filesPermissionItemSchema, phoneConfirmationItemSchema, type CompactionItem, type CostLimitItem, type FilesPermissionItem, type PhoneConfirmationItem, type RecallItem, type ToolImagePreview } from '@pulpo/contracts'
import { recalledChatLabel } from './recall-label'

/**
 * Tool calls that aren't work to show, like the assistant's signal to listen for a reply. Chat
 * leaves them out of the activity disclosure entirely.
 */
const HIDDEN_TOOLS: ReadonlySet<string> = new Set([ASSISTANT_AWAIT_REPLY_TOOL])

export function isHiddenToolActivity(name?: string): boolean {
  return name !== undefined && HIDDEN_TOOLS.has(name)
}

export type ToolItem = {
  type: 'pulpo_tool'
  id?: string
  tool?: string
  status?: string
  arguments?: unknown
  output?: string
  imagePreview?: ToolImagePreview
  isError?: boolean
  errorCode?: string
  startedAt?: string
  durationMs?: number
}

export type WorkspaceItem = {
  type: 'pulpo_workspace'
  state?: string
  position?: number
  error?: string
  startedAt?: string
  durationMs?: number
  continueWithoutAgentAvailableAt?: string
  /** A full-access run from the desktop app: the user's computer is the workspace. */
  computer?: boolean
}

export type TimelineStep =
  | { kind: 'reasoning'; text: string; active: boolean; durationMs?: number }
  | { kind: 'tool'; tool: ToolItem }
  | { kind: 'workspace'; workspace: WorkspaceItem }
  | { kind: 'compaction'; compaction: CompactionItem }
  | { kind: 'recall'; recall: RecallItem }
  | { kind: 'cost_limit'; costLimit: CostLimitItem }
  | { kind: 'files_permission'; filesPermission: FilesPermissionItem }
  | { kind: 'phone_confirmation'; phoneConfirmation: PhoneConfirmationItem }
  | { kind: 'message'; text: string }

export type TimelineSegment =
  | { kind: 'activity'; steps: TimelineStep[]; active: boolean }
  | { kind: 'text'; text: string }

/**
 * Resolve an activity's visible state from its position in the response.
 * Item statuses can remain in progress until the next snapshot, but visible
 * assistant text is an authoritative boundary for all preceding activity.
 */
export function timelineActivityIsActive(
  timeline: TimelineSegment[],
  index: number,
  responseStreaming: boolean,
): boolean {
  const segment = timeline[index]
  if (segment?.kind !== 'activity') return false
  const following = timeline.slice(index + 1)
  if (following.some((entry) => entry.kind === 'text' && Boolean(entry.text.trim()))) return false
  const isLastActivity = !following.some((entry) => entry.kind === 'activity')
  return segment.active || (responseStreaming && isLastActivity)
}

export function completedActivityLabel(steps: TimelineStep[], durationMs?: number): string {
  const recall = steps.find((step) => step.kind === 'recall')
  const hasReasoning = steps.some((step) => step.kind === 'reasoning' && Boolean(step.text))
  const worked = steps.some((step) => step.kind === 'tool' || step.kind === 'workspace')
  if (recall?.kind === 'recall' && !hasReasoning && !worked) {
    return recalledChatLabel(recall.recall.sources.length)
  }
  const resolvedDurationMs = durationMs ?? activityDurationMs(steps)
  const seconds = resolvedDurationMs === undefined ? null : Math.max(0, Math.round(resolvedDurationMs / 1000))
  return `${worked ? 'Worked' : 'Thought'}${seconds === null ? '' : ` for ${seconds}s`}`
}

type LegacyMessageTimelineInput = {
  reasoning: string | undefined
  text: string
  streaming: boolean
  showReasoning: boolean
  reasoningDurationMs?: number
}

/** The step of a run that uses the user's computer, which the phone can only name, or null for a cloud workspace. */
export function computerWorkspaceLabel(workspace: WorkspaceItem): string | null {
  if (!workspace.computer) return null
  if (workspace.state === 'provisioning') return 'Connecting to your computer…'
  if (workspace.state === 'expired' || workspace.state === 'unavailable') return "Your computer isn't connected"
  return 'Using your computer'
}

/**
 * Whether a reply worked on a cloud workspace's screen with the app tools, so its owner may open
 * that screen. A run on the user's own computer uses the same tools but has no screen to show here.
 */
export function usedWorkspaceScreen(output: readonly unknown[] | undefined): boolean {
  if (!output?.length) return false
  const workspace = output.find((item): item is WorkspaceItem => (item as { type?: unknown } | null)?.type === 'pulpo_workspace')
  if (!workspace || workspace.computer) return false
  return output.some((item) => {
    const tool = item as Partial<ToolItem> | null
    return tool?.type === 'pulpo_tool' && typeof tool.tool === 'string' && tool.tool.startsWith('app_')
  })
}

/** Whether an activity block shows app tool steps, which is where the reply offers its screen. */
export function activityUsesApps(steps: readonly TimelineStep[]): boolean {
  return steps.some((step) => step.kind === 'tool' && Boolean(step.tool.tool?.startsWith('app_')))
}

export function workspaceIsActive(state?: string): boolean {
  return state === 'waiting' || state === 'provisioning'
}

/**
 * Build the compatibility timeline used by cached messages that predate raw
 * output items. `undefined` means the provider never emitted reasoning; an
 * empty string means a reasoning item exists but has not emitted text yet.
 */
export function buildLegacyMessageTimeline({
  reasoning,
  text,
  streaming,
  showReasoning,
  reasoningDurationMs,
}: LegacyMessageTimelineInput): TimelineSegment[] {
  const segments: TimelineSegment[] = []
  if (showReasoning && reasoning?.trim()) {
    segments.push({
      kind: 'activity',
      active: streaming && !text,
      steps: [{
        kind: 'reasoning',
        text: reasoning,
        active: streaming && !text,
        durationMs: reasoningDurationMs,
      }],
    })
  }
  if (text) segments.push({ kind: 'text', text })
  return segments
}

function textFromParts(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value.map((part) => {
    const entry = part as { text?: string; content?: string; refusal?: string }
    return typeof part === 'string' ? part : entry.text ?? entry.content ?? entry.refusal ?? ''
  }).join('')
}

function activityHasContent(steps: TimelineStep[]): boolean {
  return steps.some((step) => step.kind !== 'reasoning' || Boolean(step.text) || step.active)
}

function insertWorkspace(steps: TimelineStep[], workspace: WorkspaceItem): TimelineStep[] {
  if (steps.some((step) => step.kind === 'workspace')) return steps
  const entry: TimelineStep = { kind: 'workspace', workspace }
  const firstTool = steps.findIndex((step) => step.kind === 'tool')
  return firstTool < 0 ? [entry, ...steps] : [...steps.slice(0, firstTool), entry, ...steps.slice(firstTool)]
}

/** Preserve the server's reasoning/tool/message order so agent turns render like web. */
export function buildMessageTimeline(output: unknown[], showReasoning: boolean): TimelineSegment[] {
  const segments: TimelineSegment[] = []
  let activity: Extract<TimelineSegment, { kind: 'activity' }> | null = null
  const workspace = output.find((item): item is WorkspaceItem => (item as { type?: string }).type === 'pulpo_workspace')

  const flush = () => {
    if (!activity) return
    if (activityHasContent(activity.steps)) segments.push(activity)
    activity = null
  }

  for (const item of output) {
    const value = item as Record<string, unknown>
    if (value.type === 'pulpo_workspace') continue
    if (value.type === 'pulpo_recall') {
      activity ??= { kind: 'activity', steps: [], active: false }
      activity.steps.push({ kind: 'recall', recall: item as RecallItem })
      continue
    }
    if (value.type === 'pulpo_cost_limit') {
      activity ??= { kind: 'activity', steps: [], active: false }
      activity.steps.push({ kind: 'cost_limit', costLimit: item as CostLimitItem })
      continue
    }
    if (value.type === 'pulpo_files_permission') {
      const parsed = filesPermissionItemSchema.safeParse(item)
      if (!parsed.success) continue
      activity ??= { kind: 'activity', steps: [], active: false }
      activity.steps.push({ kind: 'files_permission', filesPermission: parsed.data })
      continue
    }
    if (value.type === 'pulpo_phone_confirmation') {
      const parsed = phoneConfirmationItemSchema.safeParse(item)
      if (!parsed.success) continue
      activity ??= { kind: 'activity', steps: [], active: false }
      activity.steps.push({ kind: 'phone_confirmation', phoneConfirmation: parsed.data })
      continue
    }
    if (value.type === 'pulpo_compaction') {
      flush()
      const compaction = item as CompactionItem
      segments.push({
        kind: 'activity',
        steps: [{ kind: 'compaction', compaction }],
        active: compaction.status === 'in_progress',
      })
      continue
    }
    if (value.type === 'reasoning') {
      const text = textFromParts(value.summary)
      const active = value.status === 'in_progress'
      if (text.trim()) {
        activity ??= { kind: 'activity', steps: [], active: false }
        activity.steps.push({
          kind: 'reasoning', text, active,
          durationMs: typeof value.durationMs === 'number' ? value.durationMs : undefined,
        })
        if (active) activity.active = true
      }
      continue
    }
    if (value.type === 'pulpo_tool') {
      const tool = item as ToolItem
      if (isHiddenToolActivity(tool.tool)) continue
      activity ??= { kind: 'activity', steps: [], active: false }
      activity.steps.push({ kind: 'tool', tool })
      if (tool.status === 'running') activity.active = true
      continue
    }
    if (value.type === 'message') {
      const text = textFromParts(value.content)
      if (!text.trim()) continue
      flush()
      segments.push({ kind: 'text', text })
    }
  }
  flush()

  if (workspace) {
    const target = segments.find((segment): segment is Extract<TimelineSegment, { kind: 'activity' }> =>
      segment.kind === 'activity' && segment.steps.some((step) => step.kind === 'tool'))
      ?? segments.find((segment): segment is Extract<TimelineSegment, { kind: 'activity' }> => segment.kind === 'activity')
    if (target) {
      target.steps = insertWorkspace(target.steps, workspace)
      if (workspaceIsActive(workspace.state)) target.active = true
    } else {
      segments.unshift({ kind: 'activity', steps: [{ kind: 'workspace', workspace }], active: workspaceIsActive(workspace.state) })
    }
  }
  // The preference controls the entire work disclosure, including workspace-only activity.
  return showReasoning ? segments : segments.filter((segment) => segment.kind === 'text')
}

export function activityDurationMs(steps: TimelineStep[]): number | undefined {
  const durations = steps.flatMap((step) => {
    if (step.kind === 'recall' || step.kind === 'cost_limit' || step.kind === 'files_permission' || step.kind === 'phone_confirmation' || step.kind === 'message') return []
    if (step.kind === 'reasoning') return step.durationMs === undefined ? [] : [step.durationMs]
    const duration = step.kind === 'tool'
      ? step.tool.durationMs
      : step.kind === 'workspace'
        ? step.workspace.durationMs
        : step.compaction.duration_ms
    return duration === undefined ? [] : [duration]
  })
  return durations.length ? durations.reduce((sum, value) => sum + value, 0) : undefined
}

/**
 * What a Files permission request shows once it is not waiting on the user: `live` is whether the
 * reply is still waiting for this answer (in progress, before the request expires).
 */
export function filesPermissionLabel(item: FilesPermissionItem, live: boolean): string {
  switch (item.status) {
    case 'allowed': return 'Allowed to look through your Files in this chat'
    case 'always_allowed': return 'Allowed to look through your Files'
    case 'denied': return 'Not allowed to look through your Files'
    case 'expired': return 'Didn’t get an answer about your Files'
    case 'awaiting_decision': return live ? 'Waiting for your answer about Files' : 'Didn’t get an answer about your Files'
  }
}

/** The request a reply is waiting on, while the user can still answer it. */
export function pendingFilesPermission(output: readonly unknown[] | undefined, inProgress: boolean, now = Date.now()): FilesPermissionItem | undefined {
  if (!inProgress || !output?.length) return undefined
  for (let i = output.length - 1; i >= 0; i -= 1) {
    const item = output[i]
    if ((item as { type?: unknown } | null)?.type !== 'pulpo_files_permission') continue
    const parsed = filesPermissionItemSchema.safeParse(item)
    if (parsed.success && parsed.data.status === 'awaiting_decision' && Date.parse(parsed.data.expires_at) > now) return parsed.data
  }
  return undefined
}

/** Where a Files permission request wanted to look, as its prompt names it. */
export function filesPermissionPlace(item: Pick<FilesPermissionItem, 'path'>): string {
  const path = item.path.replace(/^\/+|\/+$/g, '')
  return path ? `“${path}”` : 'My files'
}

/** Whether a reply is still waiting on this phone tool confirmation (in progress, before it expires). */
export function phoneConfirmationIsLive(item: PhoneConfirmationItem, active: boolean, now = Date.now()): boolean {
  return active && item.status === 'awaiting_decision' && Date.parse(item.expires_at) > now
}

/** The phone tool confirmation a work block is waiting on, while the reply can still take an answer. */
export function waitingPhoneConfirmation(steps: readonly TimelineStep[], active: boolean, now = Date.now()): PhoneConfirmationItem | undefined {
  const step = steps.findLast((candidate) => candidate.kind === 'phone_confirmation' && phoneConfirmationIsLive(candidate.phoneConfirmation, active, now))
  return step?.kind === 'phone_confirmation' ? step.phoneConfirmation : undefined
}

/**
 * What a phone tool confirmation shows in its work block: `live` is whether the reply is still
 * waiting for this answer. The item's title names the action, like “Set an alarm”.
 */
export function phoneConfirmationLabel(item: PhoneConfirmationItem, live: boolean): string {
  const action = item.title.charAt(0).toLowerCase() + item.title.slice(1)
  switch (item.status) {
    case 'allowed': return `Allowed to ${action}`
    case 'denied': return `Not allowed to ${action}`
    case 'expired': return `Didn’t get an answer to “${item.title}”`
    case 'awaiting_decision': return live ? `Waiting for your OK to ${action}` : `Didn’t get an answer to “${item.title}”`
  }
}

/** The phone tool confirmation a reply is waiting on, while the user can still answer it. */
export function pendingPhoneConfirmation(output: readonly unknown[] | undefined, inProgress: boolean, now = Date.now()): PhoneConfirmationItem | undefined {
  if (!inProgress || !output?.length) return undefined
  for (let i = output.length - 1; i >= 0; i -= 1) {
    const item = output[i]
    if ((item as { type?: unknown } | null)?.type !== 'pulpo_phone_confirmation') continue
    const parsed = phoneConfirmationItemSchema.safeParse(item)
    if (parsed.success && phoneConfirmationIsLive(parsed.data, true, now)) return parsed.data
  }
  return undefined
}

/**
 * The latest request of `type` a running reply shows a prompt for: one waiting for an answer, or
 * one that went unanswered, which stays in place as expired. An answered request shows none.
 */
function promptedRequest<T extends { status: string }>(
  output: readonly unknown[] | undefined,
  inProgress: boolean,
  type: string,
  parse: (item: unknown) => { success: true; data: T } | { success: false },
): T | undefined {
  if (!inProgress || !output?.length) return undefined
  for (let i = output.length - 1; i >= 0; i -= 1) {
    const item = output[i]
    if ((item as { type?: unknown } | null)?.type !== type) continue
    const parsed = parse(item)
    if (!parsed.success) continue
    return parsed.data.status === 'awaiting_decision' || parsed.data.status === 'expired' ? parsed.data : undefined
  }
  return undefined
}

/** The Files permission request a running reply keeps a prompt for, expired ones included. */
export function promptedFilesPermission(output: readonly unknown[] | undefined, inProgress: boolean): FilesPermissionItem | undefined {
  return promptedRequest(output, inProgress, 'pulpo_files_permission', (item) => filesPermissionItemSchema.safeParse(item))
}

/** The phone tool confirmation a running reply keeps a prompt for, expired ones included. */
export function promptedPhoneConfirmation(output: readonly unknown[] | undefined, inProgress: boolean): PhoneConfirmationItem | undefined {
  return promptedRequest(output, inProgress, 'pulpo_phone_confirmation', (item) => phoneConfirmationItemSchema.safeParse(item))
}

/** How long a prompt can still be answered, like “Expires in 4:32”. */
export function promptExpiryLabel(remainingMs: number): string {
  const total = Math.max(0, Math.ceil(remainingMs / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return hours ? `Expires in ${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `Expires in ${minutes}:${seconds}`
}
