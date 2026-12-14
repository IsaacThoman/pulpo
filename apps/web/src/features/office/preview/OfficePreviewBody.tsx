import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { fileExtension, type FileNode, type OfficeDocKind } from '@pulpo/contracts'
import { Download, Info, Loader2, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ui, uit } from '@/i18n/ui'
import { formatBytes } from '@/lib/attachments'
import { createDelimitedReader } from '@/lib/attachment-previews'
import { cn } from '@/lib/utils'
import { useAuth } from '@/stores/auth'
import { fetchFileBlob } from '@/features/files/api'
import { fileKindLabel, filesErrorMessage } from '@/features/files/file-display'
import { DOC_KIND_GLYPHS } from '@/features/files/kind-glyphs'
import { OfficeBodySkeleton } from '@/features/office/OfficeEditorLoading'
import { ClientOfficePreview } from './ClientOfficePreview'
import { officePreviewPlan, type OfficePreviewStage } from './preview-plan'
import { fetchRenditionBlob, renditionQueryKey, UNREADABLE_FILE_CODES, useRendition, type RenditionState } from './renditions'

const PdfViewer = lazy(() => import('./PdfViewer').then((module) => ({ default: module.PdfViewer })))
const TablePreview = lazy(() => import('@/components/chat/AttachmentPreview').then((module) => ({ default: module.TablePreview })))

/** A preview that didn't work, and whether trying again might help (the service was busy or down). */
interface StageFailure {
  message: string
  retryable: boolean
  /** The rendition's failure code, when the failure is one. */
  code?: string | null
  /** Seconds before another explicit retry is accepted, when throttled. */
  retryAfterSeconds?: number
}

/** A rendition that can't be had, as a stage failure. */
function failureOf(state: RenditionState | null): StageFailure | null {
  if (state?.status === 'failed') return { message: state.message, retryable: state.retryable, code: state.code, retryAfterSeconds: state.retryAfterSeconds }
  if (state?.status === 'unavailable') return { message: state.message, retryable: false, code: state.code }
  return null
}

/** Keeps the same node reference while its bytes haven't changed, so background refetches don't reset viewers. */
function useStableNode(node: FileNode): FileNode {
  const [stable, setStable] = useState(node)
  if (stable.id !== node.id || stable.contentChecksum !== node.contentChecksum || stable.revision !== node.revision) {
    setStable(node)
    return node
  }
  return stable
}

/** Whether a preview stage depends on the Office conversion service. */
function isConverterStage(stage: OfficePreviewStage): boolean {
  return stage.type === 'pdf' || (stage.type === 'client' && stage.source === 'converted')
}

function Spinner() {
  return <div className="grid h-full place-items-center"><Loader2 className="size-5 animate-spin text-muted-foreground" aria-label={ui("Loading")} /></div>
}

/** Seconds since this mounted, ticking every second, for messages that change when work runs long. */
function useSecondsSinceMount(): number {
  const [start] = useState(() => Date.now())
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1_000)), 1_000)
    return () => window.clearInterval(timer)
  }, [start])
  return seconds
}

/** The shape of the file's kind while the conversion service makes its preview. */
function RenditionProgress({ kind, node }: { kind: OfficeDocKind; node: FileNode }) {
  const seconds = useSecondsSinceMount()
  const extension = fileExtension(node.name).slice(1).toUpperCase()
  const detail = seconds >= 8
    ? ui("Large files can take up to a minute.")
    : extension ? uit`Converting the ${extension} file for the preview` : undefined
  return (
    <div className="@container/office h-full" data-preview-state="preparing">
      <OfficeBodySkeleton kind={kind} label={ui("Preparing preview…")} detail={detail} />
    </div>
  )
}

/** The PDF the conversion service made of the file, in the PDF viewer; spreadsheets' may be cut short. */
function PdfRenditionStage({ node, kind, retry, onFailed }: { node: FileNode; kind: OfficeDocKind; retry: boolean; onFailed: (failure: StageFailure) => void }) {
  const queryClient = useQueryClient()
  const userId = useAuth((state) => state.user?.id)
  const stableNode = useStableNode(node)
  const { state } = useRendition(stableNode, 'pdf', true, { retry })
  const failure = failureOf(state)
  const failureMessage = failure?.message
  const failureRetryable = failure?.retryable
  const failureCode = failure?.code
  const failureRetryAfter = failure?.retryAfterSeconds
  // The stage is replaced by the next one once it reports, so this runs once per failure.
  useEffect(() => {
    if (failureMessage !== undefined) {
      onFailed({ message: failureMessage, retryable: failureRetryable === true, code: failureCode, retryAfterSeconds: failureRetryAfter })
    }
  }, [failureMessage, failureRetryable, failureCode, failureRetryAfter, onFailed])
  const load = useCallback((signal: AbortSignal) => fetchRenditionBlob(queryClient, userId, stableNode, 'pdf', signal), [queryClient, userId, stableNode])
  if (!state || state.status === 'pending') return <RenditionProgress kind={kind} node={node} />
  if (state.status !== 'ready') return null
  return (
    <div className="flex h-full min-h-0 flex-col" data-preview-stage="pdf">
      {state.truncated && (
        <p role="note" className="flex shrink-0 items-center gap-2 border-b bg-sky-500/5 px-4 py-1.5 text-xs text-muted-foreground">
          <Info aria-hidden className="size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
          {kind === 'spreadsheet'
            ? ui("This preview shows only the first pages of the spreadsheet. Download it or edit it to see all of it.")
            : ui("This preview shows only the first pages. Download the file to see all of it.")}
        </p>
      )}
      <div className="min-h-0 flex-1">
        <Suspense fallback={<Spinner />}><PdfViewer load={load} name={node.name} /></Suspense>
      </div>
    </div>
  )
}

