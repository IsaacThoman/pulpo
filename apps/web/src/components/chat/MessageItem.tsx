import { WebSources } from './web-sources'
import { stripCalculatorBlocks } from '@pulpo/client-core/calculator'
import { useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import { SpeechButton } from '@/features/speech/SpeechButton'
import { SpeechPlayer } from '@/features/speech/SpeechPlayer'
import { ActionButton } from './ActionButton'
import { ReportMessageButton } from './ReportMessageButton'
import { speechPlayback } from '@/features/speech/state'
import { ToolImagePreview } from './ToolImagePreview'
import { collapseIntermediateReplies, collapsedWorkDurationMs, initialActivityTiming } from '@pulpo/client-core'
import { lazy, memo, Suspense, useEffect, useId, useMemo, useState } from 'react'
import { SignupPromoChatAction } from '@/components/billing/SignupPromoChatAction'
import { useTranslation } from '@/i18n/useAppTranslation'
import {
  AlertTriangle,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Pencil,
  RefreshCw,
  Server,
  Trash2,
  Wrench,
  Laptop,
  Loader2,
  XCircle,
  Minimize2,
  History,
  ExternalLink,
  Pause,
  StepForward,
} from 'lucide-react'
import { canContinueAgentOutput, responseWebSources, findCostLimitItem, findFilesPermissionItems, findToolUsageLimitFailure, splitFileReferences, workspaceContinueWithoutAgentAvailableAtMs, type CompactionItem, type CostLimitItem, type RecallItem } from '@pulpo/contracts'
import { FilesPermissionIcon, FilesPermissionPrompt, FilesPermissionStepRow } from './FilesPermissionPrompt'
import { filesPermissionStepLabel, useFilesPermissionPending } from './files-permission'
import type { Chat, Message } from '@/lib/types'
import { hasMultipleBranches } from '@/lib/message-branches'
import { getCatalogModel } from '@/stores/catalog'
import { formatCost, formatDuration, formatNumber, formatSecondsLabel, timeAgo } from '@/lib/format'
import { useChat, wasStoppedByUser } from '@/stores/chat'
import { canInsertIntoComposer, insertIntoComposer, subscribeComposerInsert } from './composer-focus'
import { selectAvailableChatIds } from '@/lib/chat-availability'
import { useSettings } from '@/stores/settings'
import { useAuth } from '@/stores/auth'
import { useUploadOutbox } from '@/stores/upload-outbox'
import { Markdown } from './Markdown'
import { MessageAttachmentList } from './AttachmentImage'
import { activityDurationMs } from './activity-timing'
import { canSubmitMessageEdit } from './message-edit'
import {
  buildTimeline,
  workspaceIsActive,
  workspaceIsFailed,
  workspaceLabel,
  type ActivitySegment,
  type ActivityStep,
  type MessageStep,
  type ReasoningStep,
  type TimelineSegment,
  type ToolItem,
  type WorkspaceItem,
  type WorkspaceStep,
} from './message-timeline'
import { ModelIcon } from '@/components/ModelIcon'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'
import { writeClipboardText } from '@/lib/clipboard'
import { ui, activeLocale } from '@/i18n/ui'
import { appToolSummary, isAppTool, isShellTool, toolActivityPresentation } from './tool-activity-presentation'
import { UsageCostBreakdown } from '@/components/usage/UsageCostBreakdown'
import { FileReferenceCard } from '@/features/files/FileReferenceCard'
import { fileChangesItem } from '@/features/files/file-changes'
import { computerChangesItem, hasComputerBridge } from '@/features/computer/changes/bridge'
import { OpenScreenButton } from '@/features/workspace-screen/OpenScreenButton'
import { useWorkspaceScreenOffered } from '@/features/workspace-screen/offered'

const FileChangesBar = lazy(() => import('@/features/files/FileChangesBar').then((module) => ({ default: module.FileChangesBar })))
const ComputerChangesBar = lazy(() => import('@/features/computer/changes/ComputerChangesBar').then((module) => ({ default: module.ComputerChangesBar })))

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  return (
    <ActionButton
      label={t('common.copy')}
      onClick={() => {
        void writeClipboardText(text).then((success) => {
          if (!success) return
          setCopied(true)
          setTimeout(() => setCopied(false), 1200)
        })
      }}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </ActionButton>
  )
}

function BranchControls({
  chatId,
  branch,
  disabled = false,
}: {
  chatId: string
  branch?: Message['branch']
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const activateBranch = useChat((state) => state.activateBranch)
  if (!branch || branch.ids.length < 2) return null

  const activate = (index: number) => {
    const responseId = branch.ids[index]
    if (responseId) activateBranch(chatId, responseId)
  }

  return (
    <div className="flex items-center gap-0.5 text-xs text-muted-foreground">
      <ActionButton
        label={t('chat.previousBranch')}
        onClick={() => activate(branch.index - 1)}
        disabled={disabled || branch.index === 0}
      >
        <ChevronLeft className="size-3.5" />
      </ActionButton>
      <span className="min-w-8 text-center tabular-nums">
        {branch.index + 1} / {branch.ids.length}
      </span>
      <ActionButton
        label={t('chat.nextBranch')}
        onClick={() => activate(branch.index + 1)}
        disabled={disabled || branch.index === branch.ids.length - 1}
      >
        <ChevronRight className="size-3.5" />
      </ActionButton>
    </div>
  )
}

function toolSummary(tool: ToolItem): string {
  const args = tool.arguments
  if (!args || typeof args !== 'object') return tool.tool ?? 'tool'
  const record = args as Record<string, unknown>
  const app = appToolSummary(tool.tool, args)
  if (app) return app
  const path = typeof record.path === 'string' ? record.path : undefined
  const command = typeof record.command === 'string' ? record.command : undefined
  const pattern = typeof record.pattern === 'string' ? record.pattern : undefined
  const query = typeof record.query === 'string' ? record.query : undefined
  if (isShellTool(tool.tool) && command) {
    const oneLine = command.replace(/\s+/g, ' ').trim()
    return oneLine.length > 72 ? `${oneLine.slice(0, 72)}…` : oneLine
  }
  if (path) return path
  if (pattern) return pattern
  if (query) return query
  return tool.tool ?? 'tool'
}

function useElapsedMs(startTs: number, active: boolean, finalMs?: number) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(id)
  }, [active, startTs])
  if (finalMs !== undefined) return finalMs
  if (!active) return 0
  return Math.max(0, now - startTs)
}

