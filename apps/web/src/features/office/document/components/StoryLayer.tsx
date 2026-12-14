import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import type { EditorEvents } from '@tiptap/core'
import type { Fragment, Node as ProseMirrorNode } from '@tiptap/pm/model'
import { ReplaceAroundStep, ReplaceStep } from '@tiptap/pm/transform'
import {
  headerFooterFragment,
  noteFragment,
  NoteNumbering,
  type NoteNumberingOptions,
  resolveSections,
} from '@pulpo/office/document'
import { ui, uit } from '@/i18n/ui'
import { ensureHeaderFooter, slotFor } from '../editor/commands'
import { bodyBlocks, type LaidOutPage, type PageLayout } from '../editor/pagination'
import type { DocumentController } from '../use-document-controller'
import { StaticStory, StoryEditor } from './stories'

const STORY_NODES = new Set(['noteRef', 'sectionBreak'])
const NOTE_NODES = new Set(['noteRef'])

function fragmentContains(fragment: Fragment, names: ReadonlySet<string>): boolean {
  let found = false
  fragment.descendants((node) => {
    if (names.has(node.type.name)) {
      found = true
      return false
    }
    return !found
  })
  return found
}

/** Whether a ProseMirror transaction added, removed, or modified any node in `names`. */
function transactionTouchesNodes(tr: EditorEvents['update']['transaction'], names: ReadonlySet<string>): boolean {
  if (!tr.docChanged) return false
  for (let index = 0; index < tr.steps.length; index++) {
    const step = tr.steps[index]!
    const before = tr.docs[index]
    if (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) {
      if (fragmentContains(step.slice.content, names)) return true
      if (before && step.to > step.from) {
        let removed = false
        before.nodesBetween(step.from, step.to, (node) => {
          if (names.has(node.type.name)) {
            removed = true
            return false
          }
          return !removed
        })
        if (removed) return true
      }
    } else {
      // Attribute or structure step: inspect only its affected range if available, else trigger.
      const from = (step as { pos?: number; from?: number }).pos ?? (step as { from?: number }).from
      if (from === undefined || !before) return true
      const node = before.nodeAt(from)
      if (!node || names.has(node.type.name)) return true
    }
  }
  return false
}

interface NoteEntry {
  noteId: string
  label: string
  kind: 'footnote' | 'endnote'
  pos: number
}

function noteEntries(doc: ProseMirrorNode, formats: NoteNumberingOptions): NoteEntry[] {
  const numbering = new NoteNumbering(formats)
  const entries: NoteEntry[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'noteRef') return true
    const reference = numbering.next(node.attrs)
    if (reference) entries.push({ noteId: reference.noteId, label: reference.label, kind: reference.kind, pos })
    return false
  })
  return entries
}

/**
 * Headers, footers, and footnotes drawn on the pages: read-only except the one being edited
 * (double-click a header or footer area, or click a note, to edit it in place).
 */
