/**
 * Canonical hashing, proposed/base views, target normalization, and minimal Yjs apply for live
 * Word-processor documents (`.docx`), used by agent pull/push, suggest mode, and undo/redo.
 */
import { digest } from 'lib0/hash/sha256'
import { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { updateYFragment } from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { DOCUMENT_ROOTS } from '../kinds/index.js'
import { addComment, deleteComment, editComment, readComments, setThreadResolved } from './comments.js'
import { readLists, writeList, type ListDefinition } from './lists.js'
import { DEFAULT_DOCUMENT_SETTINGS, readDocumentSettings, updateDocumentSettings, type DocumentSettings } from './meta.js'
import { readDocumentModel, type DocumentModel } from './model.js'
import {
  DOCUMENT_MARKS,
  SUGGESTION_BLOCK_ATTR,
  SUGGESTION_DELETE_MARK,
  SUGGESTION_FORMAT_MARK,
  SUGGESTION_INSERT_MARK,
  documentSchema,
} from './schema.js'
import { HEADER_FOOTER_SLOTS, readSectionRecords, updateSection, type SectionPatch } from './sections.js'
import {
  BUILTIN_DOCUMENT_DEFAULTS,
  STYLE_DEFAULTS_KEY,
  writeDocumentDefaults,
  writeStyle,
} from './styles.js'
import {
  createHeaderFooter,
  createNote,
  documentBody,
  fragmentToNode,
  type DocumentJSON,
} from './ydoc.js'

const FORMAT_MARK_NAMES = new Set<string>([
  DOCUMENT_MARKS.bold,
  DOCUMENT_MARKS.italic,
  DOCUMENT_MARKS.underline,
  DOCUMENT_MARKS.strike,
  DOCUMENT_MARKS.subscript,
  DOCUMENT_MARKS.superscript,
  DOCUMENT_MARKS.textStyle,
  DOCUMENT_MARKS.highlight,
])

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'))

function sha256Hex(text: string): string {
  const bytes = digest(new TextEncoder().encode(text))
  let out = ''
  for (const byte of bytes) out += HEX[byte]
  return out
}

/** JSON with object keys sorted at every level and `undefined` values omitted. */
export function canonicalDocumentJson(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return 'null'
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalDocumentJson(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalDocumentJson(item)}`).join(',')}}`
}

/** FNV-1a 32-bit hash matching `docx/export.ts` so `blockId` maps deterministically to `w14:paraId`. */
function hash32(text: string): number {
  let value = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index)
    value = Math.imul(value, 0x01000193) >>> 0
  }
  return value
}

/**
 * The 8-hex-digit `w14:paraId` that `exportDocx` emits for a block's `blockId`.
 * Matching this on push aligns edited paragraphs back to their live blocks even when
 * `blockId` is a UUID or custom string rather than 8 hex digits.
 */
export function exportedParaId(blockId: unknown): string | null {
  if (typeof blockId !== 'string' || !blockId) return null
  let value = /^[0-9A-Fa-f]{8}$/.test(blockId) ? parseInt(blockId, 16) : NaN
  if (!(value >= 0x1000 && value < 0x80000000)) value = (hash32(blockId) & 0x7fffffff) | 0x10000000
  return value.toString(16).toUpperCase().padStart(8, '0')
}

function blockSuggestionKind(node: DocumentJSON): 'insert' | 'delete' | null {
  const value = node.attrs?.[SUGGESTION_BLOCK_ATTR]
  if (typeof value !== 'string') return null
  if (value.startsWith('insert|')) return 'insert'
  if (value.startsWith('delete|')) return 'delete'
  return null
}