function stepSecondsLabel(ms?: number): string | null {
  if (ms === undefined || ms < 0) return null
  const seconds = Math.max(0, Math.round(ms / 1000))
  return `${seconds}s`
}

function StepDuration({ ms, live }: { ms?: number; live?: boolean }) {
  const label = stepSecondsLabel(ms)
  if (!label && !live) return null
  return (
    <span className="shrink-0 tabular-nums text-[11px] text-muted-foreground/70">
      {live && !label ? '…' : label}
    </span>
  )
}

/** Leaf timer so live step durations tick at 1 Hz without re-rendering their parent row or MessageItem. */
function LiveDuration({ startTs, live, finalMs }: { startTs: number; live: boolean; finalMs?: number }) {
  const elapsedMs = useElapsedMs(startTs, live && startTs > 0 && finalMs === undefined, finalMs)
  return <StepDuration ms={live ? (startTs > 0 || finalMs !== undefined ? elapsedMs : undefined) : finalMs} live={live} />
}

/** Isolates speech playback subscription to a derived boolean for a single message action bar. */
function MessageActionBar({ messageKey, className, children }: { messageKey: string; className: string; children: React.ReactNode }) {
  const speechActive = useSyncExternalStore(
    speechPlayback.subscribe,
    () => speechPlayback.getSnapshot().key === messageKey,
    () => speechPlayback.getSnapshot().key === messageKey,
  )
  return (
    <div className={cn(className, speechActive ? 'opacity-100' : 'opacity-0')}>
      {children}
    </div>
  )
}