export function StoryLayer({ controller, layout }: { controller: DocumentController; layout: PageLayout }) {
  const { runtime, model, story } = controller
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!runtime) return
    let frame = 0
    const onUpdate = ({ transaction }: EditorEvents['update']) => {
      if (!transactionTouchesNodes(transaction, STORY_NODES)) return
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; setTick((value) => value + 1) })
    }
    runtime.editor.on('update', onUpdate)
    return () => {
      runtime.editor.off('update', onUpdate)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [runtime])
  const doc = runtime?.editor.state.doc
  const sections = useMemo(() => model && doc ? resolveSections(model.sections, bodyBlocks(doc)) : [], [model, doc])
  const notes = useMemo(() => model && doc ? noteEntries(doc, { footnoteFormat: model.settings.footnoteFormat, endnoteFormat: model.settings.endnoteFormat }) : [], [model, doc])
  if (!runtime || !model || !doc) return null
  const { assets } = runtime
  const ydoc = runtime.doc
  const total = layout.pages.length
  const notesByPage = new Map<number, NoteEntry[]>()
  for (const note of notes) {
    const page = note.kind === 'endnote' ? total - 1 : runtime.layout.pageAt(note.pos)
    notesByPage.set(page, [...notesByPage.get(page) ?? [], note])
  }
  const editing = (kind: 'header' | 'footer', id: string | null, index: number) => story && story.kind === kind && story.id === id && story.page === index

  const startEditing = (kind: 'header' | 'footer', page: LaidOutPage) => {
    if (!controller.canEdit) return
    const section = sections.find((candidate) => candidate.id === page.sectionId) ?? sections[0]
    if (!section) return
    const existing = kind === 'header' ? page.headerId : page.footerId
    const id = ensureHeaderFooter(ydoc, section.id, slotFor(section, kind, page, model.settings.evenAndOddHeaders), existing)
    controller.setStory({ kind, id, page: page.index })
  }

  const reportNotes = (index: number, height: number) => {
    const heights = new Map(runtime.layout.footnoteHeights)
    if (height > 0) heights.set(index, height)
    else heights.delete(index)
    runtime.layout.setFootnoteHeights(heights)
  }

  return (
    <>
      {layout.pages.map((page) => {
        const textLeft = page.left + page.marginLeft
        const textWidth = page.width - page.marginLeft - page.marginRight
        const header = page.headerId ? headerFooterFragment(ydoc, page.headerId) : null
        const footer = page.footerId ? headerFooterFragment(ydoc, page.footerId) : null
        const pageInfo = { number: page.number, total }
        const pageNotes = notesByPage.get(page.index) ?? []
        return (
          <div key={page.index} data-story-page={page.index}>
            <div
              className="pulpo-story-area"
              style={{ top: page.top, left: page.left, width: page.width, height: page.bodyTop - page.top }}
              onDoubleClick={() => startEditing('header', page)}
              aria-hidden
            />
            <div
              className="pulpo-story-area"
              style={{ top: page.bodyBottom + page.footnotesHeight, left: page.left, width: page.width, height: page.top + page.height - page.bodyBottom - page.footnotesHeight }}
              onDoubleClick={() => startEditing('footer', page)}
              aria-hidden
            />
            {(header || editing('header', page.headerId, page.index)) && (
              <div
                className="pulpo-story"
                data-editing={editing('header', page.headerId, page.index) || undefined}
                style={{ top: page.top + page.marginHeader, left: textLeft, width: textWidth }}
                onDoubleClick={() => startEditing('header', page)}
              >
                {editing('header', page.headerId, page.index) && header
                  ? (
                    <>
                      <span className="pulpo-story-label" style={{ top: -22 }}>{ui("Header")}</span>
                      <StoryEditor
                        fragment={header}
                        assets={assets}
                        layout={runtime.layout}
                        page={pageInfo}
                        label={uit`Header, page ${page.number}`}
                        editable={controller.canEdit}
                        onExit={() => controller.setStory(null)}
                        onHeight={(height) => runtime.layout.setSlotHeight(page.headerId!, height)}
                      />
                    </>
                  )
                  : <StaticStory fragment={header} assets={assets} page={pageInfo} onHeight={(height) => runtime.layout.setSlotHeight(page.headerId!, height)} />}
              </div>
            )}
            {(footer || editing('footer', page.footerId, page.index)) && (
              <div
                className="pulpo-story"
                data-editing={editing('footer', page.footerId, page.index) || undefined}
                style={{ bottom: layout.height - (page.top + page.height) + page.marginFooter, left: textLeft, width: textWidth }}
                onDoubleClick={() => startEditing('footer', page)}
              >
                {editing('footer', page.footerId, page.index) && footer
                  ? (
                    <>
                      <span className="pulpo-story-label" style={{ bottom: -22 }}>{ui("Footer")}</span>
                      <StoryEditor
                        fragment={footer}
                        assets={assets}
                        layout={runtime.layout}
                        page={pageInfo}
                        label={uit`Footer, page ${page.number}`}
                        editable={controller.canEdit}
                        onExit={() => controller.setStory(null)}
                        onHeight={(height) => runtime.layout.setSlotHeight(page.footerId!, height)}
                      />
                    </>
                  )
                  : <StaticStory fragment={footer} assets={assets} page={pageInfo} onHeight={(height) => runtime.layout.setSlotHeight(page.footerId!, height)} />}
              </div>
            )}
            {pageNotes.length > 0 && (
              <NotesArea
                controller={controller}
                notes={pageNotes}
                style={{ top: page.bodyBottom, left: textLeft, width: textWidth }}
                onHeight={(height) => reportNotes(page.index, height)}
              />
            )}
            {!pageNotes.length && runtime.layout.footnoteHeights.has(page.index) && <ClearNotes onMount={() => reportNotes(page.index, 0)} />}
          </div>
        )
      })}
    </>
  )
}

function ClearNotes({ onMount }: { onMount: () => void }) {
  useEffect(onMount, []) // eslint-disable-line react-hooks/exhaustive-deps
  return null
}

/** A page's footnotes (and the last page's endnotes), each editable in place. */
export function NotesArea({ controller, notes, style, onHeight, flow }: {
  controller: DocumentController
  notes: readonly NoteEntry[]
  style?: CSSProperties
  onHeight?: (height: number) => void
  /** In pageless view the notes follow the text instead of sitting on a page. */
  flow?: boolean
}) {
  const { runtime, story } = controller
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!element || !onHeight || typeof ResizeObserver === 'undefined') return
    // The rule above the notes and its gap count too.
    const observer = new ResizeObserver(() => onHeight(element.offsetHeight + 12))
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, onHeight])
  if (!runtime) return null
  return (
    <div ref={setElement} className="pulpo-notes" style={flow ? { position: 'relative', marginTop: 24 } : { ...style, paddingTop: 6 }} aria-label={ui("Footnotes")} role="region">
      {notes.map((note) => {
        const fragment = noteFragment(runtime.doc, note.noteId)
        const active = story?.kind === 'note' && story.id === note.noteId
        return (
          <div key={note.noteId} className="pulpo-note" data-editing={active || undefined} onClick={() => { if (controller.canEdit && !active) controller.setStory({ kind: 'note', id: note.noteId }) }}>
            <span className="pulpo-note-label">{note.label}</span>
            <div className="pulpo-note-body">
              {active && fragment
                ? <StoryEditor fragment={fragment} assets={runtime.assets} layout={runtime.layout} page={null} label={uit`Footnote ${note.label}`} editable={controller.canEdit} onExit={() => controller.setStory(null)} />
                : <StaticStory fragment={fragment} assets={runtime.assets} page={null} />}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** Footnotes and endnotes after the text, for pageless view. */
export function FlowNotes({ controller }: { controller: DocumentController }) {
  const { runtime, model } = controller
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!runtime) return
    let frame = 0
    const onUpdate = ({ transaction }: EditorEvents['update']) => {
      if (!transactionTouchesNodes(transaction, NOTE_NODES)) return
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; setTick((value) => value + 1) })
    }
    runtime.editor.on('update', onUpdate)
    return () => {
      runtime.editor.off('update', onUpdate)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [runtime])
  const doc = runtime?.editor.state.doc
  const notes = useMemo(() => model && doc ? noteEntries(doc, { footnoteFormat: model.settings.footnoteFormat, endnoteFormat: model.settings.endnoteFormat }) : [], [model, doc])
  if (!runtime || !model || !notes.length) return null
  return <NotesArea controller={controller} notes={notes} flow />
}
