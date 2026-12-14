// @vitest-environment node
import { applyMarkdownToYDoc, applyNodeToYDoc, mergeMarkdown, ydocToMarkdown, ydocToNode } from '@pulpo/client-core/doc-schema'
// @ts-expect-error jsdom ships without type declarations; the test needs only its constructor.
import { JSDOM as UntypedJSDOM } from 'jsdom'
import { afterEach, describe, expect, it } from 'vitest'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { EditorBridge } from './bridge'
import { buildDocEditorPage } from '../../../../scripts/build-doc-editor.mjs'
import { EDITOR_PROTOCOL_VERSION, CHUNK_SIZE, type HostMessage, type EditorTheme } from './protocol'
import { EDITOR_PAGES } from './editorPages.generated'
import { DOC_KINDS, type DocKind } from '@pulpo/contracts/doc-kinds'
import { base64ToBytes, bytesToBase64 } from './base64'

const markdownPage = await buildDocEditorPage('markdown')


interface PageWindow extends Window { close(): void }
const JSDOM = UntypedJSDOM as new (html: string, options: {
  runScripts: 'dangerously'
  pretendToBeVisual: boolean
  beforeParse: (window: PageWindow & typeof globalThis) => void
}) => { window: PageWindow }

const theme: EditorTheme = {
  dark: false, background: '#fff', foreground: '#000', muted: '#eee', mutedForeground: '#666', border: '#ddd',
  primary: '#00f', code: '#eee', codeForeground: '#000', fontSize: 17, bottomPadding: 0,
}

/** The built editor page in jsdom, wired to a bridge with asynchronous delivery like the real web view. */
class Page {
  readonly dom: { window: PageWindow }
  private readonly toHost: string[] = []
  private readonly toPage: string[] = []

  constructor(private readonly bridge: EditorBridge) {
    this.dom = new JSDOM(markdownPage.html, {
      runScripts: 'dangerously',
      pretendToBeVisual: true,
      beforeParse: (window) => {
        (window as unknown as { webkit: unknown }).webkit = {
          messageHandlers: { pulpoEditor: { postMessage: (message: string) => this.toHost.push(message) } },
        }
        // jsdom has no layout; ProseMirror measures for scrolling.
        window.Element.prototype.scrollIntoView = () => {}
        window.document.elementFromPoint = () => null
        window.Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList
        window.Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }) as DOMRect
      },
    })
  }

  /** What the bridge sends; delivered on `flush`. */
  readonly send = (message: string) => { this.toPage.push(message) }

  deliverToHost(): void {
    for (const message of this.toHost.splice(0)) this.bridge.receive(message)
  }

  deliverToPage(): void {
    for (const message of this.toPage.splice(0)) (this.dom.window as unknown as { pulpoEditor: { receive(message: string): void } }).pulpoEditor.receive(message)
  }

  /** Delivers queued messages both ways until both sides are quiet. */
  flush(): void {
    for (let round = 0; round < 50 && (this.toHost.length || this.toPage.length); round += 1) {
      this.deliverToHost()
      this.deliverToPage()
    }
  }

  get window() {
    return this.dom.window as unknown as Window & { pulpoEditorState(): string | null }
  }

  close(): void {
    this.dom.window.close()
  }
}

const pages: Page[] = []
afterEach(() => { for (const page of pages.splice(0)) page.close() })

function open(markdown = '', options: Partial<{ schemaVersion: number; editable: boolean }> = {}) {
  const doc = new Y.Doc()
  if (markdown) applyMarkdownToYDoc(doc, markdown)
  const awareness = new Awareness(doc)
  awareness.setLocalStateField('user', { name: 'Pulpo on iPhone', color: '#123456' })
  let page!: Page
  const resolved: number[] = []
  const bridge = new EditorBridge({
    kind: 'markdown',
    doc,
    awareness,
    send: (message) => page.send(message),
    editable: options.editable ?? true,
    placeholder: 'Start writing…',
    user: { name: 'Pulpo on iPhone', color: '#123456' },
    theme,
    schemaVersion: options.schemaVersion ?? markdownPage.page.schemaVersion,
    onResolved: () => resolved.push(Date.now()),
    onError: (message) => { throw new Error(`editor error: ${message}`) },
  })
  page = new Page(bridge)
  pages.push(page)
  page.flush()
  return { doc, awareness, bridge, get page() { return page }, resolved, reload: (beforeLoaded?: () => void) => {
    bridge.reset()
    page.close()
    page = new Page(bridge)
    pages.push(page)
    if (beforeLoaded) {
      // `ready` reaches the app, its `init` reaches the page; the page's `loaded` is still on its way.
      page.deliverToHost()
      page.deliverToPage()
      beforeLoaded()
    }
    page.flush()
    return page
  } }
}