function resolveMarks(marks: DocumentJSON['marks'], view: 'base' | 'proposed'): { drop: boolean; marks?: DocumentJSON['marks'] } {
  if (!marks?.length) return { drop: false }
  const dropMark = view === 'proposed' ? SUGGESTION_DELETE_MARK : SUGGESTION_INSERT_MARK
  if (marks.some((mark) => mark.type === dropMark)) return { drop: true }
  const formatMark = marks.find((mark) => mark.type === SUGGESTION_FORMAT_MARK)
  const kept = marks.filter((mark) => mark.type !== SUGGESTION_INSERT_MARK && mark.type !== SUGGESTION_DELETE_MARK && mark.type !== SUGGESTION_FORMAT_MARK)
  if (view === 'base' && formatMark) {
    const nonFormat = kept.filter((mark) => !FORMAT_MARK_NAMES.has(mark.type))
    const restored: NonNullable<DocumentJSON['marks']> = []
    try {
      const previous = JSON.parse(String(formatMark.attrs?.previous ?? '[]')) as unknown[]
      for (const item of previous) {
        if (item && typeof item === 'object' && typeof (item as { type?: unknown }).type === 'string' && FORMAT_MARK_NAMES.has((item as { type: string }).type)) {
          restored.push(item as NonNullable<DocumentJSON['marks']>[number])
        }
      }
    } catch {
      // Ignore malformed previous marks.
    }
    const merged = [...nonFormat, ...restored]
    return { drop: false, ...(merged.length ? { marks: merged } : {}) }
  }
  return { drop: false, ...(kept.length ? { marks: kept } : {}) }
}

/**
 * Resolves every suggestion (`suggestionInsert`, `suggestionDelete`, `suggestionFormat`, and block
 * `suggestion` attrs) in a ProseMirror JSON fragment for either the `proposed` (all accepted) or
 * `base` (all rejected) view.
 */
export function resolveDocumentJSONView(root: DocumentJSON, view: 'base' | 'proposed'): DocumentJSON {
  const removedBlockKind = view === 'proposed' ? 'delete' : 'insert'
  const visit = (node: DocumentJSON): DocumentJSON | null => {
    if (blockSuggestionKind(node) === removedBlockKind) return null
    if (node.type === 'text') {
      const resolved = resolveMarks(node.marks, view)
      if (resolved.drop) return null
      return resolved.marks ? { type: 'text', text: node.text ?? '', marks: resolved.marks } : { type: 'text', text: node.text ?? '' }
    }
    const resolvedMarks = resolveMarks(node.marks, view)
    if (resolvedMarks.drop) return null
    let attrs = node.attrs
    if (attrs && SUGGESTION_BLOCK_ATTR in attrs) {
      const { [SUGGESTION_BLOCK_ATTR]: _drop, ...rest } = attrs
      attrs = Object.keys(rest).length ? rest : undefined
    }
    let content: DocumentJSON[] | undefined
    if (node.content) {
      content = []
      for (const child of node.content) {
        const next = visit(child)
        if (next) content.push(next)
      }
      if (!content.length && (node.type === 'doc' || node.type === 'tableCell' || node.type === 'tableHeader')) {
        content = [{ type: 'paragraph' }]
      } else if (!content.length && (node.type === 'table' || node.type === 'tableRow')) {
        return null
      }
    }
    const out: DocumentJSON = { type: node.type }
    if (attrs && Object.keys(attrs).length) out.attrs = attrs
    if (content && (content.length || node.type === 'doc')) out.content = content
    if (resolvedMarks.marks?.length) out.marks = resolvedMarks.marks
    if (node.text !== undefined) out.text = node.text
    return out
  }
  const result = visit(root)
  if (!result || !result.content?.length) return { type: 'doc', content: [{ type: 'paragraph' }] }
  return result
}

/** The document model with every pending suggestion accepted (what `pull` exports to `.docx`). */
export function documentProposedModel(model: DocumentModel): DocumentModel {
  const resolveMap = (stories: Record<string, DocumentJSON>) => {
    const out: Record<string, DocumentJSON> = {}
    for (const [id, content] of Object.entries(stories)) out[id] = resolveDocumentJSONView(content, 'proposed')
    return out
  }
  return {
    ...model,
    body: resolveDocumentJSONView(model.body, 'proposed'),
    notes: resolveMap(model.notes),
    headers: resolveMap(model.headers),
  }
}

