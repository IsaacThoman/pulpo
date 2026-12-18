import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import Collaboration from '@tiptap/extension-collaboration'
import { Extension } from '@tiptap/core'
import { DOMSerializer } from '@tiptap/pm/model'
import { EditorContent, Editor } from '@tiptap/react'
import type * as Y from 'yjs'
import { createDocumentExtensions, documentSchema, fragmentToNode } from '@pulpo/office/document'
import { ui } from '@/i18n/ui'
import type { DocumentAssets } from '../assets'
import { OutlineStore, withNodeViews } from '../editor/extensions'
import { renderLatex, type NodeViewContext } from '../editor/node-views'
import type { PageLayoutStore } from '../editor/pagination'

export interface StoryPage {
  number: number
  total: number
}

/** Fills in what the serialized HTML leaves out: images, equations, page numbers. */
function hydrate(element: HTMLElement, assets: DocumentAssets, page: StoryPage | null): void {
  for (const image of element.querySelectorAll<HTMLImageElement>('img[data-asset]')) {
    const asset = image.dataset.asset!
    image.style.maxWidth = '100%'
    void assets.url(asset).then((url) => { if (image.isConnected) image.src = url }).catch(() => undefined)
  }
  for (const math of element.querySelectorAll<HTMLElement>('[data-type="inline-math"], [data-type="block-math"]')) {
    renderLatex(math, math.textContent ?? '', math.dataset.type === 'block-math', '')
  }
  for (const field of element.querySelectorAll<HTMLElement>('.pulpo-field')) {
    if (field.dataset.field === 'page' && page) field.textContent = String(page.number)
    if (field.dataset.field === 'pages' && page) field.textContent = String(page.total)
  }
}

/**
 * A header, footer, or note shown read-only (every page but the one being edited): rendered from
 * its fragment and kept current as it changes.
 */
export function StaticStory({ fragment, assets, page, onHeight, className }: {
  fragment: Y.XmlFragment | null
  assets: DocumentAssets
  page: StoryPage | null
  onHeight?: (height: number) => void
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [version, setVersion] = useState(0)
  useEffect(() => {
    if (!fragment) return
    const bump = () => setVersion((value) => value + 1)
    fragment.observeDeep(bump)
    return () => fragment.unobserveDeep(bump)
  }, [fragment])

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    element.replaceChildren()
    if (!fragment) return
    try {
      const schema = documentSchema()
      const node = fragmentToNode(fragment, schema)
      element.append(DOMSerializer.fromSchema(schema).serializeFragment(node.content))
      hydrate(element, assets, page)
    } catch {
      // Malformed collaborative fragment: leave empty rather than crashing the editor tree.
      element.replaceChildren()
    }
  }, [fragment, assets, page?.number, page?.total, version]) // eslint-disable-line react-hooks/exhaustive-deps

  const heightRef = useRef(onHeight)
  heightRef.current = onHeight
  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => heightRef.current?.(element.offsetHeight))
    observer.observe(element)
    heightRef.current?.(element.offsetHeight)
    return () => observer.disconnect()
  }, [])

  return <div ref={ref} className={className} />
}

/**
 * A header, footer, or note being edited: its own small editor on its fragment, with its own
 * undo history. Escape (or a click in the body) leaves it.
 */
export function StoryEditor({ fragment, assets, layout, page, label, onExit, onHeight, editable }: {
  fragment: Y.XmlFragment
  assets: DocumentAssets
  layout: PageLayoutStore
  page: StoryPage | null
  label: string
  onExit: () => void
  onHeight?: (height: number) => void
  editable: boolean
}) {
  const [editor, setEditor] = useState<Editor | null>(null)
  const exit = useRef(onExit)
  exit.current = onExit
  const pageRef = useRef<StoryPage | null>(page)
  const pageListeners = useRef(new Set<() => void>())

  useEffect(() => {
    pageRef.current = page
    for (const listener of pageListeners.current) listener()
  }, [page?.number, page?.total]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const listeners = pageListeners.current
    const context: NodeViewContext = {
      assets,
      layout,
      labels: {
        pageBreak: ui("Page break"),
        sectionBreak: () => ui("Section break (next page)"),
        tableOfContents: ui("Table of contents"),
        tableOfContentsEmpty: '',
        equation: ui("Equation"),
        emptyEquation: ui("Empty equation"),
        preserved: (text) => text ?? ui("Content kept from the original file"),
        uploading: () => '',
        uploadFailed: ui("Upload failed"),
        imageMissing: ui("Image unavailable"),
        resizeImage: ui("Resize image"),
      },
      editEquation: () => undefined,
      sectionStart: () => 'nextPage',
      page: () => pageRef.current ?? undefined,
      subscribePage: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    }
    const instance = new Editor({
      extensions: [
        ...withNodeViews(createDocumentExtensions(), context, new OutlineStore()),
        Collaboration.configure({ fragment }),
        Extension.create({
          name: 'storyKeys',
          addKeyboardShortcuts: () => ({ Escape: () => { exit.current(); return true } }),
        }),
      ],
      editable,
      autofocus: 'end',
      editorProps: { attributes: { 'aria-label': label, role: 'textbox', 'aria-multiline': 'true' } },
    })
    setEditor(instance)
    return () => {
      setEditor(null)
      instance.destroy()
    }
  }, [fragment, assets, layout]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dom.setAttribute('aria-label', label)
  }, [editor, label])

  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable)
  }, [editor, editable])

  // Focus as soon as the view is mounted (TipTap's autofocus waits a frame, and keys typed in
  // between would land in the body).
  useEffect(() => {
    if (!editor || !editable || editor.isDestroyed) return
    try {
      editor.commands.setTextSelection(editor.state.doc.content.size)
      editor.view.focus()
    } catch {
      // Not mounted yet: autofocus covers it.
    }
  }, [editor]) // eslint-disable-line react-hooks/exhaustive-deps

  const ref = useRef<HTMLDivElement>(null)
  const heightRef = useRef(onHeight)
  heightRef.current = onHeight
  useEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => heightRef.current?.(element.offsetHeight))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={ref}>
      {editor && <EditorContent editor={editor} />}
    </div>
  )
}