/** The kind's own renderer, fed the upload or (legacy spreadsheets) the conversion service's .xlsx copy. */
function ClientStage({ node, kind, source, retry, onFailed }: {
  node: FileNode
  kind: OfficeDocKind
  source: 'original' | 'converted'
  retry: boolean
  onFailed: (failure: StageFailure) => void
}) {
  const queryClient = useQueryClient()
  const userId = useAuth((state) => state.user?.id)
  const stableNode = useStableNode(node)
  // Only spreadsheets are fed a converted copy (see officePreviewPlan).
  const { state } = useRendition(stableNode, 'xlsx', source === 'converted', { retry })
  const failure = source === 'converted' ? failureOf(state) : null
  const failureMessage = failure?.message
  const failureRetryable = failure?.retryable
  const failureCode = failure?.code
  const failureRetryAfter = failure?.retryAfterSeconds
  useEffect(() => {
    if (failureMessage !== undefined) {
      onFailed({ message: failureMessage, retryable: failureRetryable === true, code: failureCode, retryAfterSeconds: failureRetryAfter })
    }
  }, [failureMessage, failureRetryable, failureCode, failureRetryAfter, onFailed])
  const loadFile = useCallback(async (signal?: AbortSignal) => {
    const blob = source === 'converted'
      ? await fetchRenditionBlob(queryClient, userId, stableNode, 'xlsx', signal)
      : await fetchFileBlob(stableNode, signal)
    return new Uint8Array(await blob.arrayBuffer())
  }, [queryClient, userId, stableNode, source])
  const unsupported = useCallback(() => onFailed({ message: '', retryable: false }), [onFailed])
  if (source === 'converted' && (!state || state.status === 'pending')) return <RenditionProgress kind={kind} node={node} />
  if (failure) return null
  return <ClientOfficePreview kind={kind} file={node} loadFile={loadFile} onUnsupported={unsupported} />
}

/** A .csv or .tsv upload as a table, when the spreadsheet renderer can't show it. */
function TableStage({ node, onFailed }: { node: FileNode; onFailed: (failure: StageFailure) => void }) {
  const stableNode = useStableNode(node)
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    void fetchFileBlob(stableNode, controller.signal).then((blob) => blob.text()).then((loaded) => {
      if (controller.signal.aborted) return
      // A single column isn't much of a table; the download card says so instead.
      if (createDelimitedReader(stableNode.name, stableNode.mimeType ?? '', loaded)) setText(loaded)
      else onFailed({ message: '', retryable: false })
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) onFailed({ message: filesErrorMessage(cause), retryable: true })
    })
    return () => controller.abort()
  }, [stableNode, onFailed])
  if (text === null) return <Spinner />
  return <Suspense fallback={<Spinner />}><TablePreview attachment={{ name: node.name, mimeType: node.mimeType ?? '' }} text={text} /></Suspense>
}

/** Why nothing could show the file, with Download (and Edit, and Retry when it might help). */
export function PreviewUnavailable({ node, kind, message, onDownload, onRetry, retryAfterSeconds, actions }: {
  node: FileNode
  kind: OfficeDocKind
  message: string
  onDownload: () => void
  onRetry?: () => void
  retryAfterSeconds?: number
  actions?: ReactNode
}) {
  const glyph = DOC_KIND_GLYPHS[kind]
  const Icon = glyph.icon
  const [cooldown, setCooldown] = useState(retryAfterSeconds ?? 0)
  useEffect(() => {
    setCooldown(retryAfterSeconds ?? 0)
  }, [retryAfterSeconds])
  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setTimeout(() => setCooldown((seconds) => Math.max(0, seconds - 1)), 1_000)
    return () => window.clearTimeout(timer)
  }, [cooldown])
  return (
    <div className="grid h-full min-h-64 place-items-center overflow-auto bg-muted/20 p-6" data-preview-state="unavailable">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <Icon aria-hidden className={cn('size-12', glyph.text)} strokeWidth={1.5} />
        <div>
          <p className="font-medium break-all">{node.name}</p>
          <p className="text-sm text-muted-foreground">{fileKindLabel(node)} · <span className="tabular-nums">{formatBytes(node.sizeBytes)}</span></p>
        </div>
        <p className="text-sm text-muted-foreground">{message}</p>
        <div className="flex flex-wrap justify-center gap-2">
          {onRetry && (
            <Button size="sm" variant="outline" disabled={cooldown > 0} onClick={onRetry}>
              <RotateCcw /> {cooldown > 0 ? uit`Try again in ${cooldown} s` : ui("Try again")}
            </Button>
          )}
          <Button size="sm" variant="outline" onClick={onDownload}><Download /> {ui("Download")}</Button>
          {actions}
        </div>
      </div>
    </div>
  )
}