/** Normalizes a DocumentJSON tree for canonical hashing (drops ephemeral attrs when requested). */
function normalizeDocumentJSONForHash(node: DocumentJSON, stripIds: boolean): DocumentJSON {
  const out: DocumentJSON = { type: node.type }
  if (node.attrs) {
    const attrs: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(node.attrs)) {
      if (value === null || value === undefined) continue
      if (stripIds && key === 'blockId') continue
      if (stripIds && node.type === 'paragraph' && key === 'styleId' && value === 'Normal') continue
      attrs[key] = value
    }
    if (Object.keys(attrs).length) out.attrs = attrs
  }
  if (node.marks?.length) {
    const marks = node.marks
      .map((mark) => {
        if (!mark.attrs) return { type: mark.type }
        const attrs: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(mark.attrs)) {
          if (value !== null && value !== undefined) attrs[key] = value
        }
        return Object.keys(attrs).length ? { type: mark.type, attrs } : { type: mark.type }
      })
      .sort((a, b) => canonicalDocumentJson(a).localeCompare(canonicalDocumentJson(b)))
    if (marks.length) out.marks = marks
  }
  if (node.text !== undefined) out.text = node.text
  if (node.content?.length) {
    const children: DocumentJSON[] = []
    for (const child of node.content) {
      const normalized = normalizeDocumentJSONForHash(child, stripIds)
      const prev = children.at(-1)
      if (normalized.type === 'text' && prev?.type === 'text' && canonicalDocumentJson(prev.marks ?? []) === canonicalDocumentJson(normalized.marks ?? [])) {
        prev.text = (prev.text ?? '') + (normalized.text ?? '')
      } else {
        children.push(normalized)
      }
    }
    if (children.length) out.content = children
  }
  return out
}

/** Collects styleIds, listIds, and noteIds referenced by a set of DocumentJSON trees. */
export function collectDocumentReferences(
  roots: readonly DocumentJSON[],
  styles?: Readonly<Record<string, { basedOn?: string | null; next?: string | null }>>,
): { styleIds: Set<string>; listIds: Set<string>; noteIds: Set<string> } {
  const styleIds = new Set<string>()
  const listIds = new Set<string>()
  const noteIds = new Set<string>()
  const visit = (node: DocumentJSON) => {
    if (node.attrs) {
      if (typeof node.attrs.styleId === 'string' && node.attrs.styleId) styleIds.add(node.attrs.styleId)
      if (typeof node.attrs.listId === 'string' && node.attrs.listId) listIds.add(node.attrs.listId)
      if (node.type === 'noteRef' && typeof node.attrs.noteId === 'string' && node.attrs.noteId) noteIds.add(node.attrs.noteId)
    }
    if (node.marks) {
      for (const mark of node.marks) {
        if (mark.type === 'textStyle' && typeof mark.attrs?.styleId === 'string' && mark.attrs.styleId) {
          styleIds.add(mark.attrs.styleId)
        }
      }
    }
    node.content?.forEach(visit)
  }
  roots.forEach(visit)
  if (styles) {
    const queue = [...styleIds]
    while (queue.length) {
      const id = queue.pop()!
      const def = styles[id]
      if (!def) continue
      for (const linked of [def.basedOn, def.next]) {
        if (typeof linked === 'string' && linked && !styleIds.has(linked)) {
          styleIds.add(linked)
          queue.push(linked)
        }
      }
    }
  }
  return { styleIds, listIds, noteIds }
}

/**
 * Canonical SHA-256 hash of a `DocumentModel`.
 * - `'proposed'` (default): version token for agent pull/push (suggestions accepted, `blockId` ignored).
 * - `'base'`: base document hash (used to settle suggestions resolved in the editor; ignores
 *   side-state entries only referenced by pending suggestions).
 * - `'full'`: exact state hash including all suggestions (used for undo/redo conflict checks).
 */
