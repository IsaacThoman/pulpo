import type { FileNode } from '@pulpo/contracts'
import previewUrl from '../../../../packages/office/fixtures/pptx/01-layouts-4x3.pptx?url'
import PresentationPreview from '../../src/features/office/presentation/PresentationPreview'
import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness'
import '../../src/index.css'
import '../../src/i18n'
import { deckRoots, initializeDeck, readDeck, readParagraphs } from '@pulpo/office/presentation'
import { TooltipProvider } from '../../src/components/ui/tooltip'
import { MenuBar } from '../../src/features/office/chrome/MenuBar'
import { useOfficeShortcuts } from '../../src/features/office/chrome/use-office-shortcuts'
import { MemoryAssetStore } from '../../src/features/office/presentation/assets'
import type { PresentationController } from '../../src/features/office/presentation/controller'
import { textFragment } from '../../src/features/office/presentation/model/ops'
import { usePresentationWorkspace } from '../../src/features/office/presentation/use-presentation-workspace'

// A presentation editor on a Y.Doc shared with other tabs of this fixture over a BroadcastChannel
// (?room=…&peer=…). The first peer (?seed) creates the deck; others wait for it. ?readonly views.
const params = new URLSearchParams(location.search)
const room = params.get('room') ?? 'deck'
const peer = params.get('peer') ?? 'a'
if (params.has('dark')) document.documentElement.classList.add('dark')

const doc = new Y.Doc()
const awareness = new Awareness(doc)
const channel = new BroadcastChannel(`presentation-fixture-${room}`)
const REMOTE = 'remote'
doc.on('update', (update: Uint8Array, origin: unknown) => {
  if (origin !== REMOTE) channel.postMessage({ type: 'update', update })
})
awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
  if (origin === REMOTE) return
  channel.postMessage({ type: 'awareness', update: encodeAwarenessUpdate(awareness, [...added, ...updated, ...removed]) })
})
channel.onmessage = (event: MessageEvent) => {
  const message = event.data as { type: string; update?: Uint8Array; sv?: Uint8Array }
  if (message.type === 'update' && message.update) Y.applyUpdate(doc, message.update, REMOTE)
  if (message.type === 'awareness' && message.update) applyAwarenessUpdate(awareness, message.update, REMOTE)
  if (message.type === 'hello' && message.sv) {
    channel.postMessage({ type: 'update', update: Y.encodeStateAsUpdate(doc, message.sv) })
    channel.postMessage({ type: 'awareness', update: encodeAwarenessUpdate(awareness, [awareness.clientID]) })
  }
}
if (params.has('seed')) initializeDeck(doc)
channel.postMessage({ type: 'hello', sv: Y.encodeStateVector(doc) })

const assets = new MemoryAssetStore()

declare global {
  interface Window {
    __deck?: {
      doc: Y.Doc
      controller: PresentationController | null
      ready: boolean
      deck: () => ReturnType<typeof readDeck>
      /** The text of a shape (or the notes, with no element id) on a slide. */
      text: (slideId: string, elementId?: string) => string
      /** Where an element is drawn on the stage, in page coordinates. */
      box: (elementId: string) => { x: number; y: number; width: number; height: number } | null
    }
  }
}

window.__deck = {
  doc,
  controller: null,
  ready: false,
  deck: () => readDeck(doc),
  text: (slideId, elementId) => {
    const fragment = textFragment(doc, elementId ? { slideId, elementId } : { slideId, notes: true }, { create: false })
    return fragment ? readParagraphs(fragment).map((paragraph) => paragraph.runs.map((run) => (run.kind === 'break' ? '\n' : run.text)).join('')).join('\n') : ''
  },
  box: (elementId) => {
    const drawn = [...document.querySelectorAll<HTMLElement>('[data-stage] [data-element-id]')].filter((element) => element.dataset.elementId === elementId)
    const element = drawn.at(-1)
    if (!element) return null
    const rect = element.getBoundingClientRect()
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  },
}

export function Editor() {
  const root = useRef<HTMLDivElement>(null)
  const workspace = usePresentationWorkspace({
    doc,
    docId: `fixture-${room}`,
    assets,
    awareness,
    user: { name: `Peer ${peer.toUpperCase()}`, color: peer === 'a' ? '#E91E63' : '#2E7D32' },
    editable: !params.has('readonly'),
  })
  useOfficeShortcuts(root, workspace.shortcuts)
  window.__deck!.controller = workspace.controller
  window.__deck!.ready = true
  return (
    <div ref={root} data-office-editor="presentation" className="@container/office flex h-screen flex-col bg-background text-foreground">
      <TooltipProvider delayDuration={250}>
        <div className="flex shrink-0 items-center border-b px-2 py-0.5">
          <MenuBar menus={workspace.menus} />
          {workspace.headerActions}
        </div>
        <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1">{workspace.toolbar}</div>
      </TooltipProvider>
      <div className="relative min-h-0 flex-1">{workspace.body}</div>
    </div>
  )
}

export function Fixture() {
  const [ready, setReady] = useState(() => deckRoots(doc).slides.size > 0)
  useEffect(() => {
    if (ready) return
    const slides = deckRoots(doc).slides
    const check = () => {
      if (slides.size > 0) setReady(true)
    }
    slides.observe(check)
    check()
    return () => slides.unobserve(check)
  }, [ready])
  return ready ? <Editor /> : <p>Waiting for the deck…</p>
}

const preview = (
  <div className="h-screen">
    <PresentationPreview
      node={{ id: 'preview', name: 'Preview.pptx', kind: 'blob' } as FileNode}
      loadFile={async () => new Uint8Array(await (await fetch(previewUrl)).arrayBuffer())}
      onUnsupported={(reason) => { throw new Error(reason) }}
    />
  </div>
)
createRoot(document.getElementById('root')!).render(<StrictMode>{params.has('preview') ? preview : <Fixture />}</StrictMode>)
