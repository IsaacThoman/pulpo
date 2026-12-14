import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { DOC_KIND_GLYPHS } from '@/features/files/kind-glyphs'
import { useOfficeDownload } from '@/features/office/chrome/downloads'
import { OfficeBodySkeleton } from '@/features/office/OfficeEditorLoading'
import type { OfficeEditorChrome } from './use-office-chrome'
import type { OfficeDocumentState } from './use-office-document'

function unavailableMessage(document: OfficeDocumentState): string {
  switch (document.kind) {
    case 'document': return ui("This version of Pulpo can't show documents yet. Download it to open it in another app, or update Pulpo.")
    case 'spreadsheet': return ui("This version of Pulpo can't show spreadsheets yet. Download it to open it in another app, or update Pulpo.")
    case 'presentation': return ui("This version of Pulpo can't show presentations yet. Download it to open it in another app, or update Pulpo.")
  }
}

/**
 * The body of an editor whose engine has not been built into this app: the loading state until the
 * document is ready, then a clear message with the document's own download. Kept for builds that
 * ship a kind's session before its engine; editors replace it with their surface.
 */
export function OfficeEditorPlaceholder({ document, chrome }: { document: OfficeDocumentState; chrome: OfficeEditorChrome }) {
  const downloads = useOfficeDownload(document.node, document.kind, { onError: chrome.setNotice })
  if (!document.ready) return <OfficeBodySkeleton kind={document.kind} />
  const glyph = DOC_KIND_GLYPHS[document.kind]
  const Icon = glyph.icon
  const native = downloads.choices[0]
  return (
    <div className="grid h-full place-items-center bg-muted/20 p-6">
      <div className="flex max-w-sm flex-col items-center gap-3 text-center">
        <Icon className={cn('size-10', glyph.text, glyph.fill)} />
        <p className="text-sm text-muted-foreground">{unavailableMessage(document)}</p>
        {native && (
          <Button size="sm" variant="outline" disabled={!document.node || downloads.busy !== null} onClick={() => void downloads.download(native)}>
            <Download /> {ui("Download")} ({native.extension})
          </Button>
        )}
      </div>
    </div>
  )
}