async function exported(bridge: EditorBridge, page: Page): Promise<string> {
  const promise = bridge.exportMarkdown()
  page.flush()
  return (await promise).trim()
}

describe('editor bridge with the built editor', () => {
  it('loads the app copy into the editor and exports it back', async () => {
    const { bridge, page } = open('# Plan\n\n- one\n- two')
    expect(bridge.getState().loaded).toBe(true)
    expect(bridge.getState().formatting?.editable).toBe(true)
    expect(await exported(bridge, page)).toBe('# Plan\n\n- one\n- two')
  })

  it('carries editor commands into the app copy as local edits', () => {
    const { doc, bridge, page } = open('Hello')
    const origins: unknown[] = []
    doc.on('update', (_update: Uint8Array, origin: unknown) => origins.push(origin))
    bridge.focus('end')
    bridge.format('heading2')
    page.flush()
    expect(ydocToMarkdown(doc).trim()).toBe('## Hello')
    expect(origins).toContain(bridge.origin)
    expect(bridge.getState().formatting?.active).toContain('heading2')
  })

  it('shows remote updates, including ones that arrive before the editor loaded', async () => {
    const { doc, bridge, page, reload } = open('First')
    const remote = new Y.Doc()
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc))
    applyMarkdownToYDoc(remote, 'First\n\nSecond from another device')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)), 'remote')
    page.flush()
    expect(await exported(bridge, page)).toBe('First\n\nSecond from another device')

    const next = reload(() => {
      applyMarkdownToYDoc(remote, 'First\n\nSecond from another device\n\nThird')
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)), 'remote')
    })
    expect(await exported(bridge, next)).toBe('First\n\nSecond from another device\n\nThird')
  })

  it('keeps every edit across a reload and merges the final state pulled from a closing page', async () => {
    const { doc, bridge, reload } = open('Draft')
    let page = reload()
    bridge.focus('end')
    bridge.format('bold')
    page.flush()
    page = reload()
    expect(await exported(bridge, page)).toBe('Draft')
    // An edit the page made but whose message never arrived, as when its view is torn down.
    const lost = page.window.pulpoEditorState
    const editorDoc = new Y.Doc()
    Y.applyUpdate(editorDoc, Y.encodeStateAsUpdate(doc))
    applyMarkdownToYDoc(editorDoc, 'Draft\n\nTyped while closing')
    page.window.pulpoEditorState = () => Buffer.from(Y.encodeStateAsUpdate(editorDoc)).toString('base64')
    bridge.mergeFinalState(page.window.pulpoEditorState())
    page.window.pulpoEditorState = lost
    expect(ydocToMarkdown(doc).trim()).toBe('Draft\n\nTyped while closing')
  })

  it('drains queued edits until the page acknowledges Reading mode, then rejects edits', () => {
    const { bridge, page, doc } = open('Draft')
    bridge.focus('end')
    bridge.format('heading1')
    page.deliverToPage()
    bridge.setEditable(false)
    page.flush()
    expect(ydocToMarkdown(doc).trim()).toBe('# Draft')
    expect(bridge.getState().formatting?.editable).toBe(false)
    const rogue = new Y.Doc()
    Y.applyUpdate(rogue, Y.encodeStateAsUpdate(doc))
    applyMarkdownToYDoc(rogue, 'Unexpected')
    bridge.receive(JSON.stringify({ type: 'update', session: 1, update: bytesToBase64(Y.encodeStateAsUpdate(rogue)) }))
    expect(ydocToMarkdown(doc).trim()).toBe('# Draft')
  })

  it('reassembles large live and catch-up updates in the built page', () => {
    const { doc, page, reload } = open('Draft')
    const payload = new Uint8Array(500_000).fill(21)
    const check = (view: Page, key: string) => {
      const copy = new Y.Doc()
      Y.applyUpdate(copy, base64ToBytes(view.window.pulpoEditorState()!))
      expect(Buffer.compare(copy.getMap('payload').get(key) as Uint8Array, payload)).toBe(0)
    }
    doc.getMap('payload').set('live', payload)
    page.flush()
    check(page, 'live')
    check(reload(() => doc.getMap('payload').set('catchup', payload)), 'catchup')
  })

  it('waits for pending page edits before a server-side export', async () => {
    const { bridge, page } = open('Draft')
    const barrier = bridge.flush()
    page.flush()
    await expect(barrier).resolves.toBeUndefined()
    const interrupted = bridge.flush()
    bridge.reset()
    await expect(interrupted).rejects.toThrow('reloaded')
  })

  it('reviews suggestions through the editor, so its undo covers them', async () => {
    const { doc, bridge, page, resolved } = open('The quick fox.')
    const merged = mergeMarkdown(ydocToNode(doc), 'The quick brown fox.', { mode: 'suggest', changeId: 'change-1' })
    applyNodeToYDoc(doc, merged.doc, 'remote')
    page.flush()
    expect(bridge.getState().suggestions.count).toBe(1)
    bridge.review('next')
    page.flush()
    expect(bridge.getState().suggestions.active).toMatchObject({ changeId: 'change-1', summary: { kind: 'add', inserted: 'brown' } })
    bridge.review('accept')
    page.flush()
    expect(bridge.getState().suggestions.count).toBe(0)
    expect(resolved.length).toBeGreaterThan(0)
    expect(ydocToMarkdown(doc).trim()).toBe('The quick brown fox.')
    bridge.format('undo')
    page.flush()
    expect(bridge.getState().suggestions.count).toBe(1)
    expect(await exported(bridge, page)).toBe('The quick fox.')
  })

  it('shows other sessions\' carets, never its own, and clears its cursor when closed', async () => {
    const { doc, awareness, bridge, page } = open('Hello world')
    // The sync plugin maps the document to Yjs in a timeout after the view mounts.
    await new Promise((resolve) => setTimeout(resolve, 20))
    const text = (doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText
    const at = (index: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, index))
    // A peer on the web, and this session's own cursor (set from the editor's reports).
    const peer = new Y.Doc().clientID
    awareness.states.set(peer, { user: { name: 'Safari on macOS', color: '#ff0000' }, cursor: { anchor: at(5), head: at(5) } })
    awareness.meta.set(peer, { clock: 1, lastUpdated: Date.now() })
    awareness.emit('update', [{ added: [peer], updated: [], removed: [] }, 'remote'])
    awareness.setLocalStateField('cursor', { anchor: at(1), head: at(1) })
    page.flush()
    await new Promise((resolve) => setTimeout(resolve, 20))
    const labels = [...page.window.document.querySelectorAll('.collaboration-carets__label')].map((label) => label.textContent)
    expect(labels).toEqual(['Safari on macOS'])
    bridge.destroy()
    expect((awareness.getLocalState() as { cursor?: unknown }).cursor).toBeNull()
  })

  it('refuses a page built for another schema and stays read only when asked', () => {
    const outdated = open('Text', { schemaVersion: markdownPage.page.schemaVersion + 1 })
    expect(outdated.bridge.getState()).toMatchObject({ incompatible: true, loaded: false })
    const readOnly = open('Text', { editable: false })
    expect(readOnly.bridge.getState().formatting?.editable).toBe(false)
    readOnly.bridge.format('bold')
    readOnly.page.flush()
    expect(ydocToMarkdown(readOnly.doc).trim()).toBe('Text')
  })

  it('shows one page\'s edits in another page open on the same document', async () => {
    const first = open('Shared')
    // A second editor on the same app copy (e.g. the same document opened again from a folder).
    let second!: Page
    const bridge = new EditorBridge({
      kind: 'markdown',
      doc: first.doc,
      awareness: first.awareness,
      send: (message) => second.send(message),
      editable: true,
      placeholder: '',
      user: { name: 'Pulpo on iPhone', color: '#123456' },
      theme,
      schemaVersion: markdownPage.page.schemaVersion,
    })
    second = new Page(bridge)
    pages.push(second)
    second.flush()
    first.bridge.focus('end')
    first.bridge.format('heading1')
    first.page.flush()
    second.flush()
    expect(await exported(bridge, second)).toBe('# Shared')
  })
})

