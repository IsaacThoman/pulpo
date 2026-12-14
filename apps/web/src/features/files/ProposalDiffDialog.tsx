import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type {
  FileChangeProposalDiff,
  FileChangeSummary,
  PresentationSlideDiff,
  SpreadsheetCellDiff,
  SpreadsheetStructuralDiff,
} from '@pulpo/contracts'
import { Check, Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ui, uit } from '@/i18n/ui'
import { useAuth } from '@/stores/auth'
import { fetchFileChangeDiff, fileChangeDiffQueryKey } from './api'
import { formatProposalLabel, pendingSuggestion } from './file-changes'
import { filesErrorMessage } from './file-display'
import { FileNodeIcon } from './FileNodeIcon'

const PAGE_LIMIT = 100

function structuralDiffText(item: SpreadsheetStructuralDiff): string {
  switch (item.kind) {
    case 'sheet_added': return uit`Added sheet ${item.sheet ?? ''}`
    case 'sheet_removed': return uit`Removed sheet ${item.sheet ?? ''}`
    case 'sheet_renamed': return item.detail ? uit`Renamed sheet (${item.detail})` : uit`Renamed sheet ${item.sheet ?? ''}`
    case 'sheets_reordered': return ui("Reordered sheets")
    case 'sheet_structure': return item.sheet && item.detail
      ? uit`Updated ${item.sheet}: ${item.detail}`
      : ui("Updated sheet structure")
    case 'workbook_structure': return ui("Updated workbook settings or defined names")
  }
}

function slideStatusLabel(status: PresentationSlideDiff['status']): string {
  switch (status) {
    case 'added': return ui("Added")
    case 'edited': return ui("Edited")
    case 'removed': return ui("Removed")
    case 'reordered': return ui("Reordered")
  }
}

function slideStatusClass(status: PresentationSlideDiff['status']): string {
  switch (status) {
    case 'added': return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
    case 'removed': return 'bg-red-500/15 text-red-700 dark:text-red-300'
    case 'reordered': return 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
    case 'edited': return 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
  }
}

