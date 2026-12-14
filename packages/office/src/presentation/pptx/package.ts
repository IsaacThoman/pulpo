/**
 * Reading a `.pptx` package for the parser: parts as XML trees (cached), relationships resolved
 * to package paths, and binary parts turned into content-addressed assets.
 */
import { CONTENT_TYPES_PART, contentTypeOf, parseContentTypes, readRelationships, relationshipTypeName, resolveRelationshipTarget, type ContentTypes } from '../../ooxml/opc.js'
import type { ZipReader } from '../../ooxml/zip.js'
import { sha256Hex } from '../hash.js'
import type { AssetRef, RelTarget } from '../model.js'
import { imageSize } from './image-size.js'
import { namespaceDeclarations, parseXmlTree, type XNode } from './xml.js'

/** A binary part found while parsing, to be stored as an asset of the document. */
export interface PptxAsset {
  /** Lowercase hex SHA-256 of `bytes`. */
  sha256: string
  mimeType: string
  bytes: Uint8Array
  width?: number
  height?: number
}

export interface ResolvedRel extends RelTarget {
  id: string
  /** The type's last segment (`slideLayout`, `image`, `diagramDrawing`, …) for matching. */
  kind: string
}

/** A relationship type's last path segment, whatever its base (transitional, strict, Microsoft). */
export const relKind = (type: string) => type.slice(type.lastIndexOf('/') + 1)

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp',
  svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff', emf: 'image/x-emf', wmf: 'image/x-wmf', wdp: 'image/vnd.ms-photo',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', wmv: 'video/x-ms-wmv', avi: 'video/x-msvideo', mpg: 'video/mpeg', mpeg: 'video/mpeg',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', wma: 'audio/x-ms-wma', mid: 'audio/midi',
}

/** Content types that name the same images, normalised (Office writes `image/x-emf` and `image/emf`). */
const MIME_ALIASES: Record<string, string> = { 'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg', 'image/emf': 'image/x-emf', 'image/wmf': 'image/x-wmf' }

export class PackageReader {
  readonly zip: ZipReader
  readonly contentTypes: ContentTypes
  /** Assets by SHA-256. */
  readonly assets = new Map<string, PptxAsset>()
  /** Media part paths that became assets → their SHA-256. */
  readonly mediaParts = new Map<string, string>()
  private readonly trees = new Map<string, XNode | null>()
  private readonly relCache = new Map<string, Map<string, ResolvedRel>>()
  private readonly nsCache = new Map<string, Record<string, string>>()
  private readonly assetByPath = new Map<string, AssetRef | null>()
  private readonly onUnreadable: (path: string, error: unknown) => void

  constructor(zip: ZipReader, onUnreadable: (path: string, error: unknown) => void) {
    this.zip = zip
    const types = zip.readText(CONTENT_TYPES_PART)
    this.contentTypes = types === null ? { defaults: new Map(), overrides: new Map() } : parseContentTypes(types)
    this.onUnreadable = onUnreadable
  }

  has(path: string): boolean {
    return this.zip.has(path)
  }

  contentType(path: string): string | null {
    return contentTypeOf(this.contentTypes, path)
  }

  /** A part's root element, or null when it is missing or not readable XML (reported once). */
  xml(path: string): XNode | null {
    if (this.trees.has(path)) return this.trees.get(path)!
    let tree: XNode | null = null
    const text = this.zip.readText(path)
    if (text !== null) {
      try {
        tree = parseXmlTree(text)
      } catch (error) {
        this.onUnreadable(path, error)
      }
    }
    this.trees.set(path, tree)
    return tree
  }

  /** Every namespace declared anywhere in a part (the root's first), for keeping XML from it. */
  namespaces(path: string): Record<string, string> {
    const cached = this.nsCache.get(path)
    if (cached) return cached
    const out: Record<string, string> = {}
    const visit = (node: XNode, depth: number) => {
      if (depth > 64) return
      for (const [prefix, uri] of Object.entries(namespaceDeclarations(node))) if (!(prefix in out)) out[prefix] = uri
      for (const child of node.c) visit(child, depth + 1)
    }
    const tree = this.xml(path)
    if (tree) visit(tree, 0)
    this.nsCache.set(path, out)
    return out
  }

  /** A part's relationships by id, with internal targets resolved to package paths. */
  rels(path: string): Map<string, ResolvedRel> {
    const cached = this.relCache.get(path)
    if (cached) return cached
    const out = new Map<string, ResolvedRel>()
    let list: ReturnType<typeof readRelationships> = []
    try {
      list = readRelationships(this.zip, path)
    } catch (error) {
      this.onUnreadable(`${path} relationships`, error)
    }
    for (const rel of list) {
      const kind = relKind(relationshipTypeName(rel.type))
      if (rel.targetMode === 'External') {
        out.set(rel.id, { id: rel.id, type: rel.type, kind, target: rel.target, external: true })
        continue
      }
      const target = resolveRelationshipTarget(path, rel.target)
      // Targets that would leave the package are dropped, as if missing.
      if (target) out.set(rel.id, { id: rel.id, type: rel.type, kind, target })
    }
    this.relCache.set(path, out)
    return out
  }

  /** The first internal relationship of a kind (`slideLayout`, `theme`, …). */
  relOfKind(path: string, kind: string): ResolvedRel | undefined {
    for (const rel of this.rels(path).values()) if (rel.kind === kind && !rel.external) return rel
    return undefined
  }

  mimeOf(path: string): string {
    const declared = this.contentType(path)?.toLowerCase()
    if (declared && declared !== 'application/octet-stream') return MIME_ALIASES[declared] ?? declared
    const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
    return MIME_BY_EXTENSION[extension] ?? 'application/octet-stream'
  }

  /** A media part as an asset (deduplicated by content), or null when it is missing. */
  asset(path: string): AssetRef | null {
    if (this.assetByPath.has(path)) return this.assetByPath.get(path)!
    let ref: AssetRef | null = null
    const bytes = this.zip.read(path)
    if (bytes) {
      const sha256 = sha256Hex(bytes)
      const mimeType = this.mimeOf(path)
      const existing = this.assets.get(sha256)
      const size = existing ? (existing.width && existing.height ? { width: existing.width, height: existing.height } : undefined) : mimeType.startsWith('image/') ? imageSize(bytes, mimeType) : undefined
      if (!existing) this.assets.set(sha256, { sha256, mimeType, bytes, ...size })
      ref = { sha256, mime: existing?.mimeType ?? mimeType, ...(size ? { width: size.width, height: size.height } : {}) }
      this.mediaParts.set(path, sha256)
    }
    this.assetByPath.set(path, ref)
    return ref
  }

  /** Adds a whole asset that is not a part (the kept-package zip). */
  addAsset(bytes: Uint8Array, mimeType: string): AssetRef {
    const sha256 = sha256Hex(bytes)
    if (!this.assets.has(sha256)) this.assets.set(sha256, { sha256, mimeType, bytes })
    return { sha256, mime: mimeType }
  }
}
