/**
 * A worksheet's drawing part (`xdr:wsDr`): pictures and charts with their cell anchors. Shapes,
 * SmartArt, slicers, and newer chart kinds are counted for the import report and left out.
 */
import { readRelationships, resolveRelationshipTarget, type Relationship } from '../../ooxml/opc.js'
import { decodeText, type ZipReader } from '../../ooxml/zip.js'
import type { SnapshotDrawing, IndexPoint } from '../snapshot.js'
import type { ChartOriginal, DrawingAnchor } from '../types.js'
import { chartSpecHash, readChart } from './chart.js'
import type { Theme } from './colors.js'
import { imageSize, sniffImageType } from './images.js'
import type { ImportIssues } from './issues.js'
import { child, descendants, numAttr, parseXmlTree, type XNode } from './xml.js'

export const CHART_STYLE_REL = 'http://schemas.microsoft.com/office/2011/relationships/chartStyle'
export const CHART_COLORS_REL = 'http://schemas.microsoft.com/office/2011/relationships/chartColorStyle'

const CHART_URI = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
const SLICER_URIS = ['http://schemas.microsoft.com/office/drawing/2010/slicer', 'http://schemas.microsoft.com/office/drawing/2012/timeslicer']

export interface AssetSink {
  /** Stores bytes as an asset (deduplicated) and returns its SHA-256. */
  add(bytes: Uint8Array, mimeType: string, size?: { width: number; height: number } | null): string
}

export interface DrawingReadContext {
  zip: ZipReader
  theme: Theme
  issues: ImportIssues
  assets: AssetSink
}

const px = (emu: number | undefined) => Math.round(((emu ?? 0) / 9525) * 100) / 100

/** An element's text as a finite number, or undefined. */
function numberText(node: XNode | null): number | undefined {
  const text = node?.text.trim()
  if (!text) return undefined
  const value = Number(text)
  return Number.isFinite(value) ? value : undefined
}

function point(node: XNode | null): IndexPoint | null {
  if (!node) return null
  const col = numberText(child(node, 'xdr:col'))
  const row = numberText(child(node, 'xdr:row'))
  if (col === undefined || row === undefined) return null
  return { row: Math.max(0, Math.trunc(row)), col: Math.max(0, Math.trunc(col)), dx: px(numberText(child(node, 'xdr:colOff'))), dy: px(numberText(child(node, 'xdr:rowOff'))) }
}

type IndexAnchor = Omit<DrawingAnchor, 'from' | 'to'> & { from: IndexPoint; to?: IndexPoint }

/** The anchor of a `twoCellAnchor`/`oneCellAnchor`/`absoluteAnchor`, with the object's size from its own transform. */
function readAnchor(anchor: XNode, size: { width: number; height: number } | null): IndexAnchor | null {
  if (anchor.name === 'xdr:absoluteAnchor') {
    const pos = child(anchor, 'xdr:pos')
    const ext = child(anchor, 'xdr:ext')
    return {
      type: 'absolute', from: { row: 0, col: 0, dx: 0, dy: 0 },
      x: px(numAttr(pos, 'x')), y: px(numAttr(pos, 'y')), width: px(numAttr(ext, 'cx')), height: px(numAttr(ext, 'cy')),
    }
  }
  const from = point(child(anchor, 'xdr:from'))
  if (!from) return null
  if (anchor.name === 'xdr:oneCellAnchor') {
    const ext = child(anchor, 'xdr:ext')
    return { type: 'oneCell', from, width: px(numAttr(ext, 'cx')), height: px(numAttr(ext, 'cy')) }
  }
  const to = point(child(anchor, 'xdr:to'))
  if (!to) return null
  // "Move but don't size with cells": the model's one-cell anchor, sized from the object's transform.
  if (anchor.attrs.editAs === 'oneCell' && size && size.width > 0 && size.height > 0) return { type: 'oneCell', from, width: size.width, height: size.height }
  return { type: 'twoCell', from, to }
}

function transformSize(xfrm: XNode | null): { width: number; height: number } | null {
  const ext = child(xfrm, 'a:ext')
  return ext ? { width: px(numAttr(ext, 'cx')), height: px(numAttr(ext, 'cy')) } : null
}

/** Resolves `mc:AlternateContent`: the first choice we read, else the fallback. */
function unwrap(node: XNode, issues: ImportIssues): XNode[] {
  if (node.name !== 'mc:AlternateContent') return [node]
  const choice = child(node, 'mc:Choice')
  if (choice && descendants(choice, 'a:graphicData').some((data) => data.attrs.uri?.includes('chartex'))) {
    issues.add('modern_charts')
    return []
  }
  if (choice && descendants(choice, 'a:graphicData').some((data) => SLICER_URIS.includes(data.attrs.uri ?? ''))) {
    issues.add('slicers')
    return []
  }
  const fallback = child(node, 'mc:Fallback')
  return (fallback ?? choice)?.children ?? []
}

