/**
 * Live Word document (`.docx`) merging and suggestion resolution for the agent path.
 * Bridges `@pulpo/client-core/doc-schema`'s generalized `mergeDoc` with `@pulpo/office/document`'s
 * Docs schema, `w14:paraId` (`blockId`) matching, and attribute-aware block/inline diffing.
 */
import type { Mark, Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Transform } from '@tiptap/pm/transform'
import { mergeDoc, resolveSuggestions, type SuggestionAction } from '@pulpo/client-core/doc-schema'
import {
  SUGGESTION_BLOCK_ATTR,
  SUGGESTION_FORMAT_MARK,
  canonicalDocumentJson,
  documentModelHash,
  documentSchema,
  exportedParaId,
  normalizeTargetDocumentModel,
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
  // In suggest mode, paragraph-level formatting changes (styleId, alignment, list, spacing)
  // become whole-block delete + insert hunks so they are clearly reviewable in SuggestionReview UI.
  if (mode === 'suggest') return null
  return {
    ...fresh.attrs,
    ...(old.attrs.blockId ? { blockId: old.attrs.blockId } : {}),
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

  // Merge newly introduced styles and list definitions so new content renders accurately.
  const styles = { ...current.styles }
  let sideChanged = false
  for (const [id, style] of Object.entries(target.styles)) {
    if (!styles[id]) {
      styles[id] = style
      sideChanged = true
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
    if (!lists[id]) {
      lists[id] = def
      sideChanged = true
    }
  }

  let notes = current.notes
  let headers = current.headers
  let sections = current.sections
  let settings = current.settings
  if (options.mode === 'write') {
    notes = { ...current.notes }
    for (const [id, story] of Object.entries(target.notes)) {
      if (!notes[id] || canonicalDocumentJson(normalizeNodeForKey(notes[id]!)) !== canonicalDocumentJson(normalizeNodeForKey(story))) {
        notes[id] = story
        sideChanged = true
      }
    }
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
  }

  const nextModel: DocumentModel = {
    ...current,
    body: mergedBody.doc.toJSON() as DocumentJSON,
    styles,
    lists,
    notes,
    headers,
    sections,
    settings,
  }

  // If neither the body nor side maps changed in a meaningful way, report unchanged.
  const changed = mergedBody.changed || (sideChanged && documentModelHash(current, 'full') !== documentModelHash(nextModel, 'full'))
  return {
    model: changed ? nextModel : current,
    changed,
    hunks: mergedBody.hunks,
  }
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