function blockedMessage(blocked: 'converter' | 'too_large' | null, name: string): string {
  const extension = fileExtension(name).slice(1).toUpperCase()
  if (blocked === 'converter') return uit`Previews of ${extension} files need the conversion service, which isn't set up on this server. Download the file to open it.`
  if (blocked === 'too_large') return ui("This file is too large to preview. Download it to open it.")
  return ui("A preview of this file isn't available. Download it to open it.")
}

/**
 * The body of an uploaded Office file's view: the best preview this server and browser can make
 * (see `officePreviewPlan`), falling back stage by stage, and at the end a card saying why there
 * is none, with Download. `actions` go on that card (Edit).
 */
export function OfficePreviewBody({ node, kind, onDownload, actions }: {
  node: FileNode
  kind: OfficeDocKind
  onDownload: () => void
  actions?: ReactNode
}) {
  const queryClient = useQueryClient()
  const userId = useAuth((state) => state.user?.id)
  const conversionEnabled = useAuth((state) => state.officeConversionEnabled)
  const extension = fileExtension(node.name)
  const planKey = `${extension}:${conversionEnabled}`
  const plan = useMemo(
    () => officePreviewPlan(`file${extension}`, kind, { conversionEnabled, sizeBytes: node.sizeBytes }),
    [extension, kind, conversionEnabled, node.sizeBytes],
  )
  const [attempt, setAttempt] = useState({ planKey, stage: 0, failures: [] as StageFailure[], round: 0 })
  if (attempt.planKey !== planKey) {
    setAttempt({ planKey, stage: 0, failures: [], round: 0 })
  }
  const activeAttempt = attempt.planKey === planKey ? attempt : { planKey, stage: 0, failures: [] as StageFailure[], round: 0 }
  const stage: OfficePreviewStage | undefined = plan.stages[activeAttempt.stage]
  const fail = useCallback((failure: StageFailure) => {
    setAttempt((current) => {
      const failures = [...current.failures, failure]
      // Password-protected or damaged files cannot be read by any fallback stage either.
      if (failure.code && UNREADABLE_FILE_CODES.has(failure.code)) {
        return { ...current, stage: plan.stages.length, failures }
      }
      let next = current.stage + 1
      // When the conversion service itself is down, skip remaining converter-backed stages.
      if (failure.code === 'office_converter_unavailable') {
        while (next < plan.stages.length && isConverterStage(plan.stages[next]!)) next += 1
      }
      return { ...current, stage: next, failures }
    })
  }, [plan.stages])

  const retry = () => {
    // Ask again from the start; the server remakes renditions that failed for a passing reason.
    for (const format of ['pdf', 'xlsx'] as const) void queryClient.resetQueries({ queryKey: renditionQueryKey(userId, node, format), exact: true })
    setAttempt((current) => ({ ...current, stage: 0, failures: [], round: current.round + 1 }))
  }

  if (!stage) {
    const failure = activeAttempt.failures.find((candidate) => candidate.message)
    const retryable = activeAttempt.failures.some((candidate) => candidate.retryable)
    const retryAfterSeconds = activeAttempt.failures.reduce((max, candidate) => Math.max(max, candidate.retryAfterSeconds ?? 0), 0) || undefined
    // Edit can't read a password-protected or damaged file either, so the card doesn't offer it.
    const unreadable = activeAttempt.failures.some((candidate) => candidate.code && UNREADABLE_FILE_CODES.has(candidate.code))
    const message = failure
      ? `${failure.message} ${ui("Download the file to open it.")}`
      : blockedMessage(plan.blocked, node.name)
    return (
      <PreviewUnavailable
        node={node}
        kind={kind}
        message={message}
        onDownload={onDownload}
        onRetry={retryable ? retry : undefined}
        retryAfterSeconds={retryAfterSeconds}
        actions={unreadable ? undefined : actions}
      />
    )
  }
  const key = `${activeAttempt.planKey}:${activeAttempt.round}:${activeAttempt.stage}`
  const isRetry = activeAttempt.round > 0
  if (stage.type === 'pdf') return <PdfRenditionStage key={key} node={node} kind={kind} retry={isRetry} onFailed={fail} />
  if (stage.type === 'table') return <TableStage key={key} node={node} onFailed={fail} />
  return <ClientStage key={key} node={node} kind={kind} source={stage.source} retry={isRetry} onFailed={fail} />
}