describe('native page protocol v2', () => {
  function connect(kind: DocKind, asset?: (sha: string) => Promise<string>) {
    const doc = new Y.Doc()
    const awareness = new Awareness(doc)
    const messages: HostMessage[] = []
    const schemaVersion = EDITOR_PAGES[kind].schemaVersion
    const bridge = new EditorBridge({
      kind, schemaVersion, asset, doc, awareness, theme, editable: true, placeholder: '',
      user: { name: 'Mobile', color: '#123456' }, send: (data) => messages.push(JSON.parse(data)),
    })
    const ready = () => bridge.receive(JSON.stringify({ type: 'ready', protocolVersion: EDITOR_PROTOCOL_VERSION, schemaVersion, kind }))
    return { doc, bridge, ready, messages, close() { bridge.destroy(); awareness.destroy(); doc.destroy() } }
  }

  it.each(DOC_KINDS)('opens only the %s page and ignores stale events', (kind) => {
    const { bridge, ready, messages, close } = connect(kind)
    bridge.receive(JSON.stringify({ type: 'ready', kind: 'wrong', protocolVersion: 2, schemaVersion: EDITOR_PAGES[kind].schemaVersion }))
    expect(bridge.getState().incompatible).toBe(true)
    expect(messages).toHaveLength(0)
    ready()
    expect(messages[0]).toMatchObject({ type: 'init', kind, session: 1 })
    ready()
    bridge.receive(JSON.stringify({ type: 'loaded', session: 1 }))
    expect(bridge.getState().loaded).toBe(false)
    bridge.receive(JSON.stringify({ type: 'loaded', session: 2 }))
    bridge.command('bold')
    expect(messages.at(-1)).toMatchObject({ type: 'command', command: 'bold', session: 2 })
    close()
  })

  it('splits a workbook across ordered, bounded messages and merges final edits once', () => {
    const { doc, bridge, ready, messages, close } = connect('spreadsheet')
    const payload = new Uint8Array(700_000).fill(23)
    doc.getMap('workbook').set('data', payload)
    ready()
    const parts = messages.filter((message) => message.type === 'initChunk')
    expect(messages[0]).toMatchObject({ type: 'init', update: '', chunks: 2 })
    expect(parts.map((part) => part.index)).toEqual([0, 1])
    expect(messages.every((message) => JSON.stringify(message).length <= 512 * 1024)).toBe(true)
    const replica = new Y.Doc()
    Y.applyUpdate(replica, base64ToBytes(parts.map((part) => part.data).join('')))
    expect(Buffer.compare(replica.getMap('workbook').get('data') as Uint8Array, payload)).toBe(0)
    replica.getArray('sheetOrder').push(['sheet'])
    const final = bytesToBase64(Y.encodeStateAsUpdate(replica))
    bridge.mergeFinalState(final)
    bridge.mergeFinalState(final)
    expect(doc.getArray('sheetOrder').toArray()).toEqual(['sheet'])
    replica.getMap('slides').set('invalid', true)
    bridge.mergeFinalState(bytesToBase64(Y.encodeStateAsUpdate(replica)))
    expect(doc.share.has('slides')).toBe(false)
    bridge.setEditable(false)
    replica.getArray('sheetOrder').push(['unsolicited'])
    bridge.mergeFinalState(bytesToBase64(Y.encodeStateAsUpdate(replica, Y.encodeStateVector(doc))))
    expect(doc.getArray('sheetOrder').length).toBe(1)
    close()
  })

  it('bounds live and sync messages and survives a malformed state vector', () => {
    const { ready, bridge, doc, messages, close } = connect('spreadsheet')
    ready()
    bridge.receive(JSON.stringify({ type: 'loaded', session: 1 }))
    const sync = (stateVector: string) => bridge.receive(JSON.stringify({ type: 'sync', session: 1, stateVector }))
    messages.length = 0
    sync('////')
    expect(messages).toEqual([])
    doc.getMap('workbook').set('data', new Uint8Array(700_000))
    sync('AA==')
    expect(messages.map((part) => part.type === 'updateChunk' && part.index)).toEqual([0, 1, 0, 1])
    expect(messages.every((message) => JSON.stringify(message).length <= 512 * 1024)).toBe(true)
    close()
  })

  it('relays assets by digest only, in chunks, and drops replies after a reload', async () => {
    const data = 'data:image/png;base64,' + 'A'.repeat(CHUNK_SIZE)
    const requests: string[] = []
    const { ready, bridge, messages, close } = connect('presentation', async (sha) => { requests.push(sha); return data })
    const request = (sha256: string) => bridge.receive(JSON.stringify({ type: 'assetRequest', session: 1, sha256 }))
    const sha = 'a'.repeat(64)
    ready()
    request('../image.png')
    request(sha)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(requests).toEqual([sha])
    const parts = messages.filter((message) => message.type === 'assetResponse')
    expect(parts.map((part) => part.done)).toEqual([false, true])
    expect(parts.map((part) => part.data).join('')).toBe(data)
    request(sha)
    ready()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(messages.filter((message) => message.type === 'assetResponse')).toHaveLength(2)
    close()
  })
})