function ActivityToolRow({ tool }: { tool: ToolItem }) {
  const [open, setOpen] = useState(false)
  const Icon = toolActivityPresentation(tool.tool, tool.arguments).icon
  const running = tool.status === 'running'
  const failed = tool.status === 'failed' || tool.isError
  const hasBody = tool.arguments !== undefined || Boolean(tool.output) || Boolean(tool.imagePreview)
  const startTs = tool.startedAt ? Date.parse(tool.startedAt) : 0

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="min-w-0">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-1.5 rounded-md py-0.5 text-left text-[12px] text-muted-foreground hover:text-foreground">
        {running ? (
          <Loader2 className="size-3 shrink-0 animate-spin" />
        ) : failed ? (
          <XCircle className="size-3 shrink-0 text-destructive" />
        ) : (
          <Icon className="size-3 shrink-0" />
        )}
        <span className="shrink-0 font-medium text-foreground/80">{tool.tool ?? ui("tool")}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] opacity-80">{toolSummary(tool)}</span>
        <LiveDuration startTs={startTs} live={running} finalMs={tool.durationMs} />
        {hasBody && (
          <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
        )}
      </CollapsibleTrigger>
      {hasBody && (
        <CollapsibleContent>
          <div className="mt-1 space-y-1.5 pl-4">
            <ToolImagePreview preview={tool.imagePreview} expanded={open} />
            {tool.arguments !== undefined && (
              <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-4 text-muted-foreground/90">
                {typeof tool.arguments === 'string'
                  ? tool.arguments
                  : JSON.stringify(tool.arguments, null, 2)}
              </pre>
            )}
            {tool.output && (
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted/40 px-2 py-1.5 font-mono text-[11px] leading-4 text-muted-foreground">
                {tool.output}
              </pre>
            )}
          </div>
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}

function costLimitStepLabel(item: CostLimitItem, live: boolean): string {
  const limit = formatCost(item.limit_micros / 1_000_000)
  if (item.status === 'continued') return ui("Continued past your {{limit}} cost limit", { limit })
  return live
    ? ui("Paused at {{cost}}, over your {{limit}} cost limit", { cost: formatCost(item.cost_micros / 1_000_000), limit })
    : ui("Stopped at your {{limit}} cost limit", { limit })
}

function CostLimitStepRow({ item, live }: { item: CostLimitItem; live: boolean }) {
  const Icon = item.status === 'continued' ? StepForward : Pause
  return (
    <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
      <Icon className="size-3 shrink-0" />
      <span className="min-w-0 flex-1">{costLimitStepLabel(item, live)}</span>
    </div>
  )
}

/** Continue/Cancel actions for a paused response; the label is shown here only when no work summary carries it. */
function CostLimitPrompt({
  item,
  showLabel,
  onStop,
  onContinue,
}: {
  item: CostLimitItem
  showLabel: boolean
  onStop: () => void
  onContinue: () => Promise<void>
}) {
  const [pending, setPending] = useState(false)
  return (
    <div className="space-y-1.5">
      {showLabel && (
        <div role="status" className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Pause className="size-3.5 shrink-0" />
          <span className="min-w-0">{costLimitStepLabel(item, true)}</span>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onStop}> {ui("Cancel generation")} </Button>
        <Button
          size="sm"
          disabled={pending}
          onClick={() => {
            setPending(true)
            void onContinue().catch(() => setPending(false))
          }}
        >
          {pending ? ui("Continuing…") : ui("Continue")}
        </Button>
      </div>
    </div>
  )
}

/** The request while it can still be answered. */
function PendingFilesPermission({ responseId, item }: { responseId: string; item: Parameters<typeof FilesPermissionPrompt>[0]['item'] }) {
  const pending = useFilesPermissionPending(item, true)
  return pending ? <FilesPermissionPrompt responseId={responseId} item={item} /> : null
}

function compactionTokensLabel(item: CompactionItem): string | null {
  if (typeof item.estimated_tokens !== 'number' || typeof item.tokens_after !== 'number') return null
  return ui("Context: {{before}} → {{after}} tokens", { before: formatNumber(item.estimated_tokens), after: formatNumber(item.tokens_after) })
}

function CompactionStepRow({ item }: { item: CompactionItem }) {
  const [open, setOpen] = useState(false)
  const active = item.status === 'in_progress'
  const failed = item.status === 'failed'
  // Items are never parsed, so schema defaults do not apply to stored or streamed output.
  const retained = item.retained_turns ?? []
  const tokens = compactionTokensLabel(item)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="min-w-0">
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-1.5 rounded-md py-0.5 text-left text-[12px] text-muted-foreground hover:text-foreground">
        {active ? <Loader2 className="size-3 shrink-0 animate-spin" /> : failed ? <XCircle className="size-3 shrink-0 text-destructive" /> : <Minimize2 className="size-3 shrink-0" />}
        <span className="min-w-0 flex-1 truncate font-medium text-foreground/80">{active ? ui("Compacting context…") : failed ? ui("Context compaction failed") : ui("Compacted context")}</span>
        <StepDuration ms={active ? undefined : item.duration_ms} live={active} />
        <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-2 space-y-3 pl-4 text-xs">
          {item.error ? <p className="text-destructive">{item.error}</p> : null}
          {tokens ? <p className="tabular-nums text-muted-foreground">{tokens}</p> : null}
          {item.summary ? <div><div className="mb-1 font-medium text-foreground/80">{ui("Compacted summary")}</div><Markdown content={item.summary} /></div> : null}
          {retained.length ? (
            <div>
              <div className="mb-1 font-medium text-foreground/80">{ui("Kept verbatim")}</div>
              <div className="space-y-1.5">
                {retained.map((entry, index) => (
                  <div key={`${entry.role}:${index}`} className="rounded-md bg-muted/40 px-2 py-1.5">
                    <div className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{entry.role}</div>
                    <pre className="whitespace-pre-wrap break-words font-sans text-[12px] leading-5">{entry.content}</pre>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function WorkspaceStepRow({ workspace }: { workspace: WorkspaceItem }) {
  const WorkspaceIcon = workspace.computer ? Laptop : Server
  const busy = workspaceIsActive(workspace.state)
  const failed = workspaceIsFailed(workspace.state)
  const startTs = workspace.startedAt ? Date.parse(workspace.startedAt) : 0

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
        {busy ? (
          <Loader2 className="size-3 shrink-0 animate-spin" />
        ) : failed ? (
          <XCircle className="size-3 shrink-0 text-destructive" />
        ) : (
          <WorkspaceIcon className="size-3 shrink-0" />
        )}
        <span className="min-w-0 flex-1">{workspaceLabel(workspace, hasComputerBridge())}</span>
        <LiveDuration startTs={startTs} live={busy} finalMs={workspace.durationMs} />
      </div>
      {workspace.error && (
        <div className="text-[12px] leading-5 text-destructive">{workspace.error}</div>
      )}
    </div>
  )
}

function ReasoningStepRow({ step }: { step: ReasoningStep }) {
  return (
    <div className="space-y-0.5">
      <div className="flex items-start gap-1.5">
        <div className="min-w-0 flex-1 text-[13px] leading-5 text-muted-foreground [&_p]:my-1 [&_p]:leading-5">
          {step.text ? (
            <Markdown content={step.text} streaming={step.active} />
          ) : step.active ? (
            ui("Thinking…")
          ) : (
            ''
          )}
        </div>
        {!step.active && step.durationMs !== undefined ? (
          <StepDuration ms={step.durationMs} />
        ) : null}
      </div>
    </div>
  )
}

function MessageStepRow({ step }: { step: MessageStep }) {
  return (
    <div className="min-w-0 text-[13px] leading-5 text-foreground/80 [&_p]:my-1 [&_p]:leading-5">
      <Markdown content={step.text} streaming={false} />
    </div>
  )
}

function recallDate(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(activeLocale(), { dateStyle: 'medium' }).format(date)
}

function RecallStepRow({
  item,
  onOpenChat,
}: {
  item: RecallItem
  onOpenChat: (chatId: string) => void
}) {
  const availableChatIds = useChat(selectAvailableChatIds)
  const canDraft = useSyncExternalStore(subscribeComposerInsert, canInsertIntoComposer, () => false)
  return (
    <div className="space-y-2">
      {item.sources.map((source) => {
        const available = availableChatIds === null || availableChatIds.has(source.chat_id)
        return (
          <div key={`${source.chat_id}:${source.response_id}`} className="rounded-md bg-muted/40 px-2.5 py-2 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-medium text-foreground/90">{source.title}</div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">{ui('Updated {{date}}', { date: recallDate(source.updated_at) })}</div>
              </div>
              {available ? (
                <button
                  type="button"
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                  aria-label={ui('Open source chat')}
                  onClick={() => onOpenChat(source.chat_id)}
                >
                  {ui('Open')}
                  <ExternalLink className="size-3" />
                </button>
              ) : (
                <span className="shrink-0 text-[11px] text-muted-foreground/70">{ui('Source unavailable')}</span>
              )}
            </div>
            <p className="mt-1.5 whitespace-pre-wrap break-words leading-5 text-muted-foreground">{source.excerpt}</p>
          </div>
        )
      })}
      {canDraft && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <button type="button" className="cursor-pointer hover:text-foreground hover:underline"
            onClick={() => insertIntoComposer(ui('Please reconsider your answer using this correction to the recalled context') + ' — ')}>
            {ui('Draft a correction')}
          </button>
          <button type="button" className="cursor-pointer hover:text-foreground hover:underline"
            onClick={() => insertIntoComposer(ui('Please answer again using only this conversation and ignoring recalled chats.'))}>
            {ui('Ask to ignore recalled chats')}
          </button>
        </div>
      )}
    </div>
  )
}

function ActivityBlock({
  steps,
  active,
  showDuration,
  durationMs,
  initialWork,
  messageId,
  onStop,
  onContinue,
  capacityPending,
  onOpenChat,
  screenChatId,
}: {
  steps: ActivityStep[]
  active: boolean
  showDuration: boolean
  durationMs?: number
  initialWork?: boolean
  messageId: string
  onStop: (id: string) => void
  onContinue: (id: string) => void
  capacityPending: boolean
  onOpenChat: (chatId: string) => void
  /** The agent used the cloud workspace's screen here, so it can be opened from beside the label. */
  screenChatId?: string
}) {
  const workspace = steps.find((step): step is WorkspaceStep => step.kind === 'workspace')?.workspace
  const compaction = steps.find((step) => step.kind === 'compaction')?.compaction
  const recall = steps.find((step) => step.kind === 'recall')?.recall
  const tools = steps.flatMap((step) => (step.kind === 'tool' ? [step.tool] : []))
  const lastStep = steps.at(-1)
  const pausedCostLimit = active && lastStep?.kind === 'cost_limit' && lastStep.costLimit.status === 'awaiting_confirmation'
    ? lastStep.costLimit
    : undefined
  const waitingPermission = active && lastStep?.kind === 'files_permission' && lastStep.permission.status === 'awaiting_decision'
    ? lastStep.permission
    : undefined
  const permissionPending = useFilesPermissionPending(waitingPermission, active)
  const hasReasoning = steps.some((step) => step.kind === 'reasoning' && step.text)
  const hasMessages = steps.some((step) => step.kind === 'message')
  const workspaceBusy = workspaceIsActive(workspace?.state)
  const workspaceFailed = workspaceIsFailed(workspace?.state)
  // A computer is never queued for, so its run has no "Continue without agent".
  const isWaiting = workspace?.state === 'waiting' && !workspace.computer
  const WorkspaceIcon = workspace?.computer ? Laptop : Server
  const thisComputer = hasComputerBridge()
  const workspaceActionsAvailableAt = workspace ? workspaceContinueWithoutAgentAvailableAtMs(workspace) : undefined
  const [showWorkspaceActions, setShowWorkspaceActions] = useState(() => (
    isWaiting && workspaceActionsAvailableAt !== undefined && Date.now() >= workspaceActionsAvailableAt
  ))
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!isWaiting || workspaceActionsAvailableAt === undefined) {
      setShowWorkspaceActions(false)
      return
    }
    const remainingMs = workspaceActionsAvailableAt - Date.now()
    if (remainingMs <= 0) {
      setShowWorkspaceActions(true)
      return
    }
    setShowWorkspaceActions(false)
    const timer = window.setTimeout(() => setShowWorkspaceActions(true), remainingMs)
    return () => window.clearTimeout(timer)
  }, [isWaiting, workspaceActionsAvailableAt])

  const needsWorkspaceActions = isWaiting && showWorkspaceActions
  const hasTools = tools.length > 0
  const hasWorkspace = Boolean(workspace)
  const hasOtherActivity = hasReasoning || hasTools || hasWorkspace || hasMessages
  const runningTool = tools.find((tool) => tool.status === 'running')

  const label = (() => {
    if (initialWork !== undefined && !active && durationMs !== undefined && !workspaceFailed && compaction?.status !== 'failed') {
      return ui(initialWork ? 'Worked for {{duration}}' : 'Thought for {{duration}}', { duration: formatSecondsLabel(durationMs) })
    }
    if (compaction?.status === 'in_progress') return ui("Compacting context…")
    if (compaction?.status === 'failed') return ui("Context compaction failed")
    if (compaction) return ui("Compacted context")
    if (workspace && workspaceBusy) return workspaceLabel(workspace, thisComputer)
    if (workspaceFailed && workspace) return workspaceLabel(workspace, thisComputer)
    if (workspace?.state === 'continuing_without_agent' && !hasTools && !hasReasoning && !active) {
      return workspaceLabel(workspace, thisComputer)
    }
    if (pausedCostLimit) return costLimitStepLabel(pausedCostLimit, true)
    if (waitingPermission && permissionPending) return filesPermissionStepLabel(waitingPermission, true)
    if (runningTool) return toolActivityPresentation(runningTool.tool, runningTool.arguments).label
    if (active && hasTools) return ui("Working…")
    if (active) return ui("Thinking…")
    if (recall && !hasOtherActivity) {
      const count = recall.sources.length
      return count === 1
        ? ui('Recalled from {{count}} chat', { count })
        : ui('Recalled from {{count}} chats', { count })
    }
    if (showDuration && durationMs !== undefined) {
      const duration = formatSecondsLabel(durationMs)
      return hasTools || hasWorkspace
        ? ui('Worked for {{duration}}', { duration })
        : ui('Thought for {{duration}}', { duration })
    }
    return hasTools || hasWorkspace ? ui('Worked') : ui('Thought')
  })()

  const triggerIcon = (() => {
    if (compaction?.status === 'in_progress') return <Loader2 className="size-3.5 shrink-0 animate-spin" />
    if (compaction?.status === 'failed') return <XCircle className="size-3.5 shrink-0 text-destructive" />
    if (compaction) return <Minimize2 className="size-3.5 shrink-0" />
    if (workspace && workspaceBusy) {
      return <WorkspaceIcon className="size-3.5 shrink-0 animate-pulse" />
    }
    if (workspaceFailed) return <XCircle className="size-3.5 shrink-0 text-destructive" />
    if (pausedCostLimit) return <Pause className="size-3.5 shrink-0" />
    if (waitingPermission && permissionPending) return <FilesPermissionIcon item={waitingPermission} pending className="size-3.5 shrink-0" />
    if (runningTool) {
      const Icon = toolActivityPresentation(runningTool.tool, runningTool.arguments).icon
      return <Icon className="size-3.5 shrink-0 animate-pulse" />
    }
    if (active && hasTools) return <Wrench className="size-3.5 shrink-0 animate-pulse" />
    if (active) return <Brain className="size-3.5 shrink-0 animate-pulse" />
    if (recall && !hasOtherActivity) return <History className="size-3.5 shrink-0" />
    if (hasTools) return <Wrench className="size-3.5 shrink-0" />
    if (hasWorkspace && !hasReasoning) return <WorkspaceIcon className="size-3.5 shrink-0" />
    return <Brain className="size-3.5 shrink-0" />
  })()

  if (steps.length === 0) return durationMs === undefined ? null : (
    <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
      <Brain className="size-3.5 shrink-0" />{label}
    </div>
  )
  if (compaction && steps.length === 1 && initialWork === undefined) return <CompactionStepRow item={compaction} />

  return (
    <div className="space-y-1.5">
      <Collapsible open={open} onOpenChange={setOpen} className="min-w-0">
        <div className="flex min-w-0 items-center gap-3">
          <CollapsibleTrigger className="flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
            {triggerIcon}
            <span className="min-w-0 truncate">{label}</span>
            {recall && hasOtherActivity && <History aria-label={ui('Recalled chats')} className="size-3.5 shrink-0" />}
            <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
          </CollapsibleTrigger>
          {screenChatId && <OpenScreenButton chatId={screenChatId} />}
        </div>
        <CollapsibleContent>
          <div className="mt-1 space-y-1.5 border-l-2 border-muted py-0.5 pl-2.5">
            {steps.map((step, index) => {
              if (step.kind === 'reasoning') {
                return <ReasoningStepRow key={`reasoning:${index}`} step={step} />
              }
              if (step.kind === 'message') {
                return <MessageStepRow key={`message:${index}`} step={step} />
              }
              if (step.kind === 'workspace') {
                return <WorkspaceStepRow key={`workspace:${index}`} workspace={step.workspace} />
              }
              if (step.kind === 'compaction') {
                return <CompactionStepRow key={step.compaction.id} item={step.compaction} />
              }
              if (step.kind === 'recall') {
                return <RecallStepRow key={step.recall.id} item={step.recall} onOpenChat={onOpenChat} />
              }
              if (step.kind === 'cost_limit') {
                return <CostLimitStepRow key={step.costLimit.id} item={step.costLimit} live={active} />
              }
              if (step.kind === 'files_permission') {
                return <FilesPermissionStepRow key={step.permission.id} item={step.permission} live={active} />
              }
              return (
                <ActivityToolRow
                  key={step.tool.id ?? `tool:${index}`}
                  tool={step.tool}
                />
              )
            })}
            {active && steps.length === 0 ? (
              <div className="text-[13px] leading-5 text-muted-foreground">{ui("Thinking…")}</div>
            ) : null}
          </div>
        </CollapsibleContent>
      </Collapsible>
      {needsWorkspaceActions && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => onStop(messageId)}> {ui("Cancel generation")} </Button>
          <Button size="sm" disabled={capacityPending} onClick={() => onContinue(messageId)}>
            {capacityPending ? ui("Continuing…") : ui("Continue without agent")}
          </Button>
        </div>
      )}
    </div>
  )
}

const ignoreUserMessageEdit = () => undefined
const ignoreOpenChat = () => undefined

export const MessageItem = memo(function MessageItem({
  chat,
  message,
  streaming,
  onRegenerate,
  onContinue,
  onEditUserMessage = ignoreUserMessageEdit,
  composerEditActive = false,
  onOpenChat = ignoreOpenChat,
  editDrafts,
}: {
  chat: Pick<Chat, 'id' | 'expired' | 'modelId'>
  message: Message
  streaming: boolean
  onRegenerate: (messageId: string) => void
  onContinue?: (messageId: string) => void
  onEditUserMessage?: (message: Message) => void
  composerEditActive?: boolean
  onOpenChat?: (chatId: string) => void
  editDrafts?: Map<string, string>
}) {
  const { t } = useTranslation()
  const editAssistantMessage = useChat((state) => state.editAssistantMessage)
  const deleteMessage = useChat((state) => state.deleteMessage)
  const stopStreaming = useChat((state) => state.stopStreaming)
  const continueWithoutAgent = useChat((state) => state.continueWithoutAgent)
  const continuePastCostLimit = useChat((state) => state.continuePastCostLimit)
  const continueResponse = useChat((state) => state.continueResponse)
  const returnSubmissionToComposer = useUploadOutbox((state) => state.returnSubmissionToComposer)
  const showReasoning = useSettings((s) => s.showReasoning)
  const showResponseCost = useSettings((s) => s.showResponseCost)
  const filesEnabled = useAuth((s) => s.filesEnabled)
  const billingEnabled = useAuth((s) => s.billingEnabled)
  const screenOffered = useWorkspaceScreenOffered()
  const insufficientBalance = /insufficient balance/i.test(message.error ?? '')
  const canContinue = Boolean(
    !chat.expired
    && !streaming
    && (message.canContinue ?? canContinueAgentOutput({ status: message.status, output: message.outputItems })),
  )
  const handleContinue = () => {
    speechPlayback.stop()
    if (onContinue) onContinue(message.id)
    else continueResponse(chat.id, message.id)
  }
  const [editing, setEditing] = useState(() => editDrafts?.has(message.id) ?? false)
  const [draft, setDraft] = useState(() => editDrafts?.get(message.id) ?? message.content)
  useEffect(() => {
    if (editing) editDrafts?.set(message.id, draft)
    else editDrafts?.delete(message.id)
  }, [editDrafts, message.id, editing, draft])
  const [capacityActionPending, setCapacityActionPending] = useState(false)
  const headingId = useId()
  // Only a reply that fails while open here interrupts a screen reader; older errors are read in place.
  const [streamedHere, setStreamedHere] = useState(streaming)
  if (streaming && !streamedHere) setStreamedHere(true)
  const [streamingFallbackDurationMs, setStreamingFallbackDurationMs] = useState<number>()
  const webSources = useMemo(() => responseWebSources(message.outputItems), [message.outputItems])
  const plainContent = useMemo(
    () => (message.role === 'assistant' ? stripCalculatorBlocks(message.content) : ''),
    [message.content, message.role],
  )
  const responseTimeline = useMemo(() => {
    if (message.role !== 'assistant') return [] as TimelineSegment[]
    const items = message.outputItems ?? []
    if (items.length > 0) return buildTimeline(items, showReasoning)
    const segments: TimelineSegment[] = []
    if (showReasoning && message.reasoning !== undefined && (message.reasoning || streaming)) {
      segments.push({
        kind: 'activity',
        steps: message.reasoning || streaming
          ? [{
              kind: 'reasoning',
              text: message.reasoning || '',
              active: streaming && !message.content,
            }]
          : [],
        active: streaming && !message.content,
      })
    }
    if (message.content) segments.push({ kind: 'text', text: message.content })
    return segments
  }, [message.role, message.outputItems, showReasoning, message.reasoning, message.content, streaming])
  // Interim replies stay inline while streaming, then fold into the work before the final reply.
  const timeline: TimelineSegment[] = useMemo(
    () => streaming ? responseTimeline : collapseIntermediateReplies(responseTimeline),
    [responseTimeline, streaming],
  )
  const collapsedWork = timeline !== responseTimeline ? timeline[0] : undefined
  const responseStartTs = message.requestReceivedAt ? Date.parse(message.requestReceivedAt) : message.timestamp
  const initialActivity = initialActivityTiming(timeline)
  const initialDurationMs = collapsedWork?.kind === 'activity'
    ? collapsedWorkDurationMs(collapsedWork.steps, {
        requestReceivedAt: message.requestReceivedAt,
        initialDurationMs: message.initialResponseDurationMs,
      })
    : message.initialResponseDurationMs
  const activitySegments = timeline.filter((segment): segment is ActivitySegment => segment.kind === 'activity')
  const lastActivityTimelineIndex = timeline.reduce(
    (lastIndex, segment, index) => segment.kind === 'activity' ? index : lastIndex,
    -1,
  )
  const lastActivitySegment = timeline[lastActivityTimelineIndex]
  const hasTextAfterLastActivity = timeline
    .slice(lastActivityTimelineIndex + 1)
    .some((segment) => segment.kind === 'text')
  const activityFinishedDuringStream = streaming
    && activitySegments.length === 1
    && lastActivitySegment?.kind === 'activity'
    && hasTextAfterLastActivity

  useEffect(() => {
    if (!streaming) return
    if (!activityFinishedDuringStream) {
      setStreamingFallbackDurationMs(undefined)
      return
    }
    setStreamingFallbackDurationMs((duration) => (
      duration ?? Math.max(0, Date.now() - message.timestamp)
    ))
  }, [activityFinishedDuringStream, message.timestamp, streaming])

  const submitEdit = () => {
    const content = draft.trim()
    if (!canSubmitMessageEdit({
      role: message.role,
      draft,
      originalContent: message.content,
      hasAttachments: false,
    })) return
    setEditing(false)
    editAssistantMessage(chat.id, message.id, content)
  }
  const handleEditKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submitEdit()
    }
  }

  if (message.role === 'user') {
    const pendingDelivery = message.deliveryStatus === 'uploading' && Boolean(message.pendingSubmissionId)
    // Files items mentioned in the message show with its attachments; the text is what was typed.
    const { text: messageText, references } = splitFileReferences(message.content)
    return (
      <article aria-labelledby={headingId} className="group flex min-w-0 max-w-full flex-col items-end gap-1">
        <h2 id={headingId} className="sr-only">{ui('You said')}</h2>
        <div className={cn(
          'min-w-0 max-w-[85%] text-[15px] leading-7 [overflow-wrap:anywhere]',
          messageText
            ? 'rounded-[1.25rem] border border-foreground/[0.04] bg-message px-4 py-2.5 shadow-sm'
            : 'w-full',
        )}>
          {message.attachments && message.attachments.length > 0 && (
            <div className={cn(messageText || references.length ? 'mb-2' : undefined)}>
              <MessageAttachmentList attachments={message.attachments} />
            </div>
          )}
          {references.length > 0 && (
            <div role="list" aria-label={ui("Mentioned from Files")} className={cn('flex max-w-full flex-wrap justify-end gap-2', messageText && 'mb-2')}>
              {references.map((reference) => (
                <div key={reference.id} role="listitem" className="max-w-full">
                  <FileReferenceCard reference={reference} variant="message" />
                </div>
              ))}
            </div>
          )}
          {messageText ? <Markdown content={messageText} breaks /> : null}
        </div>
        <div className="flex items-center gap-1">
            <MessageActionBar
              messageKey={`${chat.id}:${message.id}`}
              className="flex items-center gap-0.5 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
            >
              {messageText ? <><CopyButton text={messageText} /><SpeechButton messageKey={`${chat.id}:${message.id}`} text={messageText} /></> : null}
              {!chat.expired && (
                <>
                  <ActionButton
                    label={pendingDelivery ? t('chat.editPending') : t('chat.edit')}
                    onClick={() => {
                      if (pendingDelivery && message.pendingSubmissionId) {
                        returnSubmissionToComposer(message.pendingSubmissionId)
                        return
                      }
                      speechPlayback.stop()
                      onEditUserMessage(message)
                    }}
                    disabled={composerEditActive}
                  >
                    <Pencil className="size-3.5" />
                  </ActionButton>
                  {!pendingDelivery && (
                    <ActionButton label={t('chat.deleteMessage')} onClick={() => { if (confirm(t('chat.deleteMessageConfirm'))) deleteMessage(chat.id, message.id) }}>
                      <Trash2 className="size-3.5" />
                    </ActionButton>
                  )}
                </>
              )}
            </MessageActionBar>
            {!chat.expired && !pendingDelivery && <BranchControls chatId={chat.id} branch={message.branch} disabled={composerEditActive} />}
          </div>
          {messageText ? <SpeechPlayer messageKey={`${chat.id}:${message.id}`} /> : null}
        </article>
    )
  }

  const model = getCatalogModel(message.modelId ?? chat.modelId)
  const outputItems = message.outputItems ?? []
  const otherItems = outputItems.filter((item) => {
    const type = (item as { type?: string }).type
    return type && !['message', 'reasoning', 'pulpo_tool', 'pulpo_workspace', 'pulpo_attachment', 'pulpo_compaction', 'pulpo_recall', 'pulpo_cost_limit', 'pulpo_files_permission', 'pulpo_file_changes', 'pulpo_computer_changes'].includes(type)
  })
  const costLimit = findCostLimitItem(outputItems)
  const toolUsageLimit = !message.error ? findToolUsageLimitFailure(outputItems) : undefined
  const computerChanges = computerChangesItem(outputItems)
  const filesPermission = findFilesPermissionItems(outputItems).findLast((item) => item.status === 'awaiting_decision')
  const lastActivityIndex = activitySegments.length - 1
  // A reply that used the app tools in a cloud workspace (not on the user's own computer) offers its
  // screen beside the last activity that used it, while it runs and after.
  const cloudWorkspace = outputItems.some((item) => (item as WorkspaceItem).type === 'pulpo_workspace' && !(item as WorkspaceItem).computer)
  const screenTimelineIndex = screenOffered && cloudWorkspace
    ? timeline.findLastIndex((segment) => segment.kind === 'activity' && segment.steps.some((step) => step.kind === 'tool' && isAppTool(step.tool.tool)))
    : -1
  const hasVisibleBody = timeline.length > 0 || Boolean(message.error)
  let activityOrdinal = -1

  return (
    <article aria-labelledby={headingId} className="group flex min-w-0 max-w-full gap-3">
      <h2 id={headingId} className="sr-only">{ui('{{model}} said', { model: model.name })}</h2>
      <ModelIcon model={model} className="mt-1 size-7 rounded-[4px]" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 truncate text-sm font-semibold">{model.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{timeAgo(message.timestamp)}</span>
        </div>

        <div className="mt-1 flex flex-col gap-1.5">
          {editing ? (
            <div className="rounded-2xl border bg-card p-3">
              <textarea
                aria-label={t('chat.editResponse')}
                className="w-full resize-none bg-transparent text-sm leading-6 outline-none"
                rows={Math.min(16, Math.max(3, draft.split('\n').length + 1))}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleEditKeyDown}
                autoFocus={!editDrafts?.has(message.id)}
              />
              <div className="mt-2 flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  size="sm"
                  onClick={submitEdit}
                  disabled={!canSubmitMessageEdit({
                    role: 'assistant',
                    draft,
                    originalContent: message.content,
                    hasAttachments: false,
                  })}
                >
                  {t('chat.saveAsBranch')}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {timeline.map((segment, index) => {
                if (segment.kind === 'activity') {
                  activityOrdinal += 1
                  const isLastActivity = activityOrdinal === lastActivityIndex
                  const hasFollowingText = timeline
                    .slice(index + 1)
                    .some((entry) => entry.kind === 'text')
                  const active = streaming && !hasFollowingText && (segment.active || isLastActivity)
                  const initial = index === initialActivity.index && initialDurationMs !== undefined
                  const segmentDurationMs = activityDurationMs(segment.steps)
                  const useResponseDurationFallback = activitySegments.length === 1
                    && isLastActivity
                    && (!streaming || activityFinishedDuringStream)
                  return (
                    <ActivityBlock
                      key={`activity:${index}`}
                      steps={segment.steps}
                      active={active}
                      showDuration={!active && (initial || segmentDurationMs !== undefined || useResponseDurationFallback)}
                      durationMs={initial
                        ? initialDurationMs
                        : segmentDurationMs ?? streamingFallbackDurationMs ?? message.latencyMs ?? (streaming ? Math.max(0, Date.now() - responseStartTs) : 0)}
                      initialWork={initial ? collapsedWork !== undefined || initialActivity.worked : undefined}
                      messageId={message.id}
                      onStop={stopStreaming}
                      onContinue={(id) => {
                        setCapacityActionPending(true)
                        void continueWithoutAgent(id).catch(() => setCapacityActionPending(false))
                      }}
                      capacityPending={capacityActionPending}
                      onOpenChat={onOpenChat}
                      screenChatId={index === screenTimelineIndex ? chat.id : undefined}
                    />
                  )
                }
                const textIsStreaming = streaming && index === timeline.length - 1
                return (
                  <div key={`text:${index}`} className="min-w-0 max-w-full text-[15px]">
                    <WebSources.Provider value={webSources}>
                      <Markdown assistant content={segment.text} streaming={textIsStreaming} caret={textIsStreaming} />
                    </WebSources.Provider>
                  </div>
                )
              })}
              {!hasVisibleBody && streaming && (
                <span className="inline-flex gap-1 py-1">
                  <span className="sr-only">{ui('Thinking…')}</span>
                  <span aria-hidden="true" className="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:0ms]" />
                  <span aria-hidden="true" className="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:150ms]" />
                  <span aria-hidden="true" className="size-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:300ms]" />
                </span>
              )}
            </>
          )}

          {!editing && message.attachments && message.attachments.length > 0 && (
            <MessageAttachmentList attachments={message.attachments} align="start" />
          )}

          {showReasoning && otherItems.map((item, index) => {
            const type = (item as { type?: string }).type ?? 'unknown'
            return (
              <details
                key={`${type}:${index}`}
                className="min-w-0 max-w-full rounded-lg border bg-muted/20 px-3 py-2 text-xs"
              >
                <summary className="cursor-pointer font-medium">{type.replaceAll('_', ' ')}</summary>
                <pre className="mt-2 max-h-64 max-w-full overflow-auto whitespace-pre-wrap break-all text-[11px] text-muted-foreground">
                  {JSON.stringify(item, null, 2)}
                </pre>
              </details>
            )
          })}

          {!editing && streaming && costLimit?.status === 'awaiting_confirmation' && (
            <CostLimitPrompt
              key={costLimit.limit_micros}
              item={costLimit}
              showLabel={!timeline.some((segment) => segment.kind === 'activity' && segment.steps.some((step) => step.kind === 'cost_limit'))}
              onStop={() => stopStreaming(message.id)}
              onContinue={() => continuePastCostLimit(message.id)}
            />
          )}

          {!editing && streaming && filesPermission && (
            <PendingFilesPermission key={filesPermission.id} responseId={message.id} item={filesPermission} />
          )}

          {!editing && message.error && (
            <div role={streamedHere && !wasStoppedByUser(message.id) ? 'alert' : undefined} className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {insufficientBalance ? (
                <div className="space-y-2">
                  <p>{t('chat.usageLimitReached')}</p>
                  {billingEnabled && <p>{t('chat.usageLimitBillingHint')}</p>}
                  {(billingEnabled || canContinue) && (
                    <div className="flex flex-wrap items-center gap-2">
                      {canContinue && (
                        <Button size="sm" onClick={handleContinue}>
                          <StepForward className="size-3.5" />
                          {ui('Continue')}
                        </Button>
                      )}
                      {billingEnabled && (
                        <SignupPromoChatAction
                          onClaimed={canContinue ? handleContinue : undefined}
                          fallback={(
                            <Button asChild size="sm" variant="outline">
                              <Link to="/billing">{t('chat.viewBilling')}</Link>
                            </Button>
                          )}
                        />
                      )}
                      {canContinue && (
                        <Button size="sm" variant="outline" onClick={() => { speechPlayback.stop(); onRegenerate(message.id) }}>
                          {ui('Start over')}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              ) : canContinue ? (
                <div className="space-y-2">
                  <p>{message.error}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" onClick={handleContinue}>
                      <StepForward className="size-3.5" />
                      {ui('Continue')}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => { speechPlayback.stop(); onRegenerate(message.id) }}>
                      {ui('Start over')}
                    </Button>
                  </div>
                </div>
              ) : message.error}
            </div>
          )}

          {!editing && !message.error && message.status === 'cancelled' && canContinue && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
              <span>{ui('Response stopped before completion.')}</span>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={handleContinue}>
                  <StepForward className="size-3.5" />
                  {ui('Continue')}
                </Button>
                <Button size="sm" variant="outline" onClick={() => { speechPlayback.stop(); onRegenerate(message.id) }}>
                  {ui('Start over')}
                </Button>
              </div>
            </div>
          )}

          {!editing && !streaming && !message.error && toolUsageLimit && (
            <div
              role={streamedHere && !wasStoppedByUser(message.id) ? 'alert' : undefined}
              className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm text-amber-900 dark:text-amber-200"
            >
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="min-w-0 space-y-2">
                <p>
                  {toolUsageLimit.code === 'daily_spend_limit_reached'
                    ? (toolUsageLimit.tool === 'generate_image' ? t('chat.imageDailyLimitWarning') : t('chat.toolDailyLimitWarning'))
                    : (toolUsageLimit.tool === 'generate_image' ? t('chat.imageLowBalanceWarning') : t('chat.toolLowBalanceWarning'))}
                </p>
                {billingEnabled && (toolUsageLimit.code === 'daily_spend_limit_reached' ? (
                  <>
                    <p>{t('chat.toolDailyLimitBillingHint')}</p>
                    <Button asChild size="sm" variant="outline" className="text-foreground">
                      <Link to="/billing">{t('chat.viewBilling')}</Link>
                    </Button>
                  </>
                ) : (
                  <>
                    <p>{t('chat.toolLowBalanceBillingHint')}</p>
                    <SignupPromoChatAction fallback={(
                      <div className="flex flex-wrap items-center gap-2">
                        <Button asChild size="sm" variant="outline" className="text-foreground">
                          <Link to="/billing?topup=1">{ui('Add credits')}</Link>
                        </Button>
                        <Button asChild size="sm" variant="ghost" className="text-amber-900 hover:bg-amber-500/15 hover:text-amber-950 dark:text-amber-200 dark:hover:bg-amber-500/20 dark:hover:text-amber-100">
                          <Link to="/billing">{t('chat.viewBilling')}</Link>
                        </Button>
                      </div>
                    )} />
                  </>
                ))}
              </div>
            </div>
          )}
        </div>

        {message.done && !chat.expired && filesEnabled && fileChangesItem(outputItems) && (
          <Suspense fallback={null}><FileChangesBar responseId={message.id} /></Suspense>
        )}
        {message.done && computerChanges && (
          <Suspense fallback={null}><ComputerChangesBar item={computerChanges} /></Suspense>
        )}

        {(message.done || hasMultipleBranches(message.branch)) && (
          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1">
            {!chat.expired && <BranchControls chatId={chat.id} branch={message.branch} />}
            {message.done && (
              <MessageActionBar
                messageKey={`${chat.id}:${message.id}`}
                className="flex min-w-0 flex-wrap items-center gap-0.5 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
              >
                <CopyButton text={plainContent} />
                {!chat.expired && (
                  <>
                    <ActionButton
                      label={t('chat.editResponse')}
                      onClick={() => {
                        speechPlayback.stop()
                        setDraft(message.content)
                        setEditing(true)
                      }}
                    >
                      <Pencil className="size-3.5" />
                    </ActionButton>
                    <ActionButton label={t('chat.regenerate')} onClick={() => { speechPlayback.stop(); onRegenerate(message.id) }}>
                      <RefreshCw className="size-3.5" />
                    </ActionButton>
                    {hasMultipleBranches(message.branch) && (
                      <ActionButton label={t('chat.deleteVersion')} onClick={() => { if (confirm(t('chat.deleteVersionConfirm'))) { speechPlayback.stop(); deleteMessage(chat.id, message.id) } }}>
                        <Trash2 className="size-3.5" />
                      </ActionButton>
                    )}
                  </>
                )}
                <SpeechButton messageKey={`${chat.id}:${message.id}`} text={plainContent} />
                {!chat.expired && <ReportMessageButton messageId={message.id} />}
                {(message.tokensIn !== undefined || (showResponseCost && message.cost !== undefined)) && (
                  <span className="min-w-0 break-words text-[11px] text-muted-foreground sm:ml-1">
                    {message.tokensIn !== undefined &&
                      `${message.tokensIn.toLocaleString(activeLocale())}→${(message.tokensOut ?? 0).toLocaleString(activeLocale())} tok`}
                    {message.tokensOut !== undefined &&
                      message.latencyMs !== undefined &&
                      message.latencyMs > 0 &&
                      ` · ${Math.round((message.tokensOut * 1000) / message.latencyMs)}tok/sec`}
                    {message.latencyMs !== undefined && ` · ${formatDuration(message.latencyMs)}`}
                    {showResponseCost && message.cost !== undefined && <>
                      {' · '}
                      <UsageCostBreakdown
                        costUsd={message.cost}
                        inferenceReferenceUsd={message.inferenceReferenceCost ?? 0}
                        subscriptionCoveredUsd={message.subscriptionCoveredCost ?? 0}
                        personal
                        highlightCoverage={false}
                      />
                    </>}
                  </span>
                )}
              </MessageActionBar>
            )}
          </div>
        )}
        {message.done && <div className="mt-1"><SpeechPlayer messageKey={`${chat.id}:${message.id}`} /></div>}
      </div>
    </article>
  )
}, (previous, next) => (
  previous.message === next.message
  && previous.editDrafts === next.editDrafts
  && previous.streaming === next.streaming
  && previous.onRegenerate === next.onRegenerate
  && previous.onContinue === next.onContinue
  && previous.chat.id === next.chat.id
  && previous.chat.modelId === next.chat.modelId
  && previous.chat.expired === next.chat.expired
))
