/** Builders shared by the document tests. */
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import * as Y from 'yjs'
import { documentSchema } from './schema.js'
import { applyDocumentNode, type DocumentJSON } from './ydoc.js'

export const ASSET = 'a'.repeat(64)

export const text = (value: string, marks?: DocumentJSON['marks']): DocumentJSON => marks ? { type: 'text', text: value, marks } : { type: 'text', text: value }
export const p = (content: string | DocumentJSON[], attrs?: Record<string, unknown>): DocumentJSON => ({
  type: 'paragraph',
  ...(attrs ? { attrs } : {}),
  ...(typeof content === 'string' ? (content ? { content: [text(content)] } : {}) : content.length ? { content } : {}),
})
export const cell = (content: string, attrs?: Record<string, unknown>, type = 'tableCell'): DocumentJSON => ({ type, ...(attrs ? { attrs } : {}), content: [p(content)] })
export const doc = (...content: DocumentJSON[]): DocumentJSON => ({ type: 'doc', content })

export const node = (json: DocumentJSON): ProseMirrorNode => {
  const result = documentSchema().nodeFromJSON(json)
  result.check()
  return result
}

/** A document using every node and mark of the schema. */
export function richDocument(): DocumentJSON {
  return doc(
    p('Quarterly report', { styleId: 'Title', blockId: 'b-title' }),
    p('Overview', { styleId: 'Heading1', keepWithNext: true }),
    p([
      text('Plain '),
      text('bold', [{ type: 'bold' }]),
      text(' and '),
      text('italic link', [{ type: 'italic' }, { type: 'link', attrs: { href: 'https://example.com' } }]),
      text(' styled', [{ type: 'textStyle', attrs: { fontFamily: 'Georgia', fontSize: 14, color: '#ff0000', backgroundColor: '#eeeeee', caps: 'small', letterSpacing: 1 } }]),
      text(' under', [{ type: 'underline', attrs: { variant: 'double' } }]),
      text(' struck', [{ type: 'strike', attrs: { double: true } }]),
      text('2', [{ type: 'superscript' }]),
      text('x', [{ type: 'subscript' }]),
      text(' marked', [{ type: 'highlight', attrs: { color: '#ffff00' } }]),
      { type: 'hardBreak' },
      text('commented', [{ type: 'comment', attrs: { threadId: 'c1' } }]),
      text(' added', [{ type: 'suggestionInsert', attrs: { id: 's1', changeId: 'ch1', author: 'Ana', date: '2026-12-01T10:00:00Z' } }]),
      text(' removed', [{ type: 'suggestionDelete', attrs: { id: 's1', changeId: 'ch1', author: 'Ana', date: '2026-12-01T10:00:00Z' } }]),
      text(' reformatted', [{ type: 'bold' }, { type: 'suggestionFormat', attrs: { id: 's2', changeId: 'ch1', author: 'Ana', previous: '[]' } }]),
      { type: 'noteRef', attrs: { noteId: 'n1', kind: 'footnote' } },
      { type: 'image', attrs: { asset: ASSET, alt: 'Chart', width: 320, height: 200, wrap: 'square', anchor: { horizontal: { relativeTo: 'column', align: 'right' } }, crop: { top: 0.1 }, rotation: 90 } },
      { type: 'field', attrs: { kind: 'page', cached: '3' } },
      { type: 'inlineMath', attrs: { latex: 'e^{i\\pi}+1=0' } },
      { type: 'preservedInline', attrs: { kind: 'shape', label: 'Arrow', xml: '<w:drawing/>', parts: { rId5: ASSET }, preview: ASSET, width: 40, height: 20 } },
    ], {
      textAlign: 'justify', indentLeft: 18, indentRight: 9, indentFirstLine: -18, spaceBefore: 6, spaceAfter: 12,
      lineSpacing: 1.5, lineSpacingRule: 'auto', keepLines: true, pageBreakBefore: true, widowControl: false, contextualSpacing: true,
      outlineLevel: 2, shading: '#f0f0f0', borders: { top: { style: 'single', width: 1, color: '#000000', space: 1 } },
      tabs: [{ position: 72, align: 'right', leader: 'dot' }], dir: 'rtl', markFormat: { bold: true },
    }),
    p('First', { listId: 'L1', listLevel: 0 }),
    p('Nested', { listId: 'L1', listLevel: 1 }),
    p('Done', { listId: 'C1', listLevel: 0, checked: true }),
    {
      type: 'table',
      attrs: { styleId: 'TableGrid', align: 'center', indent: 0, width: 100, widthType: 'pct', layout: 'fixed', borders: { insideH: { style: 'single', width: 0.5, color: null } } },
      content: [
        { type: 'tableRow', attrs: { height: 20, heightRule: 'exact', cantSplit: true }, content: [cell('Name', { colwidth: [120] }, 'tableHeader'), cell('Value', { colwidth: [80] }, 'tableHeader')] },
        { type: 'tableRow', content: [cell('Merged', { colspan: 2, backgroundColor: '#ddeeff', verticalAlign: 'middle', padding: { left: 5 } })] },
      ],
    },
    { type: 'codeBlock', attrs: { language: 'ts' }, content: [text('const x = 1')] },
    { type: 'horizontalRule' },
    { type: 'blockMath', attrs: { latex: '\\int_0^1 x\\,dx' } },
    { type: 'preservedBlock', attrs: { kind: 'chart', label: 'Revenue' } },
    { type: 'tableOfContents', attrs: { minLevel: 1, maxLevel: 3, hyperlinks: true, pageNumbers: true } },
    { type: 'pageBreak' },
    { type: 'sectionBreak', attrs: { sectionId: 's2' } },
    p([text('Column one'), { type: 'hardBreak', attrs: { kind: 'column' } }, text('Column two')]),
    p('Inserted block', { suggestion: 'insert|ch1|s3' }),
  )
}

/** A Y.Doc whose body is `json`. */
export function ydocWith(json: DocumentJSON): Y.Doc {
  const ydoc = new Y.Doc()
  applyDocumentNode(ydoc, node(json))
  return ydoc
}
