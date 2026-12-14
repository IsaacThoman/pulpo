import type { OfficeDocKind } from '@pulpo/contracts'
import { Loader2 } from 'lucide-react'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'

function loadingLabel(kind: OfficeDocKind): string {
  switch (kind) {
    case 'document': return ui("Loading document…")
    case 'spreadsheet': return ui("Loading spreadsheet…")
    case 'presentation': return ui("Loading presentation…")
  }
}

const bar = 'rounded-full bg-zinc-200/80 dark:bg-zinc-300/70'

/** A page with lines of text, on the grey desk the document editor draws pages on. */
function DocumentSkeleton() {
  return (
    <div className="flex h-full justify-center overflow-hidden bg-muted/25 px-4 pt-6 @max-[30rem]/office:px-2 @max-[30rem]/office:pt-2">
      <div className="flex aspect-[8.5/11] w-full max-w-[816px] flex-col gap-3 bg-white px-[9%] py-[8%] shadow-sm ring-1 ring-black/5 dark:ring-white/10">
        <div className={cn(bar, 'h-5 w-1/2')} />
        {[96, 100, 92, 98, 64].map((width, index) => <div key={index} className={cn(bar, 'h-2.5')} style={{ width: `${width}%` }} />)}
        <div className="h-2" />
        {[100, 94, 97, 72].map((width, index) => <div key={index} className={cn(bar, 'h-2.5')} style={{ width: `${width}%` }} />)}
      </div>
    </div>
  )
}

/** A formula bar over a grid with its row and column headers. */
function SpreadsheetSkeleton() {
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex h-8 items-center gap-2 border-b px-2">
        <div className="h-5 w-16 rounded bg-muted" />
        <div className="h-5 flex-1 rounded bg-muted/60" />
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[2.5rem_repeat(8,minmax(5rem,1fr))] grid-rows-[1.5rem] auto-rows-[1.5rem] overflow-hidden text-[0px]">
        {Array.from({ length: 9 * 24 }, (_, index) => {
          const row = Math.floor(index / 9)
          const column = index % 9
          const header = row === 0 || column === 0
          return <div key={index} className={cn('border-r border-b', header ? 'bg-muted' : 'bg-background')} />
        })}
      </div>
      <div className="flex h-9 items-center gap-1 border-t bg-sidebar px-2">
        <div className="h-6 w-20 rounded-lg bg-background ring-1 ring-border/70" />
      </div>
    </div>
  )
}

/** A filmstrip beside the current slide; the strip folds away in a narrow view. */
function PresentationSkeleton() {
  return (
    <div className="flex h-full overflow-hidden">
      <div className="flex w-44 shrink-0 flex-col gap-3 border-r bg-muted/20 p-3 @max-[36rem]/office:hidden">
        {[0, 1, 2, 3].map((index) => <div key={index} className={cn('aspect-video w-full rounded-md bg-white ring-1 ring-border', index === 0 && 'ring-2 ring-sky-500')} />)}
      </div>
      <div className="grid min-w-0 flex-1 place-items-center bg-muted/25 p-6 @max-[30rem]/office:p-2">
        <div className="flex aspect-video w-full max-w-4xl flex-col justify-center gap-4 bg-white px-[10%] shadow-sm ring-1 ring-black/5 dark:ring-white/10">
          <div className={cn(bar, 'h-6 w-2/3')} />
          <div className={cn(bar, 'h-3 w-1/2')} />
        </div>
      </div>
    </div>
  )
}

/**
 * What an Office editor shows while its engine or document loads: the shape of the editor (a
 * page, a grid, slides) with a quiet label, so the view doesn't jump when the editor arrives.
 */
export function OfficeBodySkeleton({ kind, label, detail }: {
  kind: OfficeDocKind
  /** Replaces "Loading document…" and the like. */
  label?: string
  /** A second line under the label, e.g. why it takes a while. */
  detail?: string
}) {
  return (
    <div className="relative h-full min-h-48" role="status" aria-busy="true">
      <div aria-hidden className="h-full animate-pulse [animation-duration:2s]">
        {kind === 'document' && <DocumentSkeleton />}
        {kind === 'spreadsheet' && <SpreadsheetSkeleton />}
        {kind === 'presentation' && <PresentationSkeleton />}
      </div>
      <div className="pointer-events-none absolute inset-x-0 top-1/3 flex justify-center">
        <span className="flex max-w-[calc(100%-2rem)] flex-col items-center gap-0.5 rounded-2xl border bg-popover/95 px-3 py-1.5 text-center text-sm text-muted-foreground shadow-sm backdrop-blur">
          <span className="flex items-center gap-2">
            <Loader2 className="size-4 shrink-0 animate-spin" />
            {label ?? loadingLabel(kind)}
          </span>
          {detail && <span className="text-xs">{detail}</span>}
        </span>
      </div>
    </div>
  )
}

/** The whole view while an editor's code loads: header, menu bar, and toolbar rows, then the body. */
export function OfficeEditorSkeleton({ kind }: { kind: OfficeDocKind }) {
  return (
    <div className="@container/office flex h-full min-h-0 flex-col">
      <div aria-hidden className="flex h-[61px] shrink-0 flex-col justify-center gap-2 border-b px-4">
        <div className="h-3 w-24 rounded bg-muted" />
        <div className="h-5 w-56 max-w-full rounded bg-muted" />
      </div>
      <div aria-hidden className="flex h-9 shrink-0 items-center gap-3 border-b px-4">
        {[28, 28, 32, 36, 40].map((width, index) => <div key={index} className="h-3 rounded bg-muted" style={{ width }} />)}
      </div>
      <div aria-hidden className="h-10 shrink-0 border-b" />
      <div className="min-h-0 flex-1"><OfficeBodySkeleton kind={kind} /></div>
    </div>
  )
}
