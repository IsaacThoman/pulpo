import { useEffect, useState } from 'react'
import { fileExtension, type FileImportPreview, type OfficeDocKind, type OfficeImportIssue } from '@pulpo/contracts'
import { ArrowRight, CircleAlert, FileClock, Info, Loader2, RotateCcw, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ui, uit } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { DOC_KIND_GLYPHS } from '@/features/files/kind-glyphs'
import { editKindLabel, importIssueText } from './import-issues'
import { ORIGINAL_KEPT_DAYS, type OfficeImportPhase } from './use-office-import'

function introduction(kind: OfficeDocKind): string {
  switch (kind) {
    case 'document': return ui("Pulpo opens this file as a document you can edit here, together with others and with agents. You can still download it as a Word file. The upload is kept as the original version.")
    case 'spreadsheet': return ui("Pulpo opens this file as a spreadsheet you can edit here, together with others and with agents. You can still download it as an Excel file. The upload is kept as the original version.")
    case 'presentation': return ui("Pulpo opens this file as a presentation you can edit here, together with others and with agents. You can still download it as a PowerPoint file. The upload is kept as the original version.")
  }
}

/** Seconds since `startedAt`, ticking while shown, for messages that change when work takes a while. */
function useElapsed(startedAt: number | null): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (startedAt === null) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [startedAt])
  return startedAt === null ? 0 : Math.max(0, Math.floor((now - startedAt) / 1_000))
}

/** A bar that keeps moving while work of unknown length runs (the server reports no progress). */
export function IndeterminateProgress({ label }: { label: string }) {
  return (
    <div role="progressbar" aria-label={label} aria-busy="true" className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div className="absolute inset-0 -translate-x-full animate-[shimmer_1.6s_ease-in-out_infinite] bg-gradient-to-r from-transparent via-primary to-transparent motion-reduce:translate-x-0 motion-reduce:animate-none motion-reduce:bg-primary/40" />
    </div>
  )
}

/** A file name with its extension set apart, as the editor's title chip shows it. */
function NameWithExtension({ name, highlight }: { name: string; highlight?: boolean }) {
  const extension = fileExtension(name)
  const base = extension ? name.slice(0, -extension.length) : name
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={name}>
      <span className="min-w-0 truncate font-medium">{base}</span>
      {extension && (
        <span className={cn('shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] leading-none uppercase', highlight ? 'bg-primary/10 text-primary dark:text-sky-300' : 'bg-muted text-muted-foreground')}>
          {extension.slice(1)}
        </span>
      )}
    </span>
  )
}

/** The upload's name becoming the live document's name, when Edit renames it. */
function RenameRow({ from, to, kind }: { from: string; to: string; kind: OfficeDocKind }) {
  const glyph = DOC_KIND_GLYPHS[kind]
  const Icon = glyph.icon
  return (
    <div aria-label={uit`Renamed from ${from} to ${to}`} role="group" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
      <span className="flex min-w-0 max-w-full items-center gap-2 text-muted-foreground">
        <Icon className={cn('size-4 shrink-0', glyph.text)} strokeWidth={1.75} />
        <NameWithExtension name={from} />
      </span>
      <ArrowRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 max-w-full items-center gap-2">
        <Icon className={cn('size-4 shrink-0', glyph.text, glyph.fill)} strokeWidth={1.75} />
        <NameWithExtension name={to} highlight />
      </span>
    </div>
  )
}

