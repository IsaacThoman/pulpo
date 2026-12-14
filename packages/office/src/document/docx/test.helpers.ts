/** Fixtures, hand-built packages, and model canonicalization for the DOCX codec's tests. */
import { readdirSync, readFileSync } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'
import type { DocumentModel } from '../model.js'
import { documentSchema } from '../schema.js'
import { BUILTIN_DOCUMENT_DEFAULTS, BUILTIN_STYLES, type DocumentStyle } from '../styles.js'
import type { DocumentJSON } from '../ydoc.js'

const FIXTURES = new URL('../../../test-fixtures/docx/', import.meta.url)

/** The `.docx` files of the fixture corpus (see its README). */
export function fixtureNames(): string[] {
  return readdirSync(FIXTURES).filter((name) => name.endsWith('.docx')).sort()
}

export function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(name, FIXTURES)))
}

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

export interface BuiltPart {
  /** Package path, e.g. `word/styles.xml`. */
  path: string
  contentType?: string
  /** The relationship type's last segment (`styles`, `numbering`, `image`, …) from the main part. */
  relType?: string
  content: string | Uint8Array
}

/**
 * A minimal `.docx`: `body` is the inside of `w:body`, wrapped with the usual namespaces;
 * `parts` adds others (related to the main part when they have a `relType`, as `rId<n>`).
 */
export function buildDocx(body: string, parts: BuiltPart[] = [], options: { mainRels?: string; strict?: boolean } = {}): Uint8Array {
  const overrides = parts.filter((part) => part.contentType).map((part) => `<Override PartName="/${part.path}" ContentType="${part.contentType}"/>`).join('')
  const rels = parts.map((part, index) => part.relType
    ? `<Relationship Id="rId${index + 1}" Type="${REL}/${part.relType}" Target="${part.path.replace(/^word\//, '')}"/>`
    : '').join('')
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="emf" ContentType="image/x-emf"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${overrides}</Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`),
    'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" mc:Ignorable="w14"><w:body>${body}</w:body></w:document>`),
    'word/_rels/document.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}${options.mainRels ?? ''}</Relationships>`),
  }
  for (const part of parts) files[part.path] = typeof part.content === 'string' ? strToU8(part.content) : part.content
  if (options.strict) {
    // Strict OOXML: the same markup in the ISO namespaces and relationship types.
    for (const [path, bytes] of Object.entries(files)) {
      if (!/\.(xml|rels)$/.test(path)) continue
      files[path] = strToU8(new TextDecoder().decode(bytes)
        .replaceAll(W_NS, 'http://purl.oclc.org/ooxml/wordprocessingml/main')
        .replaceAll(`${REL}/`, 'http://purl.oclc.org/ooxml/officeDocument/relationships/')
        .replaceAll(`"${R_NS}"`, '"http://purl.oclc.org/ooxml/officeDocument/relationships"'))
    }
  }
  return zipSync(files)
}

/** Wraps a part's inner XML in a root element with the WordprocessingML namespaces. */
export function wordPart(root: string, inner: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:${root} xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">${inner}</w:${root}>`
}

export const CONTENT_TYPES = {
  styles: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml',
  numbering: 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml',
  footnotes: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml',
  comments: 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
  header: 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
  footer: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml',
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
} as const

/** Every node of a body, depth first. */
export function* nodes(node: DocumentJSON): Generator<DocumentJSON> {
  yield node
  for (const child of node.content ?? []) yield* nodes(child)
}

const SLOTS = ['headerDefault', 'headerFirst', 'headerEven', 'footerDefault', 'footerFirst', 'footerEven'] as const

/**
 * A model with the ids an export may choose differently replaced by stable names in order of
 * first use: list ids, suggestion hunks, header/footer ids, preserved objects' bundle digests,
 * drawing ids and relationship ids inside preserved XML. Marks are sorted, and attribute
 * whitespace inside preserved XML is collapsed (XML writers normalize newlines in attributes).
 */
