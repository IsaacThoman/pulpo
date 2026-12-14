/**
 * A `.docx` package opened for reading: the zip (with tight limits), parts parsed on demand and
 * cached, and each part's relationships resolved to package paths.
 */
import type { Document as XmlDocument } from '@xmldom/xmldom'
import {
  CONTENT_TYPES_PART,
  PACKAGE_RELATIONSHIPS_PART,
  contentTypeOf,
  identifyOfficePackage,
  parseContentTypes,
  parseRelationships,
  parseXmlDocument,
  readZip,
  relationshipsPartFor,
  relationshipTypeName,
  resolveRelationshipTarget,
  sniffContainer,
  XmlError,
  ZipError,
  type ContentTypes,
  type OfficePackage,
  type ZipLimits,
  type ZipReader,
} from '../../ooxml/index.js'
import { DocxError } from './errors.js'
import type { El } from './xml.js'

/** Zip limits for `.docx` imports: a word-processing file has few parts, and none is huge. */
export const DOCX_ZIP_LIMITS: Readonly<ZipLimits> = Object.freeze({
  maxEntries: 5_000,
  maxTotalBytes: 150 * 1024 * 1024,
  maxEntryBytes: 64 * 1024 * 1024,
  maxCompressionRatio: 200,
  ratioThresholdBytes: 1024 * 1024,
  maxPathLength: 512,
})

/** Longest XML part (characters) parsed into a DOM; `document.xml` of a 1,000-page report is ~20 MB. */
export const MAX_DOCX_XML_CHARS = 32 * 1024 * 1024

/** Cap on `.rels` and `[Content_Types].xml` parts before parsing. */
export const MAX_DOCX_METADATA_BYTES = 4 * 1024 * 1024

export interface PartRelationship {
  id: string
  /** Short type name (`image`, `hyperlink`, `header`, …) for transitional and strict types alike. */
  type: string
  /** The full relationship type URI. */
  typeUri: string
  /** The resolved package path, or the URL for external targets. */
  target: string
  external: boolean
}

export interface Part {
  path: string
  rels: ReadonlyMap<string, PartRelationship>
}

export class DocxPackage {
  readonly zip: ZipReader
  readonly info: OfficePackage
  private readonly documents = new Map<string, XmlDocument | null>()
  private readonly relationships = new Map<string, Map<string, PartRelationship>>()
  private contentTypes: ContentTypes | null = null

  constructor(bytes: Uint8Array) {
    const container = sniffContainer(bytes)
    // Password-protected Office files are an OLE compound file holding the encrypted package.
    if (container === 'cfb') {
      if (cfbHasStream(bytes, 'EncryptionInfo')) throw new DocxError('office_file_encrypted', 'This document is password-protected. Remove the password and upload it again to edit it')
      throw new DocxError('office_file_unreadable', 'This is an older Word file (.doc) renamed to .docx')
    }
    if (container !== 'zip') throw new DocxError('office_file_unreadable', "This file isn't a Word document")
    try {
      this.zip = readZip(bytes, DOCX_ZIP_LIMITS)
    } catch (error) {
      if (error instanceof ZipError) {
        if (error.code === 'zip_encrypted') throw new DocxError('office_file_encrypted', 'This document is password-protected', { cause: error })
        if (error.code === 'zip_too_large' || error.code === 'zip_ratio' || error.code === 'zip_too_many_entries') {
          throw new DocxError('office_file_too_large', 'This document is too large to edit', { cause: error })
        }
        throw new DocxError('office_file_unreadable', 'This document is damaged and cannot be read', { cause: error })
      }
      throw error
    }
    for (const metaPath of [PACKAGE_RELATIONSHIPS_PART, CONTENT_TYPES_PART]) {
      const metaEntry = this.zip.entry(metaPath)
      if (metaEntry && metaEntry.size > MAX_DOCX_METADATA_BYTES) {
        throw new DocxError('office_file_too_large', 'This document is too large to edit')
      }
    }
    const info = identifyOfficePackage(this.zip)
    if (!info || info.kind !== 'document') throw new DocxError('office_file_unreadable', "This file isn't a Word document")
    this.info = info
  }

  get mainPart(): string {
    return this.info.mainPart
  }

  has(path: string): boolean {
    return this.zip.has(path)
  }