export function documentModelHash(model: DocumentModel, view: 'full' | 'proposed' | 'base' = 'proposed'): string {
  const stripIds = view !== 'full'
  const resolve = (fragment: DocumentJSON) => normalizeDocumentJSONForHash(
    view === 'full' ? fragment : resolveDocumentJSONView(fragment, view),
    stripIds,
  )
  const resolveMap = (stories: Record<string, DocumentJSON>, allowed?: ReadonlySet<string>) => {
    const out: Record<string, DocumentJSON> = {}
    for (const id of Object.keys(stories).sort()) {
      if (allowed && !allowed.has(id)) continue
      out[id] = resolve(stories[id]!)
    }
    return out
  }
  const resolvedBody = resolve(model.body)
  const resolvedHeaders = resolveMap(model.headers)
  let notes: Record<string, DocumentJSON>
  let styles = model.styles
  let lists = model.lists
  if (view === 'base') {
    const initialRefs = collectDocumentReferences([resolvedBody, ...Object.values(resolvedHeaders)])
    notes = resolveMap(model.notes, initialRefs.noteIds)
    const allRefs = collectDocumentReferences([resolvedBody, ...Object.values(resolvedHeaders), ...Object.values(notes)], model.styles)
    styles = Object.fromEntries(Object.entries(model.styles).filter(([id]) => allRefs.styleIds.has(id)))
    lists = Object.fromEntries(Object.entries(model.lists).filter(([id]) => allRefs.listIds.has(id)))
  } else {
    notes = resolveMap(model.notes)
  }
  const payload = {
    v: 1,
    view,
    body: resolvedBody,
    notes,
    headers: resolvedHeaders,
    defaults: model.defaults,
    styles,
    lists,
    sections: model.sections,
    comments: [...model.comments].sort((a, b) => a.id.localeCompare(b.id)),
    settings: model.settings,
  }
  return sha256Hex(`pulpo-document:1\n${canonicalDocumentJson(payload)}`)
}

interface StoryRemaps {
  lists: ReadonlyMap<string, string>
  notes: ReadonlyMap<string, string>
  comments: ReadonlyMap<string, string>
}

/** Rewrites `listId`, `noteRef.noteId`, and `comment` mark `threadId` across a DocumentJSON tree. */
function remapIdsInJSON(node: DocumentJSON, remaps: StoryRemaps): DocumentJSON {
  if (!remaps.lists.size && !remaps.notes.size && !remaps.comments.size) return node
  let attrs = node.attrs
  if (attrs) {
    let nextAttrs: Record<string, unknown> | null = null
    if (typeof attrs.listId === 'string' && remaps.lists.has(attrs.listId)) {
      nextAttrs = { ...attrs, listId: remaps.lists.get(attrs.listId)! }
    }
    if (node.type === 'noteRef' && typeof attrs.noteId === 'string' && remaps.notes.has(attrs.noteId)) {
      nextAttrs = { ...(nextAttrs ?? attrs), noteId: remaps.notes.get(attrs.noteId)! }
    }
    if (nextAttrs) attrs = nextAttrs
  }
  let marks = node.marks
  if (marks?.length && remaps.comments.size) {
    let changedMarks = false
    const nextMarks = marks.map((mark) => {
      if (mark.type === 'comment' && typeof mark.attrs?.threadId === 'string' && remaps.comments.has(mark.attrs.threadId)) {
        changedMarks = true
        return { ...mark, attrs: { ...mark.attrs, threadId: remaps.comments.get(mark.attrs.threadId)! } }
      }
      return mark
    })
    if (changedMarks) marks = nextMarks
  }
  const content = node.content?.map((child) => remapIdsInJSON(child, remaps))
  if (attrs === node.attrs && marks === node.marks && (!content || content.every((item, i) => item === node.content![i]))) return node
  return { ...node, ...(attrs ? { attrs } : {}), ...(marks ? { marks } : {}), ...(content ? { content } : {}) }
}

