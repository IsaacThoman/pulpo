import type { FileImportPreview, OfficeDocKind } from '@pulpo/contracts'
import { CircleAlert, Info, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { ui } from '@/i18n/ui'
import { editKindLabel, importIssueText } from './import-issues'

function introduction(kind: OfficeDocKind): string {
  switch (kind) {
    case 'document': return ui("Pulpo opens this file as a document you can edit here, together with others and with agents. You can still download it as a Word file. The upload is kept as the original version.")
    case 'spreadsheet': return ui("Pulpo opens this file as a spreadsheet you can edit here, together with others and with agents. You can still download it as an Excel file. The upload is kept as the original version.")
    case 'presentation': return ui("Pulpo opens this file as a presentation you can edit here, together with others and with agents. You can still download it as a PowerPoint file. The upload is kept as the original version.")
  }
}

/**
 * Shown before Edit turns an uploaded Office file into a live document, when the import changes
 * something: what it will be called, what changes, and what can't be kept (the server's dry run).
 */
export function OfficeImportDialog({ kind, preview, busy, onCancel, onConfirm }: {
  kind: OfficeDocKind
  preview: FileImportPreview | null
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog open={Boolean(preview)} onOpenChange={(open) => { if (!open && !busy) onCancel() }}>
      <DialogContent className="flex max-h-[85dvh] flex-col gap-4 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{ui("Edit this file in Pulpo?")}</DialogTitle>
          <DialogDescription>{introduction(kind)}</DialogDescription>
        </DialogHeader>
        {preview && (
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto text-sm">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
              <dt className="text-muted-foreground">{ui("New name")}</dt>
              <dd className="truncate font-medium" title={preview.targetName}>{preview.targetName}</dd>
              {preview.summary && <>
                <dt className="text-muted-foreground">{ui("Contents")}</dt>
                <dd className="text-muted-foreground">{preview.summary}</dd>
              </>}
            </dl>
            {preview.warnings.length > 0 && (
              <section aria-label={ui("What changes")} className="flex flex-col gap-1.5">
                <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{ui("What changes")}</h3>
                <ul className="flex flex-col gap-1.5">
                  {preview.warnings.map((issue) => (
                    <li key={issue.code} className="flex gap-2">
                      <Info className="mt-0.5 size-4 shrink-0 text-sky-600 dark:text-sky-400" />
                      <span>{importIssueText(issue, kind)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {preview.unsupported.length > 0 && (
              <section aria-label={ui("What isn't kept")} className="flex flex-col gap-1.5">
                <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{ui("What isn't kept")}</h3>
                <ul className="flex flex-col gap-1.5">
                  {preview.unsupported.map((issue) => (
                    <li key={issue.code} className="flex gap-2">
                      <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                      <span>{importIssueText(issue, kind)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onCancel}>{ui("Cancel")}</Button>
          <Button disabled={busy} onClick={onConfirm}>{busy && <Loader2 className="animate-spin" />}{editKindLabel(kind)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