/** Accessible review dialog showing bounded cell-by-cell or slide-by-slide proposal diffs. */
export function ProposalDiffDialog({
  change,
  busy,
  onResolve,
  onClose,
}: {
  change: FileChangeSummary
  busy: string | null
  onResolve: (action: 'accept' | 'reject') => Promise<void>
  onClose: () => void
}) {
  const userId = useAuth((state) => state.user?.id)
  const [extraCells, setExtraCells] = useState<SpreadsheetCellDiff[]>([])
  const [extraSlides, setExtraSlides] = useState<PresentationSlideDiff[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null)

  const query = useQuery({
    queryKey: fileChangeDiffQueryKey(userId, change.id),
    queryFn: () => fetchFileChangeDiff(change.id, { offset: 0, limit: PAGE_LIMIT }),
    enabled: Boolean(userId),
    staleTime: 30_000,
  })

  useEffect(() => {
    setExtraCells([])
    setExtraSlides([])
    setHasMore(Boolean(query.data?.hasMore))
    setLoadMoreError(null)
  }, [change.id, query.data])

  const data: FileChangeProposalDiff | undefined = query.data
  const pending = pendingSuggestion(change)
  const subtitle = change.proposal ? formatProposalLabel(change.proposal) : (change.proposalSummary ?? ui("Suggested changes"))

  const allCells = data?.kind === 'spreadsheet' ? [...data.cells, ...extraCells] : []
  const allSlides = data?.kind === 'presentation' ? [...data.slides, ...extraSlides] : []

  const loadMore = async () => {
    if (!data || loadingMore || !hasMore) return
    setLoadingMore(true)
    setLoadMoreError(null)
    try {
      const offset = data.kind === 'spreadsheet' ? allCells.length : allSlides.length
      const page = await fetchFileChangeDiff(change.id, { offset, limit: PAGE_LIMIT })
      if (page.kind === 'spreadsheet') setExtraCells((prev) => [...prev, ...page.cells])
      else setExtraSlides((prev) => [...prev, ...page.slides])
      setHasMore(page.hasMore)
    } catch (cause) {
      setLoadMoreError(filesErrorMessage(cause))
    } finally {
      setLoadingMore(false)
    }
  }

  const handleAction = async (action: 'accept' | 'reject') => {
    await onResolve(action)
    onClose()
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex max-h-[85dvh] flex-col gap-4 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileNodeIcon node={{ kind: change.nodeKind, docKind: change.docKind, name: change.name, mimeType: change.mimeType }} className="size-4 shrink-0" />
            <span className="truncate">{uit`Review changes to ${change.name}`}</span>
          </DialogTitle>
          <DialogDescription>{subtitle}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {query.isLoading && (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              <span>{ui("Loading changes…")}</span>
            </div>
          )}

          {query.isError && (
            <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {filesErrorMessage(query.error)}
            </p>
          )}

          {data?.kind === 'spreadsheet' && (
            <div className="space-y-3">
              {data.structural.length > 0 && (
                <ul className="flex flex-wrap gap-1.5" aria-label={ui("Structural changes")}>
                  {data.structural.map((item, idx) => (
                    <li key={`${item.kind}:${item.sheet ?? idx}`} className="rounded bg-muted px-2 py-0.5 text-xs text-foreground">
                      {structuralDiffText(item)}
                    </li>
                  ))}
                </ul>
              )}
              {allCells.length > 0 ? (
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="bg-muted/60 text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-2.5 py-1.5 font-medium">{ui("Sheet")}</th>
                        <th scope="col" className="px-2.5 py-1.5 font-medium">{ui("Cell")}</th>
                        <th scope="col" className="px-2.5 py-1.5 font-medium">{ui("Before")}</th>
                        <th scope="col" className="px-2.5 py-1.5 font-medium">{ui("After")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {allCells.map((diff, idx) => (
                        <tr key={`${diff.sheet}:${diff.cell}:${idx}`}>
                          <td className="whitespace-nowrap px-2.5 py-1.5 text-muted-foreground">{diff.sheet}</td>
                          <td className="whitespace-nowrap px-2.5 py-1.5 font-mono font-medium text-foreground">{diff.cell}</td>
                          <td className="max-w-[16rem] break-words bg-red-500/5 px-2.5 py-1.5 font-mono text-red-700 dark:text-red-300">
                            {diff.before ?? <span className="italic text-muted-foreground">{ui("empty")}</span>}
                          </td>
                          <td className="max-w-[16rem] break-words bg-emerald-500/5 px-2.5 py-1.5 font-mono text-emerald-700 dark:text-emerald-300">
                            {diff.after ?? <span className="italic text-muted-foreground">{ui("empty")}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="py-4 text-center text-sm text-muted-foreground">{ui("No cell values changed.")}</p>
              )}
              {hasMore && (
                <div className="flex justify-center pt-1">
                  <Button variant="outline" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
                    {loadingMore && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
                    {uit`Show more (${allCells.length} of ${data.totalCells})`}
                  </Button>
                </div>
              )}
            </div>
          )}

          {data?.kind === 'presentation' && (
            <div className="space-y-2.5">
              {allSlides.length > 0 ? (
                <ul className="space-y-2">
                  {allSlides.map((slide, idx) => (
                    <li key={`${slide.status}:${slide.slideNumber}:${idx}`} className="rounded-md border p-3">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-muted-foreground">{uit`Slide ${slide.slideNumber}`}</span>
                        {slide.title && <span className="truncate text-sm font-medium text-foreground">{slide.title}</span>}
                        <span className={`ml-auto shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${slideStatusClass(slide.status)}`}>
                          {slideStatusLabel(slide.status)}
                        </span>
                      </div>
                      {slide.changes.length > 0 && (
                        <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                          {slide.changes.map((line, lineIdx) => (
                            <li key={lineIdx} className="break-words text-foreground/90">{line}</li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-4 text-center text-sm text-muted-foreground">{ui("No slide changes to display.")}</p>
              )}
              {hasMore && (
                <div className="flex justify-center pt-1">
                  <Button variant="outline" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
                    {loadingMore && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
                    {uit`Show more (${allSlides.length} of ${data.totalSlides})`}
                  </Button>
                </div>
              )}
            </div>
          )}

          {loadMoreError && (
            <p role="alert" className="mt-2 text-xs text-destructive">{loadMoreError}</p>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose} disabled={Boolean(busy)}>{ui("Close")}</Button>
          {pending && change.available && (
            <>
              <Button
                variant="outline"
                disabled={Boolean(busy)}
                onClick={() => void handleAction('reject')}
              >
                {busy === `reject:${change.id}` ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <X className="mr-1.5 size-3.5 text-red-600 dark:text-red-400" />}
                {ui("Reject")}
              </Button>
              <Button
                disabled={Boolean(busy)}
                onClick={() => void handleAction('accept')}
              >
                {busy === `accept:${change.id}` ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Check className="mr-1.5 size-3.5" />}
                {ui("Accept")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
