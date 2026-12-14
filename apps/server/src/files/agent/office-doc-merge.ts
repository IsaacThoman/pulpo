/**
 * Live Word document (`.docx`) merging and suggestion resolution for the agent path.
 * Bridges `@pulpo/client-core/doc-schema`'s generalized `mergeDoc` with `@pulpo/office/document`'s
 * Docs schema, `w14:paraId` (`blockId`) matching, and attribute-aware block/inline diffing.
 */
import type { Mark, Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Transform } from '@tiptap/pm/transform'
import { mergeDoc, resolveSuggestions, type SuggestionAction } from '@pulpo/client-core/doc-schema'
import {
  DOCUMENT_ROOTS,
  HEADER_FOOTER_SLOTS,
  SUGGESTION_BLOCK_ATTR,
  SUGGESTION_FORMAT_MARK,
  canonicalDocumentJson,
  collectDocumentReferences,
  documentModelHash,
  documentSchema,
  exportedParaId,
  normalizeTargetDocumentModel,
  readDocumentModel,
  sectionSetup,
  ydocToDocumentNode,
  type DocumentJSON,
  type DocumentModel,
  type DocumentStyle,
  type SectionPatch,
} from '@pulpo/office/document'
import type * as Y from 'yjs'

const FORMAT_MARK_NAMES = new Set([
  'bold', 'italic', 'underline', 'strike', 'subscript', 'superscript', 'textStyle', 'highlight',
])

function normalizeAttrsForKey(nodeType: string, attrs: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined) continue
    if (key === SUGGESTION_BLOCK_ATTR || key === 'blockId') continue
    if (nodeType === 'paragraph' && key === 'styleId' && value === 'Normal') continue
    out[key] = value
  }
  return out
}

