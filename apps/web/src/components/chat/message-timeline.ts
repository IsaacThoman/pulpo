import type { CompactionItem, CostLimitItem, FilesPermissionItem, RecallItem, ToolImagePreview } from '@pulpo/contracts'
import { ui } from '@/i18n/ui'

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
  /** A full-access run: the user's computer is the workspace, so there is no queue or cloud pod. */
  computer?: boolean
}

export type ReasoningStep = {
  kind: 'reasoning'
  text: string
  active: boolean
  durationMs?: number
}

export type ToolStep = {
  kind: 'tool'
  tool: ToolItem
}

export type WorkspaceStep = {
  kind: 'workspace'
  workspace: WorkspaceItem
}

export type CompactionStep = {
  kind: 'compaction'
  compaction: CompactionItem
}

export type RecallStep = {
  kind: 'recall'
  recall: RecallItem
}

export type CostLimitStep = {
  kind: 'cost_limit'
  costLimit: CostLimitItem
}

export type MessageStep = {
  kind: 'message'
  text: string
}

export type FilesPermissionStep = {
  kind: 'files_permission'
  permission: FilesPermissionItem
}

export type ActivityStep = ReasoningStep | ToolStep | WorkspaceStep | CompactionStep | RecallStep | CostLimitStep | FilesPermissionStep | MessageStep

export type ActivitySegment = {
  kind: 'activity'
  steps: ActivityStep[]
  active: boolean
}

export type TextSegment = {
  kind: 'text'
  text: string
}

export type TimelineSegment = ActivitySegment | TextSegment

export function workspaceIsActive(state?: string) {
  return state === 'waiting' || state === 'provisioning'
}

export function workspaceIsQuiet(state?: string) {
  return state === 'ready' || state === 'running'
}

export function workspaceIsFailed(state?: string) {
  return state === 'expired' || state === 'unavailable'
}

/**
 * The workspace step's label. A full-access run names the user's computer: "this computer" in the
 * desktop app that can lend one (`thisComputer`), "your computer" anywhere else, such as a browser.
 */
export function workspaceLabel(item: WorkspaceItem, thisComputer = false): string {
  if (item.computer) {
    if (item.state === 'provisioning') return thisComputer ? ui("Connecting to this computer…") : ui("Connecting to your computer…")
    if (workspaceIsFailed(item.state)) return thisComputer ? ui("This computer isn't connected") : ui("Your computer isn't connected")
    return thisComputer ? ui("Using this computer") : ui("Using your computer")
  }
  if (item.state === 'waiting') {
    return typeof item.position === 'number'
      ? ui('Waiting for workspace · queue #{{position}}', { position: item.position })
      : ui('Waiting for workspace')
  }
  if (item.state === 'provisioning') return ui("Starting workspace…")
  if (item.state === 'continuing_without_agent') return ui("Continuing without agent tools")
  if (item.state === 'expired') return ui('Workspace expired')
  if (item.state === 'unavailable') return ui('Workspace unavailable')
  if (workspaceIsQuiet(item.state)) return ui("Started workspace")
  return ui("Workspace")
}

function reasoningFromItem(item: unknown): string {
  const typed = item as { summary?: unknown[] }
  if (!Array.isArray(typed.summary)) return ''
  return typed.summary.map((part) => {
    const entry = part as { text?: string; content?: string }
    return entry.text ?? entry.content ?? ''
  }).join('')
}

function messageTextFromItem(item: unknown): string {
  const typed = item as { content?: unknown }
  if (typeof typed.content === 'string') return typed.content
  if (!Array.isArray(typed.content)) return ''
  return typed.content.map((part) => {
    const entry = part as { text?: string; content?: string }
    return entry.text ?? entry.content ?? ''
  }).join('')
}

function activityHasContent(steps: ActivityStep[]): boolean {
  return steps.some((step) => {
    if (step.kind === 'reasoning') return Boolean(step.text)
    return true
  })
}

