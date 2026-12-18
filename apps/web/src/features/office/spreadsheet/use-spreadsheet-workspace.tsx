/**
 * The spreadsheet editing workspace on a Y.Doc: Univer's surface (a lazy chunk), Pulpo's toolbar,
 * menus and shortcuts driving it, and the chart and shortcut dialogs. `SpreadsheetEditor` puts it
 * in the Office frame; tests mount `SpreadsheetWorkspace` on its own.
 */
import { Suspense, useCallback, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type * as Y from 'yjs'
import type { Awareness } from 'y-protocols/awareness'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { activeLocale, ui } from '@/i18n/ui'
import type { OfficeMenu } from '@/features/office/chrome/menu-model'
import { officeShortcutLabel, type OfficeShortcut } from '@/features/office/chrome/use-office-shortcuts'
import { OfficeBodySkeleton } from '@/features/office/OfficeEditorLoading'
import { GridBoundary, SheetSurface, ChartDialog } from './GridBoundary'
import type { ChartTarget } from './charts/ChartDialog'
import { printActiveSheet } from './print'
import { spreadsheetMenus } from './spreadsheet-menus'
import { SpreadsheetToolbar } from './SpreadsheetToolbar'
import type { SheetController } from './univer/controller'
import { EMPTY_STATE, type SheetUiState } from './univer/state'
import type { SheetAssets } from './univer/plugins'

export interface SpreadsheetWorkspaceOptions {
  doc: Y.Doc
  awareness?: Awareness | null
  user: { id: string; name: string }
  readOnly: boolean
  assets?: SheetAssets
  onController?: (controller: SheetController | null) => void
  onNotice?: (message: string) => void
  onFatal?: (error: unknown) => void
}

const noSubscribe = () => () => undefined
const emptyState = () => EMPTY_STATE

/** Keyboard shortcuts listed in Help (Univer handles the grid's own keys). */
const SHORTCUTS: ReadonlyArray<{ keys: () => string; label: () => string }> = [
  { keys: () => officeShortcutLabel({ key: 'Z', mod: true }), label: () => ui('Undo') },
  { keys: () => officeShortcutLabel({ key: 'Y', mod: true }), label: () => ui('Redo') },
  { keys: () => officeShortcutLabel({ key: 'B', mod: true }), label: () => ui('Bold') },
  { keys: () => officeShortcutLabel({ key: 'I', mod: true }), label: () => ui('Italic') },
  { keys: () => officeShortcutLabel({ key: 'U', mod: true }), label: () => ui('Underline') },
  { keys: () => officeShortcutLabel({ key: 'F', mod: true }), label: () => ui('Find') },
  { keys: () => officeShortcutLabel({ key: 'H', mod: true, shift: true }), label: () => ui('Find and replace') },
  { keys: () => officeShortcutLabel({ key: 'K', mod: true }), label: () => ui('Insert link') },
  { keys: () => officeShortcutLabel({ key: 'Enter', mod: true, shift: true }), label: () => ui('Enter as an array formula') },
  { keys: () => officeShortcutLabel({ key: '\\', mod: true }), label: () => ui('Clear formatting') },
  { keys: () => officeShortcutLabel({ key: 'P', mod: true }), label: () => ui('Print') },
  { keys: () => 'F2', label: () => ui('Edit the active cell') },
  { keys: () => officeShortcutLabel({ key: 'F2', shift: true }), label: () => ui('Insert note') },
  { keys: () => officeShortcutLabel({ key: 'M', mod: true, alt: true }), label: () => ui('Insert comment') },
  { keys: () => officeShortcutLabel({ key: ';', mod: true }), label: () => ui('Insert date') },
  { keys: () => 'Tab / Enter', label: () => ui('Move right / down') },
]

interface SpreadsheetWorkspace {
  controller: SheetController | null
  state: SheetUiState
  menus: OfficeMenu[]
  toolbar: ReactNode
  shortcuts: OfficeShortcut[]
  body: ReactNode
}

export function useSpreadsheetWorkspace(options: SpreadsheetWorkspaceOptions): SpreadsheetWorkspace {
  const [controller, setController] = useState<SheetController | null>(null)
  const [chart, setChart] = useState<ChartTarget | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [fatal, setFatal] = useState<string | null>(null)
  const state = useSyncExternalStore(controller?.subscribe ?? noSubscribe, controller?.getState ?? emptyState)
  const latest = useRef(options)
  latest.current = options
  const { readOnly } = options

  const onController = useCallback((next: SheetController | null) => {
    setController(next)
    latest.current.onController?.(next)
  }, [])
  const onEditChart = useCallback((sheetId: string, id: string) => setChart({ sheetId, id }), [])
  const onFatal = useCallback((error: unknown) => {
    setFatal(error instanceof Error ? error.message : String(error))
    latest.current.onFatal?.(error)
  }, [])

  const print = useCallback(() => controller && printActiveSheet(controller), [controller])
  const insertChart = useCallback(() => {
    const sheetId = controller?.activeSheetId()
    if (sheetId) setChart({ sheetId, id: null })
  }, [controller])
  const insertImage = useCallback(() => void controller?.run('sheet.command.insert-float-image'), [controller])

  const menus = useMemo(
    () => spreadsheetMenus(controller, state, readOnly, { print, insertChart, insertImage, showShortcuts: () => setShortcutsOpen(true) }),
    [controller, state, readOnly, print, insertChart, insertImage],
  )

  const shortcuts = useMemo<OfficeShortcut[]>(() => [
    // Excel's array formula entry; taken here so the side panel's ⌘⇧Enter (move to the main view)
    // does not also run while a cell is being edited.
    { key: 'Enter', mod: true, shift: true, inEditable: true, when: () => !readOnly && Boolean(controller?.isEditing()), run: () => controller?.commitEdit(true) },
    { key: 'p', mod: true, inEditable: true, when: () => Boolean(controller), run: () => controller && printActiveSheet(controller) },
    { key: '\\', mod: true, inEditable: true, when: () => Boolean(controller) && !readOnly && !controller?.isEditing(), run: () => void controller?.run('sheet.command.clear-selection-format') },
    { key: 'h', mod: true, shift: true, inEditable: true, when: () => Boolean(controller) && !readOnly, run: () => void controller?.run('ui.operation.open-replace-dialog') },
    { key: 'x', mod: true, shift: true, inEditable: true, when: () => Boolean(controller) && !readOnly && !controller?.isEditing(), run: () => void controller?.run('sheet.command.set-range-stroke') },
    { key: 'm', mod: true, alt: true, inEditable: true, when: () => Boolean(controller) && !readOnly, run: () => void controller?.run('sheet.operation.show-comment-modal') },
    { key: '/', mod: true, inEditable: true, run: () => setShortcutsOpen(true) },
  ], [controller, readOnly])

  const toolbar = <SpreadsheetToolbar controller={controller} state={state} readOnly={readOnly} onPrint={print} onInsertChart={insertChart} />

  const body = (
    <div className="absolute inset-0" data-spreadsheet-workspace>
      {fatal ? (
        <div role="alert" className="grid size-full place-items-center p-6 text-center text-sm text-muted-foreground">
          {ui('The spreadsheet could not be shown. Reload the page to try again.')}
        </div>
      ) : (
        <GridBoundary onFatal={onFatal}>
          <Suspense fallback={<OfficeBodySkeleton kind="spreadsheet" />}>
            <SheetSurface
              doc={options.doc}
              awareness={options.awareness}
              user={options.user}
              locale={activeLocale()}
              readOnly={readOnly}
              assets={options.assets}
              onController={onController}
              onEditChart={onEditChart}
              onNotice={options.onNotice}
              onFatal={onFatal}
            />
          </Suspense>
        </GridBoundary>
      )}
      {controller && chart && !readOnly && <Suspense fallback={null}><ChartDialog controller={controller} target={chart} onClose={() => setChart(null)} /></Suspense>}
      <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{ui('Keyboard shortcuts')}</DialogTitle>
            <DialogDescription>{ui('Excel and Google Sheets shortcuts work in the grid too.')}</DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
            {SHORTCUTS.map((entry) => (
              <div key={entry.label()} className="contents">
                <dt className="font-mono text-xs text-muted-foreground">{entry.keys()}</dt>
                <dd>{entry.label()}</dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
    </div>
  )
  return { controller, state, menus, toolbar, shortcuts, body }
}