function listSignature(def: ListDefinition): string {
  return canonicalDocumentJson(def)
}

function storyContentSignature(story: DocumentJSON): string {
  return canonicalDocumentJson(normalizeDocumentJSONForHash(resolveDocumentJSONView(story, 'proposed'), true))
}

function collectNoteRefsInOrder(root: DocumentJSON): Array<{ noteId: string; kind: 'footnote' | 'endnote' }> {
  const out: Array<{ noteId: string; kind: 'footnote' | 'endnote' }> = []
  const seen = new Set<string>()
  const visit = (node: DocumentJSON) => {
    if (node.type === 'noteRef' && typeof node.attrs?.noteId === 'string' && node.attrs.noteId && !seen.has(node.attrs.noteId)) {
      seen.add(node.attrs.noteId)
      out.push({ noteId: node.attrs.noteId, kind: node.attrs.kind === 'endnote' ? 'endnote' : 'footnote' })
    }
    node.content?.forEach(visit)
  }
  visit(root)
  return out
}

/**
 * Prepares an imported target `DocumentModel` for diffing against `current`:
 * - accepts any OOXML tracked changes in the pushed file so they become clean target content;
 * - remaps list definitions whose canonical shape matches `current.lists` back to `current`'s ids;
 * - remaps imported comment thread ids, footnote/endnote ids, and header/footer story ids back to
 *   `current`'s live ids so round-tripped comments, notes, and headers stay anchored and diff cleanly.
 */