export function canonicalModel(model: DocumentModel): unknown {
  const copy = structuredClone(model)
  // Through the schema: adjacent text merged and default attributes filled, as in a Y.Doc.
  const schema = documentSchema()
  const normalize = (node: DocumentJSON) => schema.nodeFromJSON(node).toJSON() as DocumentJSON
  copy.body = normalize(copy.body)
  for (const key of Object.keys(copy.notes)) copy.notes[key] = normalize(copy.notes[key]!)
  for (const key of Object.keys(copy.headers)) copy.headers[key] = normalize(copy.headers[key]!)
  const maps = new Map<string, Map<string, string>>()
  const id = (kind: string, value: string) => {
    let map = maps.get(kind)
    if (!map) maps.set(kind, map = new Map())
    if (!map.has(value)) map.set(value, `${kind}${map.size + 1}`)
    return map.get(value)!
  }
  const visit = (node: DocumentJSON) => {
    const attrs = node.attrs as Record<string, unknown> | undefined
    if (attrs) {
      if (typeof attrs.listId === 'string' && attrs.listId !== 'none') attrs.listId = id('list', attrs.listId)
      if (typeof attrs.suggestion === 'string' && attrs.suggestion) {
        const [kind, change, hunk] = attrs.suggestion.split('|')
        attrs.suggestion = `${kind}|${change}|${id('hunk', hunk!)}`
      }
      if (typeof attrs.xml === 'string') {
        attrs.xml = attrs.xml
          .replace(/(<(?:wp:docPr|\w+:cNvPr)\b[^>]*?\s)id="\d+"/g, '$1id="#"')
          .replace(/\b(r:(?:id|embed|link|pict|dm|lo|qs|cs)|o:relid)="[^"]*"/g, '$1="#"')
          .replace(/="([^"]*)"/g, (_match, value: string) => `="${value.replace(/(?:\s|&#(?:9|10|13);)+/g, ' ')}"`)
        if (typeof attrs.asset === 'string') attrs.asset = 'bundle'
      }
    }
    if (node.marks) {
      node.marks.sort((left, right) => left.type < right.type ? -1 : left.type > right.type ? 1 : 0)
      for (const mark of node.marks) {
        const markAttrs = mark.attrs as Record<string, unknown> | undefined
        if (markAttrs && mark.type.startsWith('suggestion') && typeof markAttrs.id === 'string') markAttrs.id = id('hunk', markAttrs.id)
      }
    }
    node.content?.forEach(visit)
  }
  visit(copy.body)
  for (const key of Object.keys(copy.notes).sort()) visit(copy.notes[key]!)
  const sections: Record<string, unknown> = {}
  for (const [key, section] of Object.entries(copy.sections)) {
    const record = { ...section } as Record<string, unknown>
    for (const slot of SLOTS) if (typeof record[slot] === 'string') record[slot] = id('header', record[slot])
    sections[key] = record
  }
  const headers: Record<string, unknown> = {}
  for (const [key, header] of Object.entries(copy.headers)) {
    const mapped = maps.get('header')?.get(key)
    if (!mapped) continue
    visit(header)
    headers[mapped] = header
  }
  const lists: Record<string, unknown> = {}
  for (const [key, list] of Object.entries(copy.lists)) {
    const mapped = maps.get('list')?.get(key)
    if (mapped) lists[mapped] = { ...list, group: undefined }
  }
  // The effective style sheet: an export writes built-in styles the document only implies. A
  // line spacing without a rule is a multiple; table styles' own paragraph and run formatting
  // is flattened onto cells by imports, so it is left out.
  const styles: Record<string, DocumentStyle> = {}
  for (const [key, style] of Object.entries({ ...BUILTIN_STYLES, ...copy.styles })) {
    const paragraph = { ...style.paragraph }
    if (paragraph.lineSpacing != null && paragraph.lineSpacingRule == null) paragraph.lineSpacingRule = 'auto'
    styles[key] = style.type === 'table' ? { ...style, paragraph: {}, run: {} } : { ...style, paragraph }
  }
  return { ...copy, sections, headers, lists, styles, defaults: copy.defaults ?? BUILTIN_DOCUMENT_DEFAULTS }
}
