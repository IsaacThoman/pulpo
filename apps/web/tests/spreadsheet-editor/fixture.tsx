import { StrictMode, useRef, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import { ISheetDrawingService } from '@univerjs/sheets-drawing'
import { CommandType, ICommandService } from '@univerjs/core'
import '../../src/index.css'
import '../../src/i18n'
import { SPREADSHEET_ROOTS, Workbook, createWorkbook } from '@pulpo/office/spreadsheet'
import { SheetAssetStore, memoryAssetBackend } from '../../src/features/office/spreadsheet/assets'
import { useSpreadsheetWorkspace, type SpreadsheetWorkspaceOptions } from '../../src/features/office/spreadsheet/use-spreadsheet-workspace'
import { TooltipProvider } from '../../src/components/ui/tooltip'
import { MenuBar } from '../../src/features/office/chrome/MenuBar'
import { useOfficeShortcuts } from '../../src/features/office/chrome/use-office-shortcuts'
import type { SheetController } from '../../src/features/office/spreadsheet/univer/controller'
import { rangeBox } from '../../src/features/office/spreadsheet/univer/presence'
import { unclassifiedMutations } from '../../src/features/office/spreadsheet/univer/mutations'

// A spreadsheet editor on a Y.Doc shared with other tabs of this fixture over a BroadcastChannel
// (?room=…&peer=…). The first peer (?seed) creates the workbook; others wait for it.
const params = new URLSearchParams(location.search)
const room = params.get('room') ?? 'sheet'
const peer = params.get('peer') ?? 'a'
if (params.has('dark')) document.documentElement.classList.add('dark')
if (params.has('width')) document.documentElement.style.setProperty('--fixture-width', `${params.get('width')}px`)

const doc = new Y.Doc()
const awareness = new Awareness(doc)
awareness.setLocalStateField('user', { name: `Peer ${peer.toUpperCase()}`, color: peer === 'a' ? '#E91E63' : '#2E7D32' })
const channel = new BroadcastChannel(`spreadsheet-fixture-${room}`)
const REMOTE = 'remote'
// Document assets (images) live in memory, shared with the other pages like the server would.
const assetBlobs = new Map<string, Blob>()
// While paused (?offline), messages queue both ways, so tests can make concurrent edits.
let paused = false
const outbox: unknown[] = []
const inbox: MessageEvent[] = []
const post = (message: unknown) => (paused ? outbox.push(message) : channel.postMessage(message))
doc.on('update', (update: Uint8Array, origin: unknown) => {
  if (origin !== REMOTE) post({ type: 'update', update })
})
awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
  if (origin === REMOTE) return
  post({ type: 'awareness', update: encodeAwarenessUpdate(awareness, [...added, ...updated, ...removed]) })
})
const receive = (event: MessageEvent) => {
  const message = event.data as { type: string; update?: Uint8Array; sv?: Uint8Array }
  if (message.type === 'update' && message.update) Y.applyUpdate(doc, message.update, REMOTE)
  if (message.type === 'awareness' && message.update) applyAwarenessUpdate(awareness, message.update, REMOTE)
  if (message.type === 'asset') assetBlobs.set((message as unknown as { sha256: string }).sha256, (message as unknown as { blob: Blob }).blob)
  if (message.type === 'hello' && message.sv) {
    for (const [sha256, blob] of assetBlobs) channel.postMessage({ type: 'asset', sha256, blob })
    channel.postMessage({ type: 'update', update: Y.encodeStateAsUpdate(doc, message.sv) })
    channel.postMessage({ type: 'awareness', update: encodeAwarenessUpdate(awareness, [awareness.clientID]) })
  }
}
channel.onmessage = (event: MessageEvent) => (paused ? inbox.push(event) : receive(event))
if (params.has('seed')) createWorkbook(doc)
if (params.has('import')) {
  void fetch('/__fixture/import').then((response) => response.arrayBuffer()).then((state) => Y.applyUpdate(doc, new Uint8Array(state), REMOTE))
}
channel.postMessage({ type: 'hello', sv: Y.encodeStateVector(doc) })
channel.postMessage({ type: 'awareness', update: encodeAwarenessUpdate(awareness, [awareness.clientID]) })

