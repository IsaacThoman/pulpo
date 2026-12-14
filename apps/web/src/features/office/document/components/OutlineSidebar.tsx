import { useEffect, useState, useSyncExternalStore } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { selectRange } from '../editor/commands'
import type { OutlineEntry } from '../editor/node-views'
import type { DocumentController } from '../use-document-controller'

const NONE: OutlineEntry[] = []
const noop = () => () => undefined

/** The document's headings, as in Google Docs' outline: click one to go there. */
export function OutlineSidebar({ controller }: { controller: DocumentController }) {
  const { runtime, editor } = controller
  const entries = useSyncExternalStore(runtime?.outline.subscribe ?? noop, runtime ? runtime.outline.getSnapshot : () => NONE)
  const [cursor, setCursor] = useState(0)
  useEffect(() => {
    if (!editor) return
    const update = () => setCursor(editor.state.selection.from)
    editor.on('selectionUpdate', update)
    return () => { editor.off('selectionUpdate', update) }
  }, [editor])
  const current = entries.reduce((found, entry, index) => entry.pos < cursor ? index : found, -1)
  const minLevel = entries.reduce((min, entry) => Math.min(min, entry.level), 9)
  return (
    <nav aria-label={ui("Document outline")} className="flex h-full w-60 shrink-0 flex-col border-r bg-background">
      <div className="flex items-center gap-1 px-3 py-2">
        <h2 className="flex-1 text-sm font-semibold">{ui("Outline")}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={ui("Close outline")} title={ui("Close outline")} onClick={() => controller.setView({ outline: false })}><X /></Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {entries.length ? (
          <ol className="space-y-0.5">
            {entries.map((entry, index) => (
              <li key={`${entry.pos}:${entry.text}`}>
                <button
                  type="button"
                  aria-current={index === current ? 'location' : undefined}
                  onClick={() => { if (editor) selectRange(editor, entry.pos + 1) }}
                  className={cn(
                    'block w-full truncate rounded-md px-2 py-1 text-left text-sm hover:bg-accent',
                    index === current ? 'font-medium text-primary' : 'text-muted-foreground',
                    entry.level === minLevel && 'text-foreground',
                  )}
                  style={{ paddingLeft: `${0.5 + (entry.level - minLevel) * 0.9}rem` }}
                >
                  {entry.text}
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="px-2 py-4 text-xs text-muted-foreground">{ui("Headings you add to the document will appear here.")}</p>
        )}
      </div>
    </nav>
  )
}