/** Reads the drawing part of a sheet into drawings with index anchors. */
export function readDrawingPart(partPath: string, context: DrawingReadContext): SnapshotDrawing[] {
  const xml = context.zip.readText(partPath)
  if (xml === null) return []
  const root = parseXmlTree(xml)
  const relationships = readRelationships(context.zip, partPath)
  const rels = new Map(relationships.map((rel) => [rel.id, rel]))
  const drawings: SnapshotDrawing[] = []
  let z = 0
  for (const top of root.children) {
    for (const anchor of unwrap(top, context.issues)) {
      if (!['xdr:twoCellAnchor', 'xdr:oneCellAnchor', 'xdr:absoluteAnchor'].includes(anchor.name)) continue
      const objects = anchor.children.flatMap((item) => unwrap(item, context.issues))
      for (const object of objects) {
        const drawing = readObject(object, anchor, partPath, rels, context)
        if (drawing) drawings.push({ ...drawing, z: ++z } as SnapshotDrawing)
      }
    }
  }
  return drawings
}

function nonVisual(object: XNode, tag: string): { name?: string; alt?: string; hidden?: true } {
  const props = child(child(object, tag), 'xdr:cNvPr')
  const out: { name?: string; alt?: string; hidden?: true } = {}
  if (props?.attrs.name) out.name = props.attrs.name
  const alt = props?.attrs.descr || props?.attrs.title
  if (alt) out.alt = alt
  if (props?.attrs.hidden === '1' || props?.attrs.hidden === 'true') out.hidden = true
  return out
}

function readObject(object: XNode, anchorNode: XNode, partPath: string, rels: Map<string, Relationship>, context: DrawingReadContext): Omit<SnapshotDrawing, 'z'> | null {
  switch (object.name) {
    case 'xdr:pic': {
      const blip = descendants(object, 'a:blip')[0]
      const rid = blip?.attrs['r:embed']
      if (!rid) {
        if (blip?.attrs['r:link']) context.issues.add('linked_images')
        return null
      }
      const rel = rels.get(rid)
      const target = rel && rel.targetMode === 'Internal' ? resolveRelationshipTarget(partPath, rel.target) : null
      const bytes = target ? context.zip.read(target) : null
      if (!bytes) return null
      const mimeType = sniffImageType(bytes, target!.split('.').pop() ?? '')
      if (!mimeType) return null
      if (mimeType === 'image/x-emf' || mimeType === 'image/x-wmf') context.issues.add('metafile_images')
      const natural = imageSize(bytes, mimeType)
      const sha256 = context.assets.add(bytes, mimeType, natural)
      const anchor = readAnchor(anchorNode, transformSize(child(child(object, 'xdr:spPr'), 'a:xfrm')))
      if (!anchor) return null
      const image: { sha256: string; mimeType: string; width?: number; height?: number; crop?: { left: number; top: number; right: number; bottom: number } } = { sha256, mimeType }
      if (natural) {
        image.width = natural.width
        image.height = natural.height
      }
      const crop = descendants(object, 'a:srcRect')[0]
      if (crop) {
        const fraction = (name: string) => Math.max(0, Math.min(1, (numAttr(crop, name) ?? 0) / 100_000))
        const value = { left: fraction('l'), top: fraction('t'), right: fraction('r'), bottom: fraction('b') }
        if (value.left || value.top || value.right || value.bottom) image.crop = value
      }
      return { id: '', kind: 'image', anchor, image, ...nonVisual(object, 'xdr:nvPicPr') } as Omit<SnapshotDrawing, 'z'>
    }
    case 'xdr:graphicFrame': {
      const data = descendants(object, 'a:graphicData')[0]
      const uri = data?.attrs.uri ?? ''
      if (SLICER_URIS.includes(uri)) {
        context.issues.add('slicers')
        return null
      }
      if (uri !== CHART_URI) {
        if (uri.includes('chartex')) context.issues.add('modern_charts')
        else context.issues.add('shapes')
        return null
      }
      const rid = child(data, 'c:chart')?.attrs['r:id']
      const rel = rid ? rels.get(rid) : undefined
      const target = rel && rel.targetMode === 'Internal' ? resolveRelationshipTarget(partPath, rel.target) : null
      if (!target) return null
      const chart = readChartPart(target, context)
      if (!chart) {
        context.issues.add('chart_types')
        return null
      }
      const anchor = readAnchor(anchorNode, transformSize(child(object, 'xdr:xfrm')))
      if (!anchor) return null
      return { id: '', kind: 'chart', anchor, chart: chart.spec, ...(chart.original ? { original: chart.original } : {}), ...nonVisual(object, 'xdr:nvGraphicFramePr') } as Omit<SnapshotDrawing, 'z'>
    }
    case 'xdr:sp':
    case 'xdr:grpSp':
    case 'xdr:cxnSp':
      context.issues.add('shapes')
      return null
    default:
      return null
  }
}

const STRIPPED_CHART_TAGS = new Set(['externalData', 'userShapes'])

/** Whether raw XML part bytes are safe to keep/embed (no DOCTYPE/ENTITY, valid XML tree). */
export function isSafeXmlPart(bytes: Uint8Array): boolean {
  try {
    const text = decodeText(bytes)
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) return false
    parseXmlTree(text)
    return true
  } catch {
    return false
  }
}