  /** A part's bytes, or null. */
  bytes(path: string): Uint8Array | null {
    try {
      return this.zip.read(path)
    } catch (error) {
      if (error instanceof ZipError) throw new DocxError('office_file_unreadable', 'This document is damaged and cannot be read', { cause: error })
      throw error
    }
  }

  /** A part parsed as XML (cached), or null when it is missing. Malformed XML is a damaged file. */
  xml(path: string): XmlDocument | null {
    const cached = this.documents.get(path.toLowerCase())
    if (cached !== undefined) return cached
    const entry = this.zip.entry(path)
    let document: XmlDocument | null = null
    if (entry) {
      // UTF-8 text has at most as many characters as bytes.
      if (entry.size > MAX_DOCX_XML_CHARS * 2) throw new DocxError('office_file_too_large', 'This document is too large to edit')
      const text = this.zip.readText(path) ?? ''
      if (text.length > MAX_DOCX_XML_CHARS) throw new DocxError('office_file_too_large', 'This document is too large to edit')
      try {
        document = parseXmlDocument(text)
      } catch (error) {
        if (error instanceof XmlError) throw new DocxError('office_file_unreadable', `This document is damaged and cannot be read (${path})`, { cause: error })
        throw error
      }
    }
    this.documents.set(path.toLowerCase(), document)
    return document
  }

  root(path: string): El | null {
    return (this.xml(path)?.documentElement as El | null | undefined) ?? null
  }

  /** A part's relationships by id (internal targets resolved to package paths; unusable ones dropped). */
  rels(partPath: string): ReadonlyMap<string, PartRelationship> {
    const cached = this.relationships.get(partPath)
    if (cached) return cached
    const map = new Map<string, PartRelationship>()
    const relsPath = relationshipsPartFor(partPath)
    const entry = this.zip.entry(relsPath)
    if (entry && entry.size > MAX_DOCX_METADATA_BYTES) {
      throw new DocxError('office_file_too_large', 'This document is too large to edit')
    }
    const text = entry ? this.zip.readText(relsPath) : null
    if (text !== null) {
      let parsed: ReturnType<typeof parseRelationships> = []
      try {
        parsed = parseRelationships(text)
      } catch {
        parsed = []
      }
      for (const relationship of parsed) {
        const external = relationship.targetMode === 'External'
        const target = external ? relationship.target : resolveRelationshipTarget(partPath, relationship.target)
        if (target === null) continue
        map.set(relationship.id, { id: relationship.id, type: relationshipTypeName(relationship.type).split('/').pop()!, typeUri: relationship.type, target, external })
      }
    }
    this.relationships.set(partPath, map)
    return map
  }

  part(path: string): Part {
    return { path, rels: this.rels(path) }
  }

  /** The first relationship of a type from a part (`styles`, `numbering`, …). */
  related(partPath: string, type: string): PartRelationship | null {
    for (const relationship of this.rels(partPath).values()) {
      if (!relationship.external && relationship.type === type) return relationship
    }
    return null
  }

  contentType(path: string): string | null {
    if (!this.contentTypes) {
      const entry = this.zip.entry(CONTENT_TYPES_PART)
      if (entry && entry.size > MAX_DOCX_METADATA_BYTES) {
        throw new DocxError('office_file_too_large', 'This document is too large to edit')
      }
      const text = entry ? this.zip.readText(CONTENT_TYPES_PART) : null
      this.contentTypes = text ? parseContentTypes(text) : { defaults: new Map(), overrides: new Map() }
    }
    return contentTypeOf(this.contentTypes, path)
  }
}

/**
 * Whether an OLE compound file has a stream (directory entry) named `name`: password-protected
 * OOXML is a compound file with `EncryptionInfo` and `EncryptedPackage` streams. Directory
 * entries are UTF-16LE names; a byte search for the name is enough to tell the two apart.
 */
function cfbHasStream(bytes: Uint8Array, name: string): boolean {
  const needle = new Uint8Array(name.length * 2)
  for (let index = 0; index < name.length; index++) needle[index * 2] = name.charCodeAt(index)
  const limit = Math.min(bytes.length, 8 * 1024 * 1024) - needle.length
  outer: for (let offset = 0; offset <= limit; offset++) {
    for (let index = 0; index < needle.length; index++) if (bytes[offset + index] !== needle[index]) continue outer
    return true
  }
  return false
}