export function normalizeTargetDocumentModel(current: DocumentModel, target: DocumentModel): DocumentModel {
  const proposed = documentProposedModel(target)

  // 1. Remap list definitions by canonical shape.
  const currentListBySig = new Map<string, string>()
  for (const [id, def] of Object.entries(current.lists)) {
    const sig = listSignature(def)
    if (!currentListBySig.has(sig)) currentListBySig.set(sig, id)
  }
  const listRemap = new Map<string, string>()
  const lists: Record<string, ListDefinition> = {}
  const usedListIds = new Set<string>(Object.keys(current.lists))
  for (const [id, def] of Object.entries(proposed.lists)) {
    const matched = currentListBySig.get(listSignature(def))
    if (matched) {
      if (matched !== id) listRemap.set(id, matched)
      lists[matched] = current.lists[matched]!
    } else if (usedListIds.has(id) && current.lists[id] && listSignature(current.lists[id]!) !== listSignature(def)) {
      let nextId = `${id}-new`
      let n = 2
      while (usedListIds.has(nextId)) nextId = `${id}-new-${n++}`
      usedListIds.add(nextId)
      listRemap.set(id, nextId)
      lists[nextId] = def
    } else {
      usedListIds.add(id)
      lists[id] = def
    }
  }

  // 2. Remap comment thread ids onto live root comment ids so formatting changes never orphan comments.
  const commentRemap = new Map<string, string>()
  const currentRoots = current.comments.filter((c) => !c.parentId)
  const proposedRoots = proposed.comments.filter((c) => !c.parentId)
  const usedLiveRoots = new Set<string>()
  const matchComment = (
    prop: typeof proposedRoots[number],
    predicate: (curr: typeof currentRoots[number]) => boolean,
  ) => {
    const found = currentRoots.find((curr) => !usedLiveRoots.has(curr.id) && predicate(curr))
    if (found) {
      usedLiveRoots.add(found.id)
      if (found.id !== prop.id) commentRemap.set(prop.id, found.id)
      return true
    }
    return false
  }
  for (const prop of proposedRoots) {
    if (matchComment(prop, (curr) => curr.id === prop.id)) continue
    if (matchComment(prop, (curr) => curr.author === prop.author && curr.text === prop.text && curr.createdAt === prop.createdAt)) continue
    matchComment(prop, (curr) => curr.author === prop.author && curr.text === prop.text)
  }

  // 3. Remap footnote/endnote ids onto live note ids.
  const noteRemap = new Map<string, string>()
  const notes: Record<string, DocumentJSON> = {}
  const usedLiveNotes = new Set<string>()
  const currentNoteSigs = new Map<string, string[]>()
  for (const [id, story] of Object.entries(current.notes)) {
    const sig = storyContentSignature(story)
    const list = currentNoteSigs.get(sig) ?? []
    list.push(id)
    currentNoteSigs.set(sig, list)
  }
  // Predict exportDocx's numeric note id mapping (`footnote-<n>` / `endnote-<n>`).
  const exportedNoteMap = new Map<string, string>()
  const takenNoteNums: Record<'footnote' | 'endnote', Set<number>> = { footnote: new Set(), endnote: new Set() }
  for (const ref of collectNoteRefsInOrder(resolveDocumentJSONView(current.body, 'proposed'))) {
    if (!(ref.noteId in current.notes)) continue
    const taken = takenNoteNums[ref.kind]
    const own = /-(\d{1,6})$/.exec(ref.noteId)
    let num = own ? Number(own[1]) : 1
    let maxNum = 0
    for (const v of taken) if (v > maxNum) maxNum = v
    if (!(num >= 1) || taken.has(num)) num = maxNum + 1
    taken.add(num)
    exportedNoteMap.set(`${ref.kind}-${num}`, ref.noteId)
  }
  const usedNoteIds = new Set<string>(Object.keys(current.notes))
  for (const [id, story] of Object.entries(proposed.notes)) {
    let targetId: string | undefined
    if (id in current.notes && !usedLiveNotes.has(id)) {
      targetId = id
    } else {
      const byExport = exportedNoteMap.get(id)
      if (byExport && !usedLiveNotes.has(byExport)) {
        targetId = byExport
      } else {
        const candidates = currentNoteSigs.get(storyContentSignature(story))
        const bySig = candidates?.find((cand) => !usedLiveNotes.has(cand))
        if (bySig) targetId = bySig
      }
    }
    if (targetId) {
      usedLiveNotes.add(targetId)
      if (targetId !== id) noteRemap.set(id, targetId)
      notes[targetId] = story
    } else if (usedNoteIds.has(id)) {
      let nextId = `${id}-new`
      let n = 2
      while (usedNoteIds.has(nextId)) nextId = `${id}-new-${n++}`
      usedNoteIds.add(nextId)
      noteRemap.set(id, nextId)
      notes[nextId] = story
    } else {
      usedNoteIds.add(id)
      notes[id] = story
    }
  }

  // 4. Remap header/footer story ids onto live section slot ids so untouched headers match.
  const headerRemap = new Map<string, string>()
  const usedLiveHeaders = new Set<string>()
  for (const [secId, propSec] of Object.entries(proposed.sections)) {
    const currSec = current.sections[secId]
    if (!currSec) continue
    for (const slot of HEADER_FOOTER_SLOTS) {
      const currStoryId = currSec[slot]
      const propStoryId = propSec[slot]
      if (typeof currStoryId === 'string' && typeof propStoryId === 'string' && !headerRemap.has(propStoryId) && !usedLiveHeaders.has(currStoryId)) {
        if (propStoryId !== currStoryId) headerRemap.set(propStoryId, currStoryId)
        usedLiveHeaders.add(currStoryId)
      }
    }
  }
  const headers: Record<string, DocumentJSON> = {}
  for (const [id, story] of Object.entries(proposed.headers)) {
    const mapped = headerRemap.get(id) ?? id
    headers[mapped] = story
  }
  const sections: Record<string, SectionPatch> = {}
  for (const [secId, patch] of Object.entries(proposed.sections)) {
    const nextPatch: Record<string, unknown> = { ...patch }
    for (const slot of HEADER_FOOTER_SLOTS) {
      const val = nextPatch[slot]
      if (typeof val === 'string' && headerRemap.has(val)) nextPatch[slot] = headerRemap.get(val)!
    }
    sections[secId] = nextPatch as SectionPatch
  }

  const remaps: StoryRemaps = { lists: listRemap, notes: noteRemap, comments: commentRemap }
  const remapRecord = (stories: Record<string, DocumentJSON>) => {
    const out: Record<string, DocumentJSON> = {}
    for (const [id, story] of Object.entries(stories)) out[id] = remapIdsInJSON(story, remaps)
    return out
  }
  const remappedComments = proposed.comments.map((comment) => ({
    ...comment,
    id: commentRemap.get(comment.id) ?? comment.id,
    parentId: comment.parentId ? (commentRemap.get(comment.parentId) ?? comment.parentId) : null,
  }))
  return {
    ...proposed,
    body: remapIdsInJSON(proposed.body, remaps),
    notes: remapRecord(notes),
    headers: remapRecord(headers),
    lists,
    sections,
    comments: remappedComments,
  }
}