/** Finds the index of the `>` ending an XML tag starting at `from`, skipping quoted attributes. */
function findTagEnd(xml: string, from: number): number {
  let quote = 0
  for (let i = from; i < xml.length; i++) {
    const code = xml.charCodeAt(i)
    if (quote) {
      if (code === quote) quote = 0
    } else if (code === 34 || code === 39) {
      quote = code
    } else if (code === 62) {
      return i
    }
  }
  return xml.length
}

/**
 * Removes the parts of a chart that refer to relationships we do not keep (embedded data, user
 * shapes) in a single linear O(n) pass with no backtracking regexes.
 */
export function stripChartRelationships(xml: string): string {
  let out = ''
  let pos = 0
  let skipTag: string | null = null
  let skipDepth = 0
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos)
    if (lt === -1) {
      if (!skipTag) out += xml.slice(pos)
      break
    }
    if (!skipTag && lt > pos) out += xml.slice(pos, lt)
    const next = xml.charCodeAt(lt + 1)
    if (next === 63 /* ? */) {
      const end = xml.indexOf('?>', lt + 2)
      const stop = end === -1 ? xml.length : end + 2
      if (!skipTag) out += xml.slice(lt, stop)
      pos = stop
      continue
    }
    if (next === 33 /* ! */) {
      let stop: number
      if (xml.startsWith('<!--', lt)) {
        const end = xml.indexOf('-->', lt + 4)
        stop = end === -1 ? xml.length : end + 3
      } else if (xml.startsWith('<![CDATA[', lt)) {
        const end = xml.indexOf(']]>', lt + 9)
        stop = end === -1 ? xml.length : end + 3
      } else {
        const end = xml.indexOf('>', lt + 2)
        stop = end === -1 ? xml.length : end + 1
      }
      if (!skipTag) out += xml.slice(lt, stop)
      pos = stop
      continue
    }
    const gt = findTagEnd(xml, lt + 1)
    const stop = gt < xml.length ? gt + 1 : xml.length
    const inner = xml.slice(lt + 1, gt)
    const closing = inner.charCodeAt(0) === 47 /* / */
    const selfClosing = !closing && inner.charCodeAt(inner.length - 1) === 47
    const body = closing ? inner.slice(1).trim() : selfClosing ? inner.slice(0, -1) : inner
    let nameEnd = 0
    while (nameEnd < body.length && body.charCodeAt(nameEnd) > 32) nameEnd++
    const rawName = body.slice(0, nameEnd)
    const colon = rawName.indexOf(':')
    const localName = colon === -1 ? rawName : rawName.slice(colon + 1)
    if (skipTag) {
      if (localName === skipTag) {
        if (closing) {
          if (--skipDepth === 0) skipTag = null
        } else if (!selfClosing) {
          skipDepth++
        }
      }
      pos = stop
      continue
    }
    if (!closing && STRIPPED_CHART_TAGS.has(localName)) {
      if (!selfClosing) {
        skipTag = localName
        skipDepth = 1
      }
      pos = stop
      continue
    }
    out += xml.slice(lt, stop)
    pos = stop
  }
  return out
}

function readChartPart(partPath: string, context: DrawingReadContext): { spec: NonNullable<ReturnType<typeof readChart>>['spec']; original?: ChartOriginal } | null {
  const xml = context.zip.readText(partPath)
  if (xml === null) return null
  const read = readChart(parseXmlTree(xml), context.theme)
  if (!read) return null
  if (read.flattened) context.issues.add('three_d_charts')
  if (read.approximated) context.issues.add('chart_types')
  const relationships = readRelationships(context.zip, partPath)
  const stripped = stripChartRelationships(xml)
  if (/<!DOCTYPE|<!ENTITY/i.test(stripped)) return { spec: read.spec }
  // Keep the part only when nothing left in it points at a relationship we would not write.
  const dangling = relationships.some((rel) => rel.type !== CHART_STYLE_REL && rel.type !== CHART_COLORS_REL
    && (stripped.includes(`"${rel.id}"`) || stripped.includes(`'${rel.id}'`)))
  if (dangling) return { spec: read.spec }
  const original: ChartOriginal = {
    part: context.assets.add(new TextEncoder().encode(stripped), 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml'),
    specHash: chartSpecHash(read.spec),
  }
  for (const rel of relationships) {
    if (rel.targetMode !== 'Internal' || (rel.type !== CHART_STYLE_REL && rel.type !== CHART_COLORS_REL)) continue
    const target = resolveRelationshipTarget(partPath, rel.target)
    const bytes = target ? context.zip.read(target) : null
    if (!bytes || !isSafeXmlPart(bytes)) continue
    if (rel.type === CHART_STYLE_REL) original.style = context.assets.add(bytes, 'application/vnd.ms-office.chartstyle+xml')
    else original.colors = context.assets.add(bytes, 'application/vnd.ms-office.chartcolorstyle+xml')
  }
  return { spec: read.spec, original }
}