function normalizeNodeForKey(json: DocumentJSON): DocumentJSON {
  const out: DocumentJSON = { type: json.type }
  if (json.attrs) {
    const attrs = normalizeAttrsForKey(json.type, json.attrs)
    if (Object.keys(attrs).length) out.attrs = attrs
  }
  if (json.marks?.length) {
    const marks = json.marks
      .filter((mark) => mark.type !== 'comment' && mark.type !== 'suggestionInsert' && mark.type !== 'suggestionDelete' && mark.type !== 'suggestionFormat')
      .map((mark) => {
        if (!mark.attrs) return { type: mark.type }
        const attrs: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(mark.attrs)) if (v !== null && v !== undefined) attrs[k] = v
        return Object.keys(attrs).length ? { type: mark.type, attrs } : { type: mark.type }
      })
      .sort((a, b) => canonicalDocumentJson(a).localeCompare(canonicalDocumentJson(b)))
    if (marks.length) out.marks = marks
  }
  if (json.text !== undefined) out.text = json.text
  if (json.content?.length) {
    const children: DocumentJSON[] = []
    for (const child of json.content) {
      const normalized = normalizeNodeForKey(child)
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

function docsBlockKey(node: ProseMirrorNode | null): string {
  if (!node) return '\u0000removed'
  return canonicalDocumentJson(normalizeNodeForKey(node.toJSON() as DocumentJSON))
}

function docsStableId(node: ProseMirrorNode): string | null {
  return exportedParaId(node.attrs.blockId)
}

function docsPairKey(node: ProseMirrorNode): string {
  switch (node.type.name) {
    case 'paragraph': return 'paragraph'
    case 'table': return `table:${node.firstChild?.childCount ?? 0}`
    case 'tableRow': {
      const cells: string[] = []
      node.forEach((cell) => cells.push(`${cell.type.name}:${cell.attrs.colspan ?? 1}:${cell.attrs.rowspan ?? 1}`))
      return `tableRow:${cells.join(',')}`
    }
    default: return `${node.type.name}:${canonicalDocumentJson(normalizeAttrsForKey(node.type.name, node.attrs))}`
  }
}

function docsResolvePairedAttrs(old: ProseMirrorNode, fresh: ProseMirrorNode, mode: 'suggest' | 'write'): Record<string, unknown> | null {
  const oldNorm = normalizeAttrsForKey(old.type.name, old.attrs)
  const freshNorm = normalizeAttrsForKey(fresh.type.name, fresh.attrs)
  if (canonicalDocumentJson(oldNorm) === canonicalDocumentJson(freshNorm)) return old.attrs
  // In suggest mode, block-level formatting/structural attribute changes (styleId, alignment,
  // list, spacing, table/cell shading or borders) become whole-block delete + insert hunks so
  // they are clearly reviewable in SuggestionReview UI.
  if (mode === 'suggest') return null
  return {
    ...fresh.attrs,
    ...(old.attrs.blockId ? { blockId: old.attrs.blockId } : {}),
    ...(old.attrs[SUGGESTION_BLOCK_ATTR] ? { [SUGGESTION_BLOCK_ATTR]: old.attrs[SUGGESTION_BLOCK_ATTR] } : {}),
  }
}

function ignoreCommentMark(mark: Mark): boolean {
  return mark.type.name === 'comment'
}

function toDocNode(content: DocumentJSON): ProseMirrorNode {
  const schema = documentSchema()
  const node = schema.nodeFromJSON(content.content?.length ? content : { type: 'doc', content: [{ type: 'paragraph' }] })
  node.check()
  return node
}

export interface MergeDocumentResult {
  model: DocumentModel
  changed: boolean
  hunks: number
  notes: string[]
}

function normalizeStyleForCompare(style: DocumentStyle): unknown {
  const { lineSpacingRule, ...restParagraph } = style.paragraph
  return {
    ...style,
    paragraph: {
      ...restParagraph,
      ...(lineSpacingRule && lineSpacingRule !== 'auto' ? { lineSpacingRule } : {}),
    },
  }
}

function normalizeSectionForCompare(patch: SectionPatch): Record<string, unknown> {
  return sectionSetup(patch) as unknown as Record<string, unknown>
}

/**
 * Merges an imported target `DocumentModel` into `current` using `w14:paraId` (`blockId`) first
 * and attribute-aware canonical block/inline diffing.
 * - `write`: applies minimal body & side-map updates directly.
 * - `suggest`: emits inline `suggestionInsert`/`suggestionDelete` marks and block `suggestion`
 *   attributes tagged with `changeId`, plus adds any newly referenced styles/lists.
 */
export function mergeDocumentModels(
  current: DocumentModel,
  rawTarget: DocumentModel,
  options: { mode: 'write' | 'suggest'; changeId: string; newId?: () => string },
): MergeDocumentResult {
  const target = normalizeTargetDocumentModel(current, rawTarget)
  const currentBody = toDocNode(current.body)
  const targetBody = toDocNode(target.body)

  const mergedBody = mergeDoc(currentBody, targetBody, {
    mode: options.mode,
    changeId: options.changeId,
    newId: options.newId,
    blockKey: docsBlockKey,
    stableId: docsStableId,
    pairKey: docsPairKey,
    keepBlankParagraphs: false,
    resolvePairedAttrs: docsResolvePairedAttrs,
    ignoreMark: ignoreCommentMark,
  })

  const mergedBodyJson = mergedBody.doc.toJSON() as DocumentJSON
  const resultNotes: string[] = []
  let sideChanged = false

  // Stage newly referenced note bodies even in suggest mode so suggested footnotes/endnotes
  // render and export cleanly (rejecting the suggestion cleans up unreferenced notes).
  let notes = current.notes
  if (options.mode === 'write') {
    notes = { ...current.notes }
    for (const [id, story] of Object.entries(target.notes)) {
      if (!notes[id] || canonicalDocumentJson(normalizeNodeForKey(notes[id]!)) !== canonicalDocumentJson(normalizeNodeForKey(story))) {
        notes[id] = story
        sideChanged = true
      }
    }
  } else {
    const bodyRefs = collectDocumentReferences([mergedBodyJson])
    for (const noteId of bodyRefs.noteIds) {
      if (!(noteId in notes) && target.notes[noteId]) {
        if (notes === current.notes) notes = { ...current.notes }
        notes[noteId] = target.notes[noteId]!
        sideChanged = true
      }
    }
  }

  let headers = current.headers
  let sections = current.sections
  let settings = current.settings
  if (options.mode === 'write') {
    headers = { ...current.headers }
    for (const [id, story] of Object.entries(target.headers)) {
      if (!headers[id] || canonicalDocumentJson(normalizeNodeForKey(headers[id]!)) !== canonicalDocumentJson(normalizeNodeForKey(story))) {
        headers[id] = story
        sideChanged = true
      }
    }
    sections = { ...current.sections }
    for (const [id, patch] of Object.entries(target.sections)) {
      const currentSection = sections[id]
      if (!currentSection || canonicalDocumentJson(normalizeSectionForCompare(currentSection)) !== canonicalDocumentJson(normalizeSectionForCompare(patch))) {
        sections[id] = patch
        sideChanged = true
      }
    }
    if (canonicalDocumentJson(current.settings) !== canonicalDocumentJson(target.settings)) {
      settings = { ...current.settings, ...target.settings }
      sideChanged = true
    }
  } else {
    // Report unsupported header/footer edits clearly in Suggest mode.
    const headerIds = new Set([...Object.keys(current.headers), ...Object.keys(target.headers)])
    let headerFooterChanged = false
    for (const id of headerIds) {
      const cur = current.headers[id]
      const tgt = target.headers[id]
      if (!cur && !tgt) continue
      if (!cur || !tgt || canonicalDocumentJson(normalizeNodeForKey(cur)) !== canonicalDocumentJson(normalizeNodeForKey(tgt))) {
        headerFooterChanged = true
        break
      }
    }
    if (!headerFooterChanged) {
      const secIds = new Set([...Object.keys(current.sections), ...Object.keys(target.sections)])
      for (const id of secIds) {
        const cur = current.sections[id]
        const tgt = target.sections[id]
        for (const slot of HEADER_FOOTER_SLOTS) {
          if ((cur?.[slot] ?? null) !== (tgt?.[slot] ?? null)) {
            headerFooterChanged = true
            break
          }
        }
        if (headerFooterChanged) break
      }
    }
    if (headerFooterChanged) {
      resultNotes.push('Header and footer changes cannot be suggested inline in Word documents; switch this document to Write mode or edit headers/footers in the editor')
    }
  }

  // Merge newly introduced styles and list definitions. In suggest mode, only copy definitions
  // actually referenced by the merged content so unreferenced Word defaults never pollute side state.
  const referenced = options.mode === 'suggest'
    ? collectDocumentReferences([mergedBodyJson, ...Object.values(notes), ...Object.values(headers)], target.styles)
    : null
  const styles = { ...current.styles }
  for (const [id, style] of Object.entries(target.styles)) {
    if (!styles[id]) {
      if (!referenced || referenced.styleIds.has(id)) {
        styles[id] = style
        sideChanged = true
      }
    } else if (
      options.mode === 'write'
      && !styles[id]!.builtin
      && canonicalDocumentJson(normalizeStyleForCompare(styles[id]!)) !== canonicalDocumentJson(normalizeStyleForCompare(style))
    ) {
      styles[id] = style
      sideChanged = true
    }
  }
  const lists = { ...current.lists }
  for (const [id, def] of Object.entries(target.lists)) {
    if (!lists[id] && (!referenced || referenced.listIds.has(id))) {
      lists[id] = def
      sideChanged = true
    }
  }

  const nextModel: DocumentModel = {
    ...current,
    body: mergedBodyJson,
    styles,
    lists,
    notes,
    headers,
    sections,
    settings,
  }

  if (options.mode === 'suggest' && documentModelHash(nextModel, 'base') !== documentModelHash(current, 'base')) {
    throw new Error('Suggest-mode document merge mutated the accepted base view')
  }

  // If neither the body nor side maps changed in a meaningful way, report unchanged.
  const changed = mergedBody.changed || (sideChanged && documentModelHash(current, 'full') !== documentModelHash(nextModel, 'full'))
  return {
    model: changed ? nextModel : current,
    changed,
    hunks: mergedBody.hunks,
    notes: resultNotes,
  }
}

/** Deletes note bodies in `docNotes` that are no longer referenced by any `noteRef` in body or headers. */
export function pruneUnreferencedNotes(doc: Y.Doc): boolean {
  const model = readDocumentModel(doc)
  const refs = collectDocumentReferences([model.body, ...Object.values(model.headers)])
  const notesMap = doc.getMap<unknown>(DOCUMENT_ROOTS.notes)
  let deleted = false
  for (const id of [...notesMap.keys()]) {
    if (!refs.noteIds.has(id)) {
      notesMap.delete(id)
      deleted = true
    }
  }
  return deleted
}

/**
 * Resolves all inline/block/format suggestions belonging to `changeId` in a live Docs `Y.Doc`.
 * Returns the resolved ProseMirror node if changed, or null when nothing matched.
 */
export function resolveOfficeDocSuggestionsNode(doc: Y.Doc, changeId: string, action: SuggestionAction): ProseMirrorNode | null {
  const schema = documentSchema()
  const tr = new Transform(ydocToDocumentNode(doc, schema))
  resolveSuggestions(tr, (ref) => ref.changeId === changeId, action)

  const formatType = schema.marks[SUGGESTION_FORMAT_MARK]
  if (formatType) {
    const pieces: Array<{ from: number; to: number; mark: Mark }> = []
    tr.doc.descendants((node, pos) => {
      const mark = node.marks.find((candidate) => candidate.type === formatType && candidate.attrs.changeId === changeId)
      if (mark) pieces.push({ from: pos, to: pos + node.nodeSize, mark })
      return true
    })
    for (const { from, to, mark } of pieces) {
      tr.removeMark(from, to, mark)
      if (action === 'reject') {
        for (const name of FORMAT_MARK_NAMES) {
          const markType = schema.marks[name]
          if (markType) tr.removeMark(from, to, markType)
        }
        try {
          const previous = JSON.parse(String(mark.attrs.previous ?? '[]')) as unknown[]
          for (const item of previous) {
            const restored = schema.markFromJSON(item)
            if (FORMAT_MARK_NAMES.has(restored.type.name)) tr.addMark(from, to, restored)
          }
        } catch {
          // Ignore malformed previous mark payload.
        }
      }
    }
  }
  return tr.docChanged ? tr.doc : null
}