function IssueList({ label, issues, kind, tone }: { label: string; issues: OfficeImportIssue[]; kind: OfficeDocKind; tone: 'info' | 'warning' }) {
  if (!issues.length) return null
  const Icon = tone === 'info' ? Info : CircleAlert
  return (
    <section aria-label={label} className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{label}</h3>
      <ul className="flex flex-col gap-1.5">
        {issues.map((issue) => (
          <li key={issue.code} className="flex gap-2">
            <Icon className={cn('mt-0.5 size-4 shrink-0', tone === 'info' ? 'text-sky-600 dark:text-sky-400' : 'text-amber-600 dark:text-amber-400')} />
            <span>{importIssueText(issue, kind)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** What Edit will do, from the server's dry run: the new name, what changes, what isn't kept. */
function Report({ preview, kind, name }: { preview: FileImportPreview; kind: OfficeDocKind; name: string }) {
  // The rename shows as its own row; its issue line would only repeat it.
  const warnings = preview.targetName !== name ? preview.warnings.filter((issue) => issue.code !== 'renamed') : preview.warnings
  return (
    <div className="flex flex-col gap-4 text-sm">
      {preview.targetName !== name && <RenameRow from={name} to={preview.targetName} kind={kind} />}
      {preview.summary && (
        <p className="text-muted-foreground"><span className="font-medium text-foreground">{ui("Contents")}:</span> {preview.summary}</p>
      )}
      <IssueList label={ui("What changes")} issues={warnings} kind={kind} tone="info" />
      <IssueList label={ui("What isn't kept")} issues={preview.unsupported} kind={kind} tone="warning" />
    </div>
  )
}

function OriginalNote({ name }: { name: string }) {
  return (
    <p className="flex gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <FileClock aria-hidden className="mt-px size-4 shrink-0" />
      <span>{uit`The original “${name}” is kept for ${ORIGINAL_KEPT_DAYS} days. Download it or restore it from File › Original file.`}</span>
    </p>
  )
}

/** The work under way, with a line that changes when it runs long. */
function Progress({ state, name, targetName, converted }: {
  state: Extract<OfficeImportPhase, { phase: 'checking' | 'importing' }>
  name: string
  targetName: string | null
  converted: boolean
}) {
  const elapsed = useElapsed(state.startedAt)
  const label = state.phase === 'checking'
    ? converted ? uit`Converting “${name}” to check what changes…` : uit`Checking “${name}”…`
    : targetName && targetName !== name ? uit`Turning “${name}” into “${targetName}”…` : uit`Opening “${name}” for editing…`
  return (
    <div className="flex flex-col gap-2.5 py-1" role="status" aria-live="polite">
      <p className="flex items-center gap-2 text-sm">
        <Loader2 aria-hidden className="size-4 shrink-0 animate-spin text-muted-foreground" />
        <span className="min-w-0 break-words">{label}</span>
      </p>
      <IndeterminateProgress label={label} />
      <p className="min-h-4 text-xs text-muted-foreground">
        {elapsed >= 8
          ? ui("Large files can take up to a minute.")
          : converted ? ui("Older and OpenDocument files are converted to the current Office format first.") : ''}
      </p>
    </div>
  )
}

/**
 * Edit on an uploaded Office file, in a dialog: for converted files the dry run's progress first,
 * then the fidelity report (the new name, what changes, what isn't kept, and that the original is
 * kept), the import's progress, and a failed step with Retry.
 */
export function OfficeImportDialog({ kind, name, open, state, converted, onCancel, onConfirm, onRetry }: {
  kind: OfficeDocKind
  /** The upload's current name. */
  name: string
  open: boolean
  state: OfficeImportPhase
  /** Whether the file goes through the conversion service. */
  converted: boolean
  onCancel: () => void
  onConfirm: () => void
  onRetry: () => void
}) {
  const preview = state.phase === 'review' || state.phase === 'importing' || state.phase === 'failed' ? state.preview : null
  const busy = state.phase === 'checking' || state.phase === 'importing'
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && state.phase !== 'importing') onCancel() }}>
      <DialogContent
        className="flex max-h-[85dvh] flex-col gap-4 sm:max-w-lg"
        data-import-phase={state.phase}
        // Closing with Escape mid-import would hide work that still finishes.
        onEscapeKeyDown={(event) => { if (state.phase === 'importing') event.preventDefault() }}
        onInteractOutside={(event) => { if (busy) event.preventDefault() }}
      >
        <DialogHeader>
          <DialogTitle className="break-words">{uit`Edit “${name}” in Pulpo?`}</DialogTitle>
          <DialogDescription>{introduction(kind)}</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
          {preview && state.phase !== 'importing' && <Report preview={preview} kind={kind} name={name} />}
          {busy && <Progress state={state} name={name} targetName={preview?.targetName ?? null} converted={converted} />}
          {state.phase === 'failed' && (
            <div role="alert" className="flex gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words">{state.message}</span>
            </div>
          )}
          {state.phase !== 'failed' && <OriginalNote name={name} />}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={state.phase === 'importing'} onClick={onCancel}>{ui("Cancel")}</Button>
          {state.phase === 'failed' ? (
            <Button onClick={onRetry}><RotateCcw /> {ui("Try again")}</Button>
          ) : (
            <Button disabled={state.phase !== 'review'} onClick={onConfirm}>
              {busy && <Loader2 className="animate-spin" />}
              {editKindLabel(kind)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