function insertWorkspaceStep(steps: ActivityStep[], workspace: WorkspaceItem): ActivityStep[] {
  if (steps.some((step) => step.kind === 'workspace')) return steps
  const step: WorkspaceStep = { kind: 'workspace', workspace }
  const firstTool = steps.findIndex((entry) => entry.kind === 'tool')
  if (firstTool === -1) return [step, ...steps]
  return [...steps.slice(0, firstTool), step, ...steps.slice(firstTool)]
}

/**
 * Groups consecutive reasoning and tools into activity blocks while preserving visible
 * assistant messages as text segments. Provider-generated empty text parts are ignored,
 * so they cannot create artificial boundaries between work phases.
 */
export function buildTimeline(outputItems: unknown[], showReasoning: boolean): TimelineSegment[] {
  const segments: TimelineSegment[] = []
  let activity: ActivitySegment | null = null
  const workspace = outputItems.find(
    (item): item is WorkspaceItem => (item as { type?: string }).type === 'pulpo_workspace',
  )

  const flushActivity = () => {
    if (!activity) return
    if (activityHasContent(activity.steps)) {
      segments.push(activity)
    }
    activity = null
  }

  for (const item of outputItems) {
    const type = (item as { type?: string }).type
    if (type === 'pulpo_workspace') continue
    if (type === 'pulpo_recall') {
      if (!activity) activity = { kind: 'activity', steps: [], active: false }
      activity.steps.push({ kind: 'recall', recall: item as RecallItem })
      continue
    }
    if (type === 'pulpo_cost_limit') {
      if (!activity) activity = { kind: 'activity', steps: [], active: false }
      activity.steps.push({ kind: 'cost_limit', costLimit: item as CostLimitItem })
      continue
    }
    if (type === 'pulpo_files_permission') {
      if (!activity) activity = { kind: 'activity', steps: [], active: false }
      activity.steps.push({ kind: 'files_permission', permission: item as FilesPermissionItem })
      continue
    }
    if (type === 'pulpo_compaction') {
      flushActivity()
      const compaction = item as CompactionItem
      segments.push({
        kind: 'activity',
        steps: [{ kind: 'compaction', compaction }],
        active: compaction.status === 'in_progress',
      })
      continue
    }
    if (type === 'reasoning') {
      if (!activity) activity = { kind: 'activity', steps: [], active: false }
      const text = reasoningFromItem(item)
      if (text || (item as { status?: string }).status === 'in_progress') {
        activity.steps.push({
          kind: 'reasoning',
          text,
          active: (item as { status?: string }).status === 'in_progress',
          durationMs: typeof (item as { durationMs?: unknown }).durationMs === 'number'
            ? (item as { durationMs: number }).durationMs
            : undefined,
        })
      }
      if ((item as { status?: string }).status === 'in_progress') activity.active = true
      continue
    }
    if (type === 'pulpo_tool') {
      if (!activity) activity = { kind: 'activity', steps: [], active: false }
      const tool = item as ToolItem
      activity.steps.push({ kind: 'tool', tool })
      if (tool.status === 'running') activity.active = true
      continue
    }
    if (type === 'message') {
      const text = messageTextFromItem(item)
      if (!text.trim()) continue
      flushActivity()
      segments.push({ kind: 'text', text })
    }
  }
  flushActivity()

  if (workspace) {
    const toolActivity = segments.find(
      (segment): segment is ActivitySegment =>
        segment.kind === 'activity' && segment.steps.some((step) => step.kind === 'tool'),
    )
    const target = toolActivity
      ?? segments.find((segment): segment is ActivitySegment => segment.kind === 'activity')
    if (target) {
      target.steps = insertWorkspaceStep(target.steps, workspace)
      if (workspaceIsActive(workspace.state)) target.active = true
    } else {
      segments.unshift({
        kind: 'activity',
        steps: [{ kind: 'workspace', workspace }],
        active: workspaceIsActive(workspace.state),
      })
    }
  }

  // The preference controls the entire work disclosure, including workspace-only activity.
  return showReasoning ? segments : segments.filter((segment) => segment.kind === 'text')
}
