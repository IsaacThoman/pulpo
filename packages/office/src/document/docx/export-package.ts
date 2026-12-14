/**
 * Finishes the package the `docx` package wrote: our styles and numbering parts replace its
 * own, pictures and preserved objects' parts are added with their relationships (content refers
 * to them by `rIdPulpo<n>` ids, resolved here per part), and note formats go into the settings.
 */
import {
  CONTENT_TYPES_PART,
  escapeXmlAttribute,
  parseContentTypes,
  parseRelationships,
  readZip,
  relationshipsPartFor,
  relativeRelationshipTarget,
  serializeContentTypes,
  serializeRelationships,
  writeZip,
  type Relationship,
} from '../../ooxml/index.js'
import type { ListDefinition } from '../lists.js'
import type { DocumentStyle, StyleSheet } from '../styles.js'
import { numberingPart, stylesPart } from './write.js'

export interface PendingRelationship {
  /** The id content uses (`rIdPulpo<n>`), kept as the relationship id. */
  id: string
  type: string
  target: { part: string } | { url: string }
}

export interface ExtraPart {
  path: string
  data: Uint8Array
  contentType: string | null
  /** The part's own relationships (bundled parts), by their original ids. */
  relationships?: PendingRelationship[]
}

/** A part the main document relates to (`word/_rels/document.xml.rels`) without referring to it in its XML. */
export interface DocumentPart {
  path: string
  data: Uint8Array
  contentType: string
  relationshipType: string
}

export interface FinishOptions {
  sheet: StyleSheet
  language: string | null
  numId: (listId: string) => number | null
  lists: { listId: string; numId: number; definition: ListDefinition }[]
  extraParts: ExtraPart[]
  documentParts: DocumentPart[]
  relationships: PendingRelationship[]
  footnoteFormat: string | null
  endnoteFormat: string | null
}

const PLACEHOLDER = /rIdPulpo\d+/g

const MEDIA_EXTENSIONS: Readonly<Record<string, string>> = Object.freeze({
  png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', tiff: 'image/tiff', tif: 'image/tiff',
  webp: 'image/webp', emf: 'image/x-emf', wmf: 'image/x-wmf', svg: 'image/svg+xml',
})

const TOC_STYLES = (): DocumentStyle[] => Array.from({ length: 9 }, (_, index) => ({
  id: `TOC${index + 1}`, name: `toc ${index + 1}`, type: 'paragraph' as const, basedOn: 'Normal', next: 'Normal', builtin: true, order: 39,
  paragraph: { indentLeft: index * 11, spaceAfter: 5 }, run: {},
}))

const DEFAULT_NOTE_FORMATS = { footnote: 'decimal', endnote: 'lowerRoman' } as const
const ALLOWED_NOTE_FORMATS: ReadonlySet<string> = new Set([
  'decimal', 'lowerRoman', 'upperRoman', 'lowerLetter', 'upperLetter', 'decimalZero', 'ordinal', 'chicago',
])

function relationshipFor(pending: PendingRelationship, fromPart: string): Relationship {
  return 'url' in pending.target
    ? { id: pending.id, type: pending.type, target: pending.target.url, targetMode: 'External' }
    : { id: pending.id, type: pending.type, target: relativeRelationshipTarget(fromPart, pending.target.part), targetMode: 'Internal' }
}

