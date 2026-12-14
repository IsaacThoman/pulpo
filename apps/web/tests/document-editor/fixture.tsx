import { StrictMode, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { initializeDocument, readDocumentModel } from '@pulpo/office/document'
import '../../src/index.css'
import '../../src/i18n'
import { TooltipProvider } from '../../src/components/ui/tooltip'
import { MenuBar } from '../../src/features/office/chrome/MenuBar'
import { ModeSwitch } from '../../src/features/office/chrome/ModeSwitch'
import type { OfficeEditMode } from '../../src/features/office/chrome/modes'
import { useOfficeShortcuts } from '../../src/features/office/chrome/use-office-shortcuts'
import { MemoryDocumentAssets, ServerDocumentAssets } from '../../src/features/office/document/assets'
import { useDocumentWorkbench } from '../../src/features/office/document/DocumentWorkbench'
import { sessionColor } from '../../src/features/files/editor/presence'
import DocumentPreview from '../../src/features/office/document/DocumentPreview'

// The document editor without a server: each tab holds a Y.Doc, and tabs of the same `room`
// exchange updates over a BroadcastChannel, like two people editing one document. `?seed`
// creates the document; other tabs load it from the tab that has it.
const params = new URLSearchParams(location.search)
if (params.has('dark')) document.documentElement.classList.add('dark')
const room = params.get('room') ?? 'default'
const userName = params.get('user') ?? 'Alice'
const width = params.get('width')

const doc = new Y.Doc()
const awareness = new Awareness(doc)
const channel = new BroadcastChannel(`pulpo-document-${room}`)
const REMOTE = Symbol('remote')
const toArray = (update: Uint8Array) => Array.from(update)

doc.on('update', (update: Uint8Array, origin: unknown) => {
  if (origin !== REMOTE) channel.postMessage({ type: 'update', update: toArray(update) })
})
awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
  if (origin === REMOTE) return
  channel.postMessage({ type: 'awareness', update: toArray(encodeAwarenessUpdate(awareness, [...added, ...updated, ...removed])) })
})

let ready: () => void
const loaded = new Promise<void>((resolve) => { ready = resolve })
channel.onmessage = (event: MessageEvent<{ type: string; update?: number[] }>) => {
  const message = event.data
  if (message.type === 'update' && message.update) {
    Y.applyUpdate(doc, Uint8Array.from(message.update), REMOTE)
    if (doc.getXmlFragment('body').length) ready()
  } else if (message.type === 'hello') {
    if (doc.getXmlFragment('body').length) channel.postMessage({ type: 'update', update: toArray(Y.encodeStateAsUpdate(doc)) })
    channel.postMessage({ type: 'awareness', update: toArray(encodeAwarenessUpdate(awareness, [...awareness.getStates().keys()])) })
  } else if (message.type === 'awareness' && message.update) {
    applyAwarenessUpdate(awareness, Uint8Array.from(message.update), REMOTE)
  }
}
if (params.has('seed') || params.has('preview')) {
  initializeDocument(doc)
  ready!()
} else {
  channel.postMessage({ type: 'hello' })
}

const assets = params.has('serverAssets')
  ? new ServerDocumentAssets('fixture', userName)
  : new MemoryDocumentAssets()
// Tests read the document and drive the editor through this.
;(window as unknown as { pulpoDocument: unknown }).pulpoDocument = {
  doc,
  awareness,
  Y,
  assets,
  /** The document model (plain JSON), for exporting it as `.docx` in the test. */
  model: () => readDocumentModel(doc),
}

/** `?preview`: the read-only preview of `.docx` bytes handed to `window.showPreview`. */
export function PreviewFixture() {
  const [file, setFile] = useState<Uint8Array | null>(null)
  const [unsupported, setUnsupported] = useState<string | null>(null)
  useEffect(() => {
    ;(window as unknown as { showPreview: unknown }).showPreview = (bytes: number[]) => setFile(Uint8Array.from(bytes))
  }, [])
  const loadFile = useCallback(async () => file!, [file])
  const onUnsupported = useCallback((reason: string) => setUnsupported(reason), [])
  if (unsupported) return <p data-preview-unsupported={unsupported}>{unsupported}</p>
  if (!file) return <p data-preview-waiting>…</p>
  return (
    <TooltipProvider>
      <div className="h-screen bg-background text-foreground" style={{ width: width ? `${width}px` : undefined }}>
        <DocumentPreview node={{ id: 'preview', name: 'Preview.docx' } as never} loadFile={loadFile} onUnsupported={onUnsupported} />
      </div>
    </TooltipProvider>
  )
}

export function Fixture() {
  const [mode, setMode] = useState<OfficeEditMode>((params.get('mode') as OfficeEditMode | null) ?? 'editing')
  const [notice, setNotice] = useState<string | null>(null)
  const workbench = useDocumentWorkbench({
    doc,
    awareness,
    assets,
    user: { name: userName, color: sessionColor(doc.clientID), id: userName.toLowerCase() },
    mode,
    editable: !params.has('readonly'),
    title: 'Fixture document',
    onError: setNotice,
    dictationEnabled: false,
    panel: params.has('panel'),
  })
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  useOfficeShortcuts({ current: root }, workbench.shortcuts)
  useEffect(() => {
    ;(window as unknown as { pulpoEditor: unknown }).pulpoEditor = workbench.controller.editor
  }, [workbench.controller.editor])
  return (
    <TooltipProvider>
      <div ref={setRoot} data-office-editor="document" className="@container/office flex h-screen flex-col bg-background text-foreground" style={{ width: width ? `${width}px` : undefined }}>
        <header className="flex items-center gap-1.5 border-b px-4 py-1.5">
          <span className="min-w-0 flex-1 truncate text-lg font-semibold">{workbench.controller.options.title}</span>
          {workbench.headerActions}
          <ModeSwitch mode={mode} onChange={setMode} />
        </header>
        {notice && <div role="alert" className="border-b px-4 py-1 text-sm text-destructive">{notice}</div>}
        <div className="flex shrink-0 items-center border-b px-2 py-0.5"><MenuBar menus={workbench.menus} /></div>
        {workbench.toolbar && <div className="flex shrink-0 items-center border-b px-2 py-1">{workbench.toolbar}</div>}
        <div className="relative min-h-0 flex-1">{workbench.body}</div>
      </div>
    </TooltipProvider>
  )
}

void loaded.then(() => {
  createRoot(document.getElementById('root')!).render(<StrictMode>{params.has('preview') ? <PreviewFixture /> : <Fixture />}</StrictMode>)
})