const backend = memoryAssetBackend(assetBlobs)
const assets = new SheetAssetStore({
  ...backend,
  async put(sha256, blob) {
    await backend.put(sha256, blob)
    channel.postMessage({ type: 'asset', sha256, blob })
  },
})

declare global {
  interface Window {
    __sheet?: {
      doc: Y.Doc
      model: Workbook
      controller: SheetController | null
      awareness: Awareness
      /** Every mutation id Univer registered that the bridge neither syncs nor ignores. */
      unclassified: () => string[]
      hasImage: () => boolean
      ready: boolean
      pause: () => void
      resume: () => void
      /** A cell's centre in page coordinates. */
      cellBox: (row: number, col: number) => { x: number; y: number; width: number; height: number } | null
    }
  }
}

window.__sheet = {
  doc, model: new Workbook(doc), controller: null, awareness, ready: false,
  unclassified: () => {
    const controller = window.__sheet?.controller
    if (!controller) return ['no controller']
    const registry = (controller.univer.__getInjector().get(ICommandService) as unknown as { _commandRegistry: { _commandTypes: Map<string, number> } })._commandRegistry
    return unclassifiedMutations([...registry._commandTypes.entries()].filter(([, type]) => type === CommandType.MUTATION).map(([id]) => id))
  },
  hasImage: () => {
    const controller = window.__sheet?.controller
    const sheet = controller?.activeSheetId()
    if (!controller || !sheet) return false
    const service = controller.univer.__getInjector().get(ISheetDrawingService)
    const drawings = service.getDrawingData(controller.bridge.unitId, sheet)
    return Object.values(drawings ?? {}).some((drawing) => drawing.drawingType === 0)
  },
  pause: () => {
    paused = true
  },
  resume: () => {
    paused = false
    for (const message of outbox.splice(0)) channel.postMessage(message)
    for (const event of inbox.splice(0)) receive(event)
  },
  cellBox: (row: number, col: number) => {
    const controller = window.__sheet?.controller
    const container = document.querySelector('.pulpo-univer') as HTMLElement | null
    if (!controller || !container) return null
    let box: ReturnType<typeof rangeBox> = null
    try {
      box = rangeBox(controller, container, { startRow: row, endRow: row, startColumn: col, endColumn: col })
    } catch {
      // The grid's render unit is not up yet.
    }
    if (!box) return null
    const origin = container.getBoundingClientRect()
    return { x: origin.left + box.left + box.width / 2, y: origin.top + box.top + box.height / 2, width: box.width, height: box.height }
  },
}

export function SpreadsheetWorkspace(props: SpreadsheetWorkspaceOptions) {
  const workspace = useSpreadsheetWorkspace(props)
  const root = useRef<HTMLDivElement>(null)
  useOfficeShortcuts(root, workspace.shortcuts)
  return (
    <div ref={root} className="@container/office flex h-full min-h-0 flex-col">
      <TooltipProvider delayDuration={250}>
        <div className="flex shrink-0 items-center border-b bg-background px-2 py-0.5 sm:px-3"><MenuBar menus={workspace.menus} /></div>
        <div className="flex shrink-0 items-center gap-2 border-b bg-background/95 px-2 py-1 sm:px-3">{workspace.toolbar}</div>
      </TooltipProvider>
      <div className="relative min-h-0 flex-1">{workspace.body}</div>
    </div>
  )
}

const order = doc.getArray(SPREADSHEET_ROOTS.sheetOrder)
function subscribe(check: () => void) {
  order.observe(check)
  return () => order.unobserve(check)
}

export function Fixture() {
  const ready = useSyncExternalStore(subscribe, () => order.length > 0)
  if (!ready) return <p>Waiting for the workbook…</p>
  return (
    <div className="flex h-screen flex-col bg-background text-foreground" style={{ width: 'var(--fixture-width, 100vw)' }}>
      <SpreadsheetWorkspace
        doc={doc}
        awareness={awareness}
        user={{ id: `user-${peer}`, name: `Peer ${peer.toUpperCase()}` }}
        readOnly={params.has('readonly')}
        assets={assets}
        onController={(controller) => {
          window.__sheet!.controller = controller
          window.__sheet!.ready = Boolean(controller)
        }}
      />
    </div>
  )
}

createRoot(document.getElementById('root')!).render(params.has('nostrict') ? <Fixture /> : <StrictMode><Fixture /></StrictMode>)