export function finishPackage(bytes: Uint8Array, options: FinishOptions): Uint8Array {
  const zip = readZip(bytes)
  const files = new Map<string, Uint8Array>()
  for (const entry of zip.entries) {
    const data = zip.read(entry.path)
    if (data) files.set(entry.path, data)
  }
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  const text = (path: string) => files.has(path) ? decoder.decode(files.get(path)!) : null
  const types = parseContentTypes(text(CONTENT_TYPES_PART) ?? '<Types/>')

  // Styles and numbering.
  const documentXml = text('word/document.xml') ?? ''
  const styles = Object.values(options.sheet.styles)
  if (documentXml.includes('w:val="TOC') || documentXml.includes('Table of Contents')) {
    for (const style of TOC_STYLES()) if (!options.sheet.styles[style.id]) styles.push(style)
  }
  files.set('word/styles.xml', encoder.encode(stylesPart({ defaults: options.sheet.defaults, styles, language: options.language, numId: options.numId })))
  files.set('word/numbering.xml', encoder.encode(numberingPart(options.lists)))

  // Note number formats (document-wide, in the settings).
  const settings = text('word/settings.xml')
  if (settings) {
    const footnoteFormat = options.footnoteFormat && ALLOWED_NOTE_FORMATS.has(options.footnoteFormat) ? options.footnoteFormat : null
    const endnoteFormat = options.endnoteFormat && ALLOWED_NOTE_FORMATS.has(options.endnoteFormat) ? options.endnoteFormat : null
    const notes = [
      footnoteFormat && footnoteFormat !== DEFAULT_NOTE_FORMATS.footnote ? `<w:footnotePr><w:numFmt w:val="${escapeXmlAttribute(footnoteFormat)}"/></w:footnotePr>` : '',
      endnoteFormat && endnoteFormat !== DEFAULT_NOTE_FORMATS.endnote ? `<w:endnotePr><w:numFmt w:val="${escapeXmlAttribute(endnoteFormat)}"/></w:endnotePr>` : '',
    ].join('')
    if (notes) files.set('word/settings.xml', encoder.encode(settings.includes('<w:compat>') ? settings.replace('<w:compat>', `${notes}<w:compat>`) : settings.replace('</w:settings>', `${notes}</w:settings>`)))
  }

  // Added parts, with their own relationships.
  for (const part of options.extraParts) {
    if (files.has(part.path)) continue
    files.set(part.path, part.data)
    const extension = part.path.slice(part.path.lastIndexOf('.') + 1).toLowerCase()
    if (part.contentType) {
      if (MEDIA_EXTENSIONS[extension] === part.contentType && !types.defaults.has(extension)) types.defaults.set(extension, part.contentType)
      else if (types.defaults.get(extension) !== part.contentType) types.overrides.set(part.path.toLowerCase(), part.contentType)
    } else if (MEDIA_EXTENSIONS[extension] && !types.defaults.has(extension)) {
      types.defaults.set(extension, MEDIA_EXTENSIONS[extension])
    }
    if (part.relationships?.length) {
      files.set(relationshipsPartFor(part.path), encoder.encode(serializeRelationships(part.relationships.map((relationship) => relationshipFor(relationship, part.path)))))
    }
  }

  // Parts of the main document that its XML does not refer to.
  if (options.documentParts.length) {
    const relsPath = relationshipsPartFor('word/document.xml')
    const relationships = parseRelationships(text(relsPath) ?? '<Relationships/>')
    for (const part of options.documentParts) {
      if (files.has(part.path)) continue
      files.set(part.path, part.data)
      types.overrides.set(part.path.toLowerCase(), part.contentType)
      let index = relationships.length + 1
      while (relationships.some((relationship) => relationship.id === `rId${index}`)) index++
      relationships.push({ id: `rId${index}`, type: part.relationshipType, target: part.path.slice('word/'.length), targetMode: 'Internal' })
    }
    files.set(relsPath, encoder.encode(serializeRelationships(relationships)))
  }

  // Relationships the content refers to, in each part that uses them.
  const pending = new Map(options.relationships.map((relationship) => [relationship.id, relationship]))
  if (pending.size) {
    for (const [path, data] of files) {
      if (!/^word\/[^/]+\.xml$/.test(path)) continue
      const xml = decoder.decode(data)
      const used = new Set(xml.match(PLACEHOLDER) ?? [])
      if (!used.size) continue
      const relsPath = relationshipsPartFor(path)
      const existing = text(relsPath)
      const relationships = existing ? parseRelationships(existing) : []
      for (const id of used) {
        const relationship = pending.get(id)
        if (relationship && !relationships.some((candidate) => candidate.id === id)) relationships.push(relationshipFor(relationship, path))
      }
      files.set(relsPath, encoder.encode(serializeRelationships(relationships)))
    }
  }
  files.set(CONTENT_TYPES_PART, encoder.encode(serializeContentTypes(types)))

  const order = [CONTENT_TYPES_PART, '_rels/.rels', 'word/document.xml']
  const paths = [...order.filter((path) => files.has(path)), ...[...files.keys()].filter((path) => !order.includes(path))]
  return writeZip(paths.map((path) => ({ path, data: files.get(path)!, compress: !/\.(png|jpe?g|gif|webp|xlsx|docx|pptx)$/i.test(path) })))
}