function toDocNode(content: DocumentJSON): ProseMirrorNode {
  const schema = documentSchema()
  const result = schema.nodeFromJSON(content.content?.length ? content : { type: 'doc', content: [{ type: 'paragraph' }] })
  result.check()
  return result
}

function syncFragment(doc: Y.Doc, fragment: Y.XmlFragment, target: ProseMirrorNode): boolean {
  const current = fragmentToNode(fragment)
  if (current.eq(target)) return false
  updateYFragment(doc, fragment, target, { mapping: new Map(), isOMark: new Map() })
  return true
}

/**
 * Applies `target` to `doc` as a minimal Yjs diff in a single transaction.
 * - `mode: 'merge'` (default, agent write push): updates body via `updateYFragment`, adds/updates
 *   side stories, styles, lists, sections, and settings without wiping unrelated user comments.
 * - `mode: 'restore'` (undo/redo): brings every root into exact agreement with `target`.
 */
export function applyDocumentModelDiff(
  doc: Y.Doc,
  target: DocumentModel,
  options: { origin?: unknown; mode?: 'merge' | 'restore' } = {},
): boolean {
  const mode = options.mode ?? 'merge'
  const targetBody = toDocNode(target.body)
  const targetNotes = Object.entries(target.notes).map(([id, content]) => [id, toDocNode(content)] as const)
  const targetHeaders = Object.entries(target.headers).map(([id, content]) => [id, toDocNode(content)] as const)
  const current = readDocumentModel(doc)
  let changed = false

  doc.transact(() => {
    if (syncFragment(doc, documentBody(doc), targetBody)) changed = true

    const notesMap = doc.getMap<unknown>(DOCUMENT_ROOTS.notes)
    for (const [id, node] of targetNotes) {
      const existing = notesMap.get(id)
      if (existing instanceof Y.XmlFragment) {
        if (syncFragment(doc, existing, node)) changed = true
      } else {
        createNote(doc, id, node)
        changed = true
      }
    }
    if (mode === 'restore') {
      for (const id of [...notesMap.keys()]) {
        if (!(id in target.notes)) {
          notesMap.delete(id)
          changed = true
        }
      }
    }

    const headersMap = doc.getMap<unknown>(DOCUMENT_ROOTS.headers)
    for (const [id, node] of targetHeaders) {
      const existing = headersMap.get(id)
      if (existing instanceof Y.XmlFragment) {
        if (syncFragment(doc, existing, node)) changed = true
      } else {
        createHeaderFooter(doc, id, 'header', node)
        changed = true
      }
    }
    if (mode === 'restore') {
      for (const id of [...headersMap.keys()]) {
        if (!(id in target.headers)) {
          headersMap.delete(id)
          changed = true
        }
      }
    }

    const stylesMap = doc.getMap<unknown>(DOCUMENT_ROOTS.styles)
    if (target.defaults && canonicalDocumentJson(target.defaults) !== canonicalDocumentJson(current.defaults ?? BUILTIN_DOCUMENT_DEFAULTS)) {
      writeDocumentDefaults(doc, target.defaults)
      changed = true
    } else if (mode === 'restore' && !target.defaults && stylesMap.has(STYLE_DEFAULTS_KEY)) {
      stylesMap.delete(STYLE_DEFAULTS_KEY)
      changed = true
    }
    for (const [id, style] of Object.entries(target.styles)) {
      if (!current.styles[id] || canonicalDocumentJson(current.styles[id]) !== canonicalDocumentJson(style)) {
        writeStyle(doc, style)
        changed = true
      }
    }
    if (mode === 'restore') {
      for (const id of [...stylesMap.keys()]) {
        if (id !== STYLE_DEFAULTS_KEY && !(id in target.styles)) {
          stylesMap.delete(id)
          changed = true
        }
      }
    }

    const currentLists = readLists(doc)
    const listsMap = doc.getMap<unknown>(DOCUMENT_ROOTS.lists)
    for (const [id, definition] of Object.entries(target.lists)) {
      if (!currentLists[id] || canonicalDocumentJson(currentLists[id]) !== canonicalDocumentJson(definition)) {
        writeList(doc, id, definition)
        changed = true
      }
    }
    if (mode === 'restore') {
      for (const id of [...listsMap.keys()]) {
        if (!(id in target.lists)) {
          listsMap.delete(id)
          changed = true
        }
      }
    }

    const currentSections = readSectionRecords(doc)
    const sectionsMap = doc.getMap<unknown>(DOCUMENT_ROOTS.sections)
    for (const [id, patch] of Object.entries(target.sections)) {
      const existing = currentSections[id]
      if (!existing || canonicalDocumentJson(existing) !== canonicalDocumentJson(patch)) {
        if (mode === 'restore' && existing) {
          const fullPatch: Record<string, unknown> = { ...patch }
          for (const key of Object.keys(existing)) {
            if (!(key in patch)) fullPatch[key] = null
          }
          updateSection(doc, id, fullPatch as SectionPatch)
        } else {
          updateSection(doc, id, patch)
        }
        changed = true
      }
    }
    if (mode === 'restore') {
      for (const id of [...sectionsMap.keys()]) {
        if (!(id in target.sections)) {
          sectionsMap.delete(id)
          changed = true
        }
      }
    }

    if (mode === 'restore') {
      const existingComments = readComments(doc)
      const targetById = new Map(target.comments.map((comment) => [comment.id, comment]))
      for (const [id] of existingComments) {
        if (!targetById.has(id)) {
          deleteComment(doc, id)
          changed = true
        }
      }
      for (const comment of target.comments) {
        const existing = existingComments.get(comment.id)
        if (!existing) {
          addComment(doc, comment)
          changed = true
        } else if (canonicalDocumentJson(existing) !== canonicalDocumentJson(comment)) {
          if (existing.text !== comment.text) editComment(doc, comment.id, comment.text, comment.editedAt ?? comment.createdAt)
          if (existing.resolved !== comment.resolved) setThreadResolved(doc, comment.id, comment.resolved, comment.resolvedBy, comment.resolvedAt)
          changed = true
        }
      }
    }

    const currentSettings = readDocumentSettings(doc)
    const settingsPatch: Record<string, unknown> = {}
    for (const key of Object.keys(DEFAULT_DOCUMENT_SETTINGS) as Array<keyof DocumentSettings>) {
      const targetVal = target.settings[key] ?? DEFAULT_DOCUMENT_SETTINGS[key]
      if (currentSettings[key] !== targetVal) settingsPatch[key] = targetVal
    }
    if (Object.keys(settingsPatch).length) {
      updateDocumentSettings(doc, settingsPatch)
      changed = true
    }
  }, options.origin)

  return changed
}
