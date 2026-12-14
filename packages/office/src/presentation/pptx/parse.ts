/**
 * `.pptx` (PresentationML) → deck model, keeping PowerPoint's structure: themes, masters,
 * layouts, and slides with placeholders that store only their overrides. Inheritance is not
 * resolved here (see `../render`).
 *
 * Hostile input: the zip is opened with the hardened reader (sizes, ratios, paths, CRCs), XML
 * refuses DOCTYPEs, relationship targets that leave the package are ignored, external targets are
 * recorded but never fetched, and slides, elements, nesting, and geometry are bounded
 * (`PptxLimits`). A part that is not readable XML is skipped and reported rather than failing the
 * deck; a package that is not a presentation fails with `PptxError`.
 */
import { identifyOfficePackage } from '../../ooxml/package.js'
import { readZip, sniffContainer, writeZip, ZipError, type ZipLimits } from '../../ooxml/zip.js'
import { partHash } from '../hash.js'
import {
  clampSlideDimension,
  type AssetRef, type Background, type ChartElement, type Deck, type GraphicElement, type GroupElement, type HeaderFooter, type ImageFill, type KeptPackage, type Layout, type Master,
  type MediaRef, type PictureElement, type PlaceholderRef, type RawXml, type RelTarget, type ShapeElement, type Slide, type SlideElement, type TableCell, type TableColumn, type TableElement,
  type TableFlags, type TableRow, type TableStyle, type TableStylePart, type Theme, type ThemeFonts, type Transition, type Xfrm,
} from '../model.js'
import { orderKeyAt } from '../ydeck.js'
import { parseChartPart } from './chart.js'
import {
  keepChildren, parseBlipFill, parseColor, parseEffects, parseFill, parseFillElement, parseGeometry, parseHyperlink, parseLine, parseListStyle,
  parseParagraphs, parseStyleRefs, parseTextBody, parseXfrm, partContext, referencedRels, toRelTarget, type PartContext,
} from './drawingml.js'
import { PackageReader, type PptxAsset, type ResolvedRel } from './package.js'
import { ParseReport, type PptxIssue, type PptxStats } from './report.js'
import { at, bool, findDeep, int, kid, kids, localName, num, rawXml, type XNode } from './xml.js'

export type PptxErrorCode = 'office_file_unreadable' | 'office_file_encrypted' | 'office_file_too_large'

/** Why a file could not be read as a presentation; `code` matches the server's error codes. */
export class PptxError extends Error {
  readonly code: PptxErrorCode
  constructor(code: PptxErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'PptxError'
    this.code = code
  }
}

export interface PptxLimits {
  zip: Partial<ZipLimits>
  slides: number
  /** Elements in one slide, layout, or master (nested ones included). */
  elementsPerPart: number
  /** Total elements parsed across the whole deck (masters, layouts, slides, nested). */
  maxTotalElements: number
  groupDepth: number
  /** Custom geometry path commands in the whole deck. */
  geometryCommands: number
  maxTableRows: number
  maxTableCols: number
  maxTableCells: number
  maxChartSeries: number
  maxChartPointsPerChart: number
}

export const DEFAULT_PPTX_LIMITS: Readonly<PptxLimits> = Object.freeze({
  zip: {},
  slides: 5_000,
  elementsPerPart: 20_000,
  maxTotalElements: 100_000,
  groupDepth: 32,
  geometryCommands: 4_000_000,
  maxTableRows: 500,
  maxTableCols: 100,
  maxTableCells: 10_000,
  maxChartSeries: 128,
  maxChartPointsPerChart: 50_000,
})

export interface ParsedPresentation {
  deck: Deck
  /** Pictures, media, and the kept-package zip, to store as the document's assets. */
  assets: PptxAsset[]
  issues: PptxIssue[]
  stats: PptxStats
  /** Typefaces the deck uses (theme fonts included). */
  fonts: string[]
  macroEnabled: boolean
  template: boolean
  slideshow: boolean
}

/* ------------------------------------------------------------------ elements */

interface TreeContext extends PartContext {
  ids: Set<string>
  /** cNvPr ids as written → the element id given (for connectors). */
  idMap: Map<string, string>
  elements: number
  deckElements: { count: number }
  visitedParts: ReadonlySet<string>
  limits: PptxLimits
}

function uniqueId(ctx: TreeContext, raw: string | undefined): string {
  const base = (raw ?? '').trim().slice(0, 64) || 'el'
  let id = base
  for (let n = 2; ctx.ids.has(id); n += 1) id = `${base}-${n}`
  ctx.ids.add(id)
  if (raw && !ctx.idMap.has(raw)) ctx.idMap.set(raw, id)
  return id
}

interface NonVisual {
  id: string
  name: string
  descr?: string
  title?: string
  hidden?: boolean
  link?: ShapeElement['link']
  placeholder?: PlaceholderRef
  /** The `cNv*Pr` element (locks, `txBox`, connections). */
  cNv?: XNode
  nvPr?: XNode
  extra: NonNullable<SlideElement['extra']>
  extraRels: Record<string, RelTarget>
}

const CNVPR_MODELLED = new Set(['a:hlinkClick'])

function nonVisual(nv: XNode | undefined, ctx: TreeContext): NonVisual {
  const cNvPr = nv?.c.find((child) => localName(child.n) === 'cNvPr')
  const cNv = nv?.c.find((child) => {
    const name = localName(child.n)
    return name !== 'cNvPr' && name.startsWith('cNv') && name.endsWith('Pr')
  })
  const nvPr = nv?.c.find((child) => localName(child.n) === 'nvPr')
  const info: NonVisual = { id: uniqueId(ctx, cNvPr?.a.id), name: cNvPr?.a.name ?? '', extra: {}, extraRels: {} }
  if (cNvPr?.a.descr) info.descr = cNvPr.a.descr
  if (cNvPr?.a.title) info.title = cNvPr.a.title
  if (bool(cNvPr?.a.hidden)) info.hidden = true
  const link = parseHyperlink(kid(cNvPr, 'a:hlinkClick'), ctx)
  if (link) info.link = link
  const keptCNvPr = keepChildren(cNvPr, CNVPR_MODELLED, ctx, info.extraRels)
  if (keptCNvPr) info.extra.cNvPr = keptCNvPr
  if (cNv) info.cNv = cNv
  if (nvPr) {
    info.nvPr = nvPr
    const ph = kid(nvPr, 'p:ph')
    if (ph) {
      const placeholder: PlaceholderRef = { type: ph.a.type ?? 'obj' }
      const idx = int(ph.a.idx)
      if (idx !== undefined) placeholder.idx = idx
      if (ph.a.orient === 'horz' || ph.a.orient === 'vert') placeholder.orient = ph.a.orient
      if (ph.a.sz === 'full' || ph.a.sz === 'half' || ph.a.sz === 'quarter') placeholder.size = ph.a.sz
      if (bool(ph.a.hasCustomPrompt)) placeholder.hasCustomPrompt = true
      info.placeholder = placeholder
    }
    const keptNvPr = keepChildren(nvPr, new Set(['p:ph']), ctx, info.extraRels)
    if (keptNvPr) info.extra.nvPr = keptNvPr
  }
  return info
}

function base(info: NonVisual, xfrm: Xfrm | undefined): Omit<ShapeElement, 'type'> {
  const element: Omit<ShapeElement, 'type'> = { id: info.id, name: info.name, z: '' }
  if (info.descr) element.descr = info.descr
  if (info.title) element.title = info.title
  if (info.hidden) element.hidden = true
  if (xfrm) element.xfrm = xfrm
  if (info.placeholder) element.placeholder = info.placeholder
  if (info.link) element.link = info.link
  return element
}

function finishExtras(element: SlideElement, info: NonVisual): void {
  if (Object.keys(info.extra).length) element.extra = { ...element.extra, ...info.extra }
  if (Object.keys(info.extraRels).length) element.extraRels = { ...element.extraRels, ...info.extraRels }
}

function keepElementChildren(element: SlideElement, node: XNode, modelled: ReadonlySet<string>, info: NonVisual, ctx: TreeContext): void {
  const kept = keepChildren(node, modelled, ctx, info.extraRels)
  if (kept) info.extra.element = kept
  finishExtras(element, info)
}

const SPPR_MODELLED = new Set(['a:xfrm', 'a:prstGeom', 'a:custGeom', 'a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill', 'a:ln', 'a:effectLst', 'a:effectDag'])

function keepSpPr(spPr: XNode | undefined, info: NonVisual, ctx: TreeContext): void {
  const kept = keepChildren(spPr, SPPR_MODELLED, ctx, info.extraRels)
  if (kept) info.extra.spPr = kept
}

function keepCNv(info: NonVisual, ctx: TreeContext, modelled: ReadonlySet<string> = new Set()): void {
  if (!info.cNv) return
  const kept = keepChildren(info.cNv, modelled, ctx, info.extraRels)
  if (kept) info.extra.cNvSpPr = kept
}

function mediaOf(info: NonVisual, ctx: TreeContext): MediaRef | undefined {
  const nvPr = info.nvPr
  if (!nvPr) return undefined
  const file = kid(nvPr, 'a:videoFile') ?? kid(nvPr, 'a:audioFile') ?? kid(nvPr, 'a:quickTimeFile')
  const embedded = findDeep(kid(nvPr, 'p:extLst'), 'p14:media')
  if (!file && !embedded) return undefined
  const media: MediaRef = { kind: file?.n === 'a:audioFile' ? 'audio' : 'video' }
  const embedRel = embedded?.a['r:embed'] ? ctx.rels.get(embedded.a['r:embed']) : undefined
  if (embedRel && !embedRel.external) {
    const asset = ctx.pkg.asset(embedRel.target)
    if (asset) {
      media.asset = asset
      if (asset.mime.startsWith('audio/')) media.kind = 'audio'
    }
  }
  const linkRel = file?.a['r:link'] ? ctx.rels.get(file.a['r:link']) : undefined
  if (linkRel?.external) {
    media.url = linkRel.target
    ctx.report.add('external_media')
  } else if (linkRel && !media.asset) {
    const asset = ctx.pkg.asset(linkRel.target)
    if (asset) media.asset = asset
  }
  ctx.report.add('media')
  return media
}

const UNDRAWABLE_IMAGES = /^image\/(x-emf|x-wmf|tiff|vnd\.ms-photo)$/

function noteImage(fill: ImageFill | undefined, ctx: TreeContext): void {
  if (fill?.image && !fill.svg && UNDRAWABLE_IMAGES.test(fill.image.mime)) ctx.report.add('unsupported_image')
}

function parseShape(node: XNode, ctx: TreeContext): ShapeElement {
  const prefix = node.n.slice(0, node.n.indexOf(':') + 1)
  const connector = node.n === 'p:cxnSp'
  const info = nonVisual(kid(node, connector ? 'p:nvCxnSpPr' : `${prefix}nvSpPr`), ctx)
  const spPr = kid(node, `${prefix}spPr`)
  const xfrm = parseXfrm(kid(spPr, 'a:xfrm'))
  const shape: ShapeElement = { ...base(info, xfrm), type: 'shape' }
  const geometry = parseGeometry(spPr, xfrm, ctx)
  if (geometry) shape.geometry = geometry
  const fill = parseFill(spPr, ctx)
  if (fill) {
    shape.fill = fill
    if (fill.kind === 'image') noteImage(fill, ctx)
  }
  const line = parseLine(kid(spPr, 'a:ln'), ctx)
  if (line) shape.line = line
  const effects = parseEffects(spPr, ctx)
  if (effects) shape.effects = effects
  const style = parseStyleRefs(kid(node, `${prefix}style`))
  if (style) shape.style = style
  const text = parseTextBody(kid(node, `${prefix}txBody`), ctx)
  if (text) shape.text = text
  if (connector) {
    const ends: NonNullable<ShapeElement['connector']> = {}
    for (const [tag, key] of [['a:stCxn', 'start'], ['a:endCxn', 'end']] as const) {
      const end = kid(info.cNv, tag)
      if (end?.a.id !== undefined) ends[key] = { id: end.a.id, idx: int(end.a.idx) ?? 0 }
    }
    shape.connector = ends
    keepCNv(info, ctx, new Set(['a:stCxn', 'a:endCxn']))
  } else {
    if (bool(info.cNv?.a.txBox)) shape.textBox = true
    keepCNv(info, ctx)
  }
  // SmartArt drawing shapes keep their text frame apart from the shape.
  const textXfrm = parseXfrm(kid(node, 'dsp:txXfrm'))
  if (textXfrm) shape.textXfrm = textXfrm
  keepSpPr(spPr, info, ctx)
  keepElementChildren(shape, node, new Set([`${prefix}nvSpPr`, 'p:nvCxnSpPr', `${prefix}spPr`, `${prefix}style`, `${prefix}txBody`, 'dsp:txXfrm']), info, ctx)
  return shape
}

function parsePicture(node: XNode, ctx: TreeContext): PictureElement {
  const prefix = node.n.slice(0, node.n.indexOf(':') + 1)
  const info = nonVisual(kid(node, `${prefix}nvPicPr`), ctx)
  const spPr = kid(node, `${prefix}spPr`)
  const xfrm = parseXfrm(kid(spPr, 'a:xfrm'))
  const blipFill = kid(node, `${prefix}blipFill`)
  const fill = blipFill ? parseBlipFill(blipFill, ctx) : { kind: 'image' as const, image: null }
  noteImage(fill, ctx)
  const picture: PictureElement = { ...base(info, xfrm), type: 'picture', fill }
  const geometry = parseGeometry(spPr, xfrm, ctx)
  if (geometry) picture.geometry = geometry
  const line = parseLine(kid(spPr, 'a:ln'), ctx)
  if (line) picture.line = line
  const effects = parseEffects(spPr, ctx)
  if (effects) picture.effects = effects
  const style = parseStyleRefs(kid(node, `${prefix}style`))
  if (style) picture.style = style
  const media = mediaOf(info, ctx)
  if (media) picture.media = media
  ctx.report.stats.pictures += 1
  keepCNv(info, ctx)
  keepSpPr(spPr, info, ctx)
  keepElementChildren(picture, node, new Set([`${prefix}nvPicPr`, `${prefix}blipFill`, `${prefix}spPr`, `${prefix}style`]), info, ctx)
  return picture
}

function parseGroup(node: XNode, ctx: TreeContext, depth: number): GroupElement {
  const prefix = node.n.slice(0, node.n.indexOf(':') + 1)
  const info = nonVisual(kid(node, `${prefix}nvGrpSpPr`), ctx)
  const grpSpPr = kid(node, `${prefix}grpSpPr`)
  const xfrmNode = kid(grpSpPr, 'a:xfrm')
  const xfrm = parseXfrm(xfrmNode)
  const chOff = kid(xfrmNode, 'a:chOff')
  const chExt = kid(xfrmNode, 'a:chExt')
  const group: GroupElement = {
    ...base(info, xfrm),
    type: 'group',
    child: { x: num(chOff?.a.x) ?? xfrm?.x ?? 0, y: num(chOff?.a.y) ?? xfrm?.y ?? 0, w: num(chExt?.a.cx) ?? xfrm?.w ?? 0, h: num(chExt?.a.cy) ?? xfrm?.h ?? 0 },
    children: parseTree(node.c.filter((child) => child.n !== `${prefix}nvGrpSpPr` && child.n !== `${prefix}grpSpPr` && child.n !== `${prefix}extLst`), ctx, depth + 1),
  }
  const fill = parseFill(grpSpPr, ctx)
  if (fill) group.fill = fill
  const effects = parseEffects(grpSpPr, ctx)
  if (effects) group.effects = effects
  ctx.report.stats.groups += 1
  keepCNv(info, ctx)
  keepSpPr(grpSpPr, info, ctx)
  const extLst = kid(node, `${prefix}extLst`)
  if (extLst) {
    referencedRels([extLst], ctx, info.extraRels)
    info.extra.element = rawXml(extLst, ctx.ns)
  }
  finishExtras(group, info)
  return group
}

function raw(node: XNode, ctx: PartContext): RawXml {
  const rels = referencedRels([node], ctx)
  return Object.keys(rels).length ? { xml: rawXml(node, ctx.ns), rels } : { xml: rawXml(node, ctx.ns) }
}

function parseTable(tbl: XNode, info: NonVisual, xfrm: Xfrm | undefined, ctx: TreeContext): TableElement {
  const tblPr = kid(tbl, 'a:tblPr')
  const flags: TableFlags = {}
  for (const key of ['firstRow', 'firstCol', 'lastRow', 'lastCol', 'bandRow', 'bandCol', 'rtl'] as const) if (bool(tblPr?.a[key])) flags[key] = true
  const extId = (node: XNode, tag: string) => findDeep(kid(node, 'a:extLst'), tag)?.a.val
  const usedColumns = new Set<string>()
  const rawColumns = kids(kid(tbl, 'a:tblGrid'), 'a:gridCol')
  const colLimit = Math.max(0, ctx.limits.maxTableCols)
  if (rawColumns.length > colLimit) ctx.report.add('truncated', 1, 'table columns')
  const columns: TableColumn[] = rawColumns.slice(0, colLimit).map((column, index) => {
    let id = extId(column, 'a16:colId') ?? `c${index}`
    if (usedColumns.has(id)) id = `c${index}-${usedColumns.size}`
    usedColumns.add(id)
    return { id, w: Math.max(0, num(column.a.w) ?? 0) }
  })
  const usedRows = new Set<string>()
  const rawRows = kids(tbl, 'a:tr')
  const rowLimit = Math.max(0, ctx.limits.maxTableRows)
  const cellLimit = Math.max(0, ctx.limits.maxTableCells)
  if (rawRows.length > rowLimit) ctx.report.add('truncated', 1, 'table rows')
  const rows: TableRow[] = []
  let totalCells = 0
  for (let rowIndex = 0; rowIndex < Math.min(rawRows.length, rowLimit); rowIndex += 1) {
    if (columns.length > 0 && totalCells + columns.length > cellLimit) {
      ctx.report.add('truncated', 1, 'table cells')
      break
    }
    const tr = rawRows[rowIndex]!
    let id = extId(tr, 'a16:rowId') ?? `r${rowIndex}`
    if (usedRows.has(id)) id = `r${rowIndex}-${usedRows.size}`
    usedRows.add(id)
    const cells = kids(tr, 'a:tc').slice(0, columns.length).map((tc) => parseCell(tc, ctx))
    while (cells.length < columns.length) cells.push({ text: { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [] }] } })
    totalCells += cells.length
    rows.push({ id, h: Math.max(0, num(tr.a.h) ?? 0), cells })
  }
  const table: TableElement = { ...base(info, xfrm), type: 'table', columns, rows, flags }
  const styleId = kid(tblPr, 'a:tableStyleId')?.t.trim()
  if (styleId) table.styleId = styleId
  const fill = parseFill(tblPr, ctx)
  if (fill) table.fill = fill
  const kept = keepChildren(tblPr, new Set(['a:tableStyleId', 'a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill']), ctx, info.extraRels)
  if (kept) table.tableExtra = kept
  ctx.report.stats.tables += 1
  return table
}

const TCPR_MODELLED = new Set(['a:lnL', 'a:lnR', 'a:lnT', 'a:lnB', 'a:lnTlToBr', 'a:lnBlToTr', 'a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill'])

function parseCell(tc: XNode, ctx: TreeContext): TableCell {
  const tcPr = kid(tc, 'a:tcPr')
  const text = parseTextBody(kid(tc, 'a:txBody'), ctx) ?? { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [] }] }
  const cell: TableCell = { text }
  const gridSpan = int(tc.a.gridSpan)
  if (gridSpan && gridSpan > 1) cell.gridSpan = gridSpan
  const rowSpan = int(tc.a.rowSpan)
  if (rowSpan && rowSpan > 1) cell.rowSpan = rowSpan
  if (bool(tc.a.hMerge)) cell.hMerge = true
  if (bool(tc.a.vMerge)) cell.vMerge = true
  if (tcPr) {
    const fill = parseFill(tcPr, ctx)
    if (fill) cell.fill = fill
    const borders: NonNullable<TableCell['borders']> = {}
    for (const [tag, key] of [['a:lnL', 'l'], ['a:lnR', 'r'], ['a:lnT', 't'], ['a:lnB', 'b'], ['a:lnTlToBr', 'tl2br'], ['a:lnBlToTr', 'tr2bl']] as const) {
      const line = parseLine(kid(tcPr, tag), ctx)
      if (line) borders[key] = line
    }
    if (Object.keys(borders).length) cell.borders = borders
    const margins: NonNullable<TableCell['margins']> = {}
    for (const [attr, key] of [['marL', 'l'], ['marR', 'r'], ['marT', 't'], ['marB', 'b']] as const) {
      const value = num(tcPr.a[attr])
      if (value !== undefined) margins[key] = value
    }
    if (Object.keys(margins).length) cell.margins = margins
    if (tcPr.a.anchor === 't' || tcPr.a.anchor === 'ctr' || tcPr.a.anchor === 'b') cell.anchor = tcPr.a.anchor
    if (tcPr.a.vert) cell.vert = tcPr.a.vert
    const kept = keepChildren(tcPr, TCPR_MODELLED, ctx)
    if (kept) cell.extra = kept
  }
  return cell
}

/** Finds the SmartArt drawing part (Office's cached layout) for a diagram frame. */
function diagramDrawingPart(frame: XNode, ctx: TreeContext): string | undefined {
  const relIds = findDeep(frame, 'dgm:relIds')
  const dataRel = relIds?.a['r:dm'] ? ctx.rels.get(relIds.a['r:dm']) : undefined
  if (dataRel && !dataRel.external) {
    // The data part names the drawing through `dsp:dataModelExt relId`, in this part's relationships.
    const data = ctx.pkg.xml(dataRel.target)
    const ext = findDeep(data ?? undefined, 'dsp:dataModelExt')
    const drawingRel = ext?.a.relId ? ctx.rels.get(ext.a.relId) : undefined
    if (drawingRel && !drawingRel.external && ctx.pkg.has(drawingRel.target)) return drawingRel.target
    const number = /(\d+)\.xml$/.exec(dataRel.target)?.[1]
    for (const rel of ctx.rels.values()) if (rel.kind === 'diagramDrawing' && !rel.external && rel.target.endsWith(`drawing${number}.xml`)) return rel.target
  }
  return undefined
}

function fallbackPicture(node: XNode | undefined, ctx: TreeContext): ImageFill | undefined {
  const pic = findDeep(node, 'p:pic')
  const blip = pic ? kid(pic, 'p:blipFill') : findDeep(node, 'a:blipFill')
  return blip ? parseBlipFill(blip, ctx) : undefined
}

function parseGraphicFrame(node: XNode, ctx: TreeContext, depth: number): SlideElement {
  const info = nonVisual(kid(node, 'p:nvGraphicFramePr'), ctx)
  const xfrm = parseXfrm(kid(node, 'p:xfrm'))
  const data = at(node, 'a:graphic/a:graphicData')
  const uri = data?.a.uri ?? ''
  if (uri.endsWith('/table')) {
    const tbl = kid(data, 'a:tbl')
    if (tbl) {
      const table = parseTable(tbl, info, xfrm, ctx)
      keepCNv(info, ctx)
      keepElementChildren(table, node, new Set(['p:nvGraphicFramePr', 'p:xfrm', 'a:graphic']), info, ctx)
      return table
    }
  }
  if (uri.endsWith('/chart')) {
    const rel = findDeep(data, 'c:chart')?.a['r:id']
    const target = rel ? ctx.rels.get(rel) : undefined
    if (target && !target.external && ctx.pkg.has(target.target)) {
      ctx.report.stats.charts += 1
      const chart: ChartElement = {
        ...base(info, xfrm),
        type: 'chart',
        chart: parseChartPart(ctx.pkg.xml(target.target), ctx, {
          maxChartSeries: ctx.limits.maxChartSeries,
          maxChartPointsPerChart: ctx.limits.maxChartPointsPerChart,
        }),
        part: target.target,
        raw: raw(node, ctx),
      }
      return chart
    }
  }
  const graphic: GraphicElement = { ...base(info, xfrm), type: 'graphic', kind: 'other', raw: raw(node, ctx) }
  if (uri.endsWith('/diagram')) {
    graphic.kind = 'smartart'
    ctx.report.add('smartart')
    const drawing = diagramDrawingPart(node, ctx)
    if (drawing) {
      const drawingKey = drawing.toLowerCase()
      if (depth >= ctx.limits.groupDepth || ctx.visitedParts.has(drawingKey)) {
        ctx.report.add('truncated', 1, 'diagram recursion')
      } else {
        const tree = at(ctx.pkg.xml(drawing) ?? undefined, 'dsp:spTree')
        if (tree) {
          const visitedParts = new Set(ctx.visitedParts)
          visitedParts.add(drawingKey)
          const sub: TreeContext = {
            ...ctx,
            ...partContext(ctx.pkg, drawing, ctx.slideIdByPath, ctx.report),
            ids: new Set(),
            idMap: new Map(),
            visitedParts,
          }
          graphic.children = parseTree(tree.c.filter((child) => !child.n.endsWith('nvGrpSpPr') && !child.n.endsWith('grpSpPr')), sub, depth + 1)
          ctx.elements = sub.elements
        }
      }
    }
  } else if (uri.endsWith('/ole')) {
    graphic.kind = 'ole'
    ctx.report.add('ole')
  } else if (/math/i.test(uri)) {
    graphic.kind = 'math'
    ctx.report.add('math')
  }
  const fallback = fallbackPicture(data, ctx)
  if (fallback) {
    graphic.fallback = fallback
    noteImage(fallback, ctx)
  }
  return graphic
}

/** Namespaces whose `mc:Choice` content we read as is. */
const UNDERSTOOD = new Set(['', 'p14', 'p15', 'p159', 'p16', 'a14', 'a16', 'v', 'wps'])
const PLAIN_ELEMENTS = new Set(['p:sp', 'p:pic', 'p:grpSp', 'p:graphicFrame', 'p:cxnSp'])

function parseAlternateContent(node: XNode, ctx: TreeContext, depth: number): SlideElement[] {
  const choice = kid(node, 'mc:Choice')
  const fallback = kid(node, 'mc:Fallback')
  const requires = (choice?.a.Requires ?? '').split(/\s+/).filter(Boolean)
  const plainChoice = choice && requires.every((ns) => UNDERSTOOD.has(ns)) && choice.c.length > 0 && choice.c.every((child) => PLAIN_ELEMENTS.has(child.n))
  const hasMath = choice && findDeep(choice, 'a14:m')
  if (plainChoice && !hasMath) return parseTree(choice.c, ctx, depth)
  // Content we cannot model (ink, equations, newer objects): draw the fallback, keep the whole thing.
  const fallbackElements = fallback ? parseTree(fallback.c, ctx, depth) : []
  const first = fallbackElements[0]
  const content = choice?.c[0]
  const kind: GraphicElement['kind'] = hasMath ? 'math' : content && localName(content.n) === 'contentPart' ? 'ink' : content && findDeep(content, 'p:oleObj') ? 'ole' : 'other'
  ctx.report.add(kind === 'other' ? 'ole' : kind)
  const graphic: GraphicElement = {
    id: first?.id ?? uniqueId(ctx, undefined),
    name: first?.name ?? localName(content?.n ?? 'graphic'),
    z: '',
    type: 'graphic',
    kind,
    raw: raw(node, ctx),
  }
  const xfrm = first?.xfrm ?? parseXfrm(findDeep(choice, 'a:xfrm') ?? findDeep(choice, 'p:xfrm'))
  if (xfrm) graphic.xfrm = xfrm
  if (first?.type === 'picture') graphic.fallback = first.fill
  else if (first?.type === 'shape' && first.fill?.kind === 'image') graphic.fallback = first.fill
  else if (first?.type === 'graphic' && first.fallback) graphic.fallback = first.fallback
  if (first && first.type !== 'picture' && !graphic.fallback) graphic.children = fallbackElements
  return [graphic]
}

function parseElement(node: XNode, ctx: TreeContext, depth: number): SlideElement[] {
  switch (node.n) {
    case 'p:sp':
    case 'dsp:sp':
    case 'p:cxnSp':
      return [parseShape(node, ctx)]
    case 'p:pic':
    case 'dsp:pic':
      return [parsePicture(node, ctx)]
    case 'p:grpSp':
    case 'dsp:grpSp':
      if (depth >= ctx.limits.groupDepth) {
        ctx.report.add('truncated', 1, 'group depth')
        return []
      }
      return [parseGroup(node, ctx, depth)]
    case 'p:graphicFrame':
      return [parseGraphicFrame(node, ctx, depth)]
    case 'mc:AlternateContent':
      if (depth >= ctx.limits.groupDepth) return []
      return parseAlternateContent(node, ctx, depth + 1)
    case 'p:contentPart': {
      ctx.report.add('ink')
      const graphic: GraphicElement = { id: uniqueId(ctx, undefined), name: 'Ink', z: '', type: 'graphic', kind: 'ink', raw: raw(node, ctx) }
      const xfrm = parseXfrm(findDeep(node, 'p:xfrm'))
      if (xfrm) graphic.xfrm = xfrm
      return [graphic]
    }
  }
  return []
}

/** Elements of a shape tree (children after the group's own properties), with z-order keys. */
function parseTree(nodes: readonly XNode[], ctx: TreeContext, depth: number): SlideElement[] {
  const out: SlideElement[] = []
  for (const node of nodes) {
    if (ctx.elements >= ctx.limits.elementsPerPart || ctx.deckElements.count >= ctx.limits.maxTotalElements) {
      ctx.report.add('truncated', 1, `elements in ${ctx.part}`)
      break
    }
    if (ctx.report.geometryCommands > ctx.limits.geometryCommands) {
      ctx.report.add('truncated', 1, 'geometry')
      break
    }
    for (const element of parseElement(node, ctx, depth)) {
      ctx.elements += 1
      ctx.deckElements.count += 1
      out.push(element)
    }
  }
  out.forEach((element, index) => {
    element.z = orderKeyAt(index)
  })
  ctx.report.stats.elements += out.length
  return out
}

/** Points connector ends at the ids elements were given (only differs for duplicate ids in the file). */
function remapConnections(elements: readonly SlideElement[], idMap: ReadonlyMap<string, string>): void {
  for (const element of elements) {
    if (element.type === 'shape' && element.connector) {
      for (const end of [element.connector.start, element.connector.end]) if (end) end.id = idMap.get(end.id) ?? end.id
    }
    if (element.type === 'group') remapConnections(element.children, idMap)
  }
}

function parseSpTree(spTree: XNode | undefined, ctx: PartContext, limits: PptxLimits, deckElements: { count: number }): SlideElement[] {
  if (!spTree) return []
  const tree: TreeContext = { ...ctx, ids: new Set(), idMap: new Map(), elements: 0, deckElements, visitedParts: new Set([ctx.part.toLowerCase()]), limits }
  const elements = parseTree(spTree.c.filter((child) => child.n !== 'p:nvGrpSpPr' && child.n !== 'p:grpSpPr' && child.n !== 'p:extLst'), tree, 0)
  remapConnections(elements, tree.idMap)
  return elements
}

/* ------------------------------------------------------------------ parts */

function parseBackground(cSld: XNode | undefined, ctx: PartContext): Background | undefined {
  const bg = kid(cSld, 'p:bg')
  if (!bg) return undefined
  const background: Background = {}
  if (bg.a.bwMode) background.bwMode = bg.a.bwMode
  const pr = kid(bg, 'p:bgPr')
  if (pr) {
    const fill = parseFill(pr, ctx)
    if (fill) background.fill = fill
    if (bool(pr.a.shadeToTitle)) background.shadeToTitle = true
  }
  const ref = kid(bg, 'p:bgRef')
  if (ref) {
    const color = parseColor(ref)
    background.ref = { idx: int(ref.a.idx) ?? 0, ...(color ? { color } : {}) }
  }
  return background.fill || background.ref ? background : undefined
}

function parseHeaderFooter(node: XNode | undefined): HeaderFooter | undefined {
  if (!node) return undefined
  const hf: HeaderFooter = {}
  for (const key of ['sldNum', 'hdr', 'ftr', 'dt'] as const) {
    const value = bool(node.a[key])
    if (value !== undefined) hf[key] = value
  }
  return hf
}

function parseTransition(root: XNode, ctx: PartContext): Transition | undefined {
  let node = kid(root, 'p:transition')
  const alternate = root.c.find((child) => child.n === 'mc:AlternateContent' && findDeep(child, 'p:transition'))
  if (!node && alternate) node = findDeep(kid(alternate, 'mc:Choice'), 'p:transition') ?? findDeep(alternate, 'p:transition')
  if (!node) return undefined
  const effect = node.c.find((child) => !['p:sndAc', 'p:extLst', 'p14:sndAc'].includes(child.n))
  const transition: Transition = { type: effect ? localName(effect.n) : 'none', raw: raw(alternate ?? node, ctx) }
  const options = effect ? Object.fromEntries(Object.entries(effect.a).filter(([key]) => !key.startsWith('xmlns'))) : {}
  if (Object.keys(options).length) transition.options = options
  if (node.a.spd === 'slow' || node.a.spd === 'med' || node.a.spd === 'fast') transition.speed = node.a.spd
  const duration = num(node.a['p14:dur'])
  if (duration !== undefined) transition.durationMs = duration
  const click = bool(node.a.advClick)
  if (click !== undefined) transition.advanceOnClick = click
  const after = num(node.a.advTm)
  if (after !== undefined) transition.advanceAfterMs = after
  ctx.report.stats.transitions += 1
  return transition
}

/** Children of a part's root we keep as XML (timing, extLst, …), with their relationships. */
function keepRootChildren(root: XNode, modelled: ReadonlySet<string>, ctx: PartContext): { extra?: string; extraRels?: Record<string, RelTarget> } {
  const rels: Record<string, RelTarget> = {}
  // Transitions are modelled with their own raw XML.
  const kept = root.c.filter((child) => !modelled.has(child.n) && !(child.n === 'mc:AlternateContent' && findDeep(child, 'p:transition')))
  if (!kept.length) return {}
  referencedRels(kept, ctx, rels)
  return { extra: kept.map((child) => rawXml(child, ctx.ns)).join(''), ...(Object.keys(rels).length ? { extraRels: rels } : {}) }
}

function themeFonts(node: XNode | undefined): ThemeFonts {
  const fonts: ThemeFonts = { latin: kid(node, 'a:latin')?.a.typeface || 'Calibri' }
  const ea = kid(node, 'a:ea')?.a.typeface
  if (ea) fonts.ea = ea
  const cs = kid(node, 'a:cs')?.a.typeface
  if (cs) fonts.cs = cs
  const scripts: Record<string, string> = {}
  for (const font of kids(node, 'a:font')) if (font.a.script && font.a.typeface) scripts[font.a.script] = font.a.typeface
  if (Object.keys(scripts).length) fonts.scripts = scripts
  return fonts
}

function parseTheme(id: string, path: string, root: XNode, ctx: PartContext): Theme {
  const elements = kid(root, 'a:themeElements')
  const scheme = kid(elements, 'a:clrScheme')
  const colors: Record<string, string> = {}
  const systemColors: Record<string, string> = {}
  for (const entry of scheme?.c ?? []) {
    const color = parseColor(entry)
    const name = localName(entry.n)
    if (color?.kind === 'srgb') colors[name] = color.hex
    else if (color?.kind === 'system') {
      colors[name] = color.lastColor ?? (color.name === 'window' ? 'FFFFFF' : '000000')
      systemColors[name] = color.name
    }
  }
  const fontScheme = kid(elements, 'a:fontScheme')
  const format = kid(elements, 'a:fmtScheme')
  const fills = (tag: string) => (kid(format, tag)?.c ?? []).map((node) => parseFillElement(node, ctx) ?? { kind: 'none' as const })
  const theme: Theme = {
    id,
    name: root.a.name ?? '',
    colors,
    fonts: { major: themeFonts(kid(fontScheme, 'a:majorFont')), minor: themeFonts(kid(fontScheme, 'a:minorFont')) },
    fillStyles: fills('a:fillStyleLst'),
    lineStyles: kids(kid(format, 'a:lnStyleLst'), 'a:ln').map((line) => parseLine(line, ctx) ?? {}),
    effectStyles: kids(kid(format, 'a:effectStyleLst'), 'a:effectStyle').map((node) => rawXml(node, ctx.ns)),
    bgFillStyles: fills('a:bgFillStyleLst'),
  }
  if (Object.keys(systemColors).length) theme.systemColors = systemColors
  if (scheme?.a.name) theme.colorSchemeName = scheme.a.name
  if (fontScheme?.a.name) theme.fontSchemeName = fontScheme.a.name
  if (format?.a.name) theme.formatSchemeName = format.a.name
  const kept = root.c.filter((child) => child.n !== 'a:themeElements')
  if (kept.length) theme.extra = kept.map((child) => rawXml(child, ctx.ns)).join('')
  for (const fonts of [theme.fonts.major, theme.fonts.minor]) for (const face of [fonts.latin, fonts.ea, fonts.cs]) if (face) ctx.report.fonts.add(face)
  theme.source = { path, hash: partHash(theme) }
  return theme
}

function parseTableStyles(root: XNode | null, ctx: PartContext): { styles: Record<string, TableStyle>; defaultId?: string } {
  const styles: Record<string, TableStyle> = {}
  if (!root) return { styles }
  for (const node of kids(root, 'a:tblStyle')) {
    const id = node.a.styleId
    if (!id) continue
    const style: TableStyle = { id, name: node.a.styleName ?? '', parts: {} }
    const background = kid(node, 'a:tblBg')
    const backgroundFill = background ? parseFill(background, ctx) : undefined
    if (backgroundFill) style.background = backgroundFill
    for (const partNode of node.c) {
      if (partNode.n === 'a:tblBg' || partNode.n === 'a:extLst') continue
      const part: TableStylePart = {}
      const tcStyle = kid(partNode, 'a:tcStyle')
      const fillNode = kid(tcStyle, 'a:fill')
      const fill = fillNode ? parseFill(fillNode, ctx) : undefined
      if (fill) part.fill = fill
      const fillRef = kid(tcStyle, 'a:fillRef')
      if (fillRef) {
        const color = parseColor(fillRef)
        part.fillRef = { idx: int(fillRef.a.idx) ?? 0, ...(color ? { color } : {}) }
      }
      const borders: Record<string, NonNullable<TableStylePart['borders']>[string]> = {}
      for (const border of kid(tcStyle, 'a:tcBdr')?.c ?? []) {
        const line = parseLine(kid(border, 'a:ln'), ctx)
        if (line) borders[localName(border.n)] = line
      }
      if (Object.keys(borders).length) part.borders = borders
      const text = kid(partNode, 'a:tcTxStyle')
      if (text) {
        const color = parseColor(text)
        if (color) part.textColor = color
        if (text.a.b === 'on') part.bold = true
        if (text.a.i === 'on') part.italic = true
        const font = kid(kid(text, 'a:font'), 'a:latin')?.a.typeface
        if (font) part.font = font
        else if (kid(text, 'a:fontRef')) part.font = kid(text, 'a:fontRef')!.a.idx === 'major' ? '+mj-lt' : '+mn-lt'
      }
      style.parts[localName(partNode.n)] = part
    }
    styles[id] = style
  }
  const defaultId = root.a.def
  return defaultId ? { styles, defaultId } : { styles }
}

function uniquePartId(base: string, used: Set<string>): string {
  let id = base.replace(/[^A-Za-z0-9_-]/g, '-') || 'part'
  for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`
  used.add(id)
  return id
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.xml$/i, '')

const MASTER_MODELLED = new Set(['p:cSld', 'p:clrMap', 'p:sldLayoutIdLst', 'p:txStyles', 'p:hf', 'p:transition'])
const LAYOUT_MODELLED = new Set(['p:cSld', 'p:clrMapOvr', 'p:hf', 'p:transition'])
const SLIDE_MODELLED = new Set(['p:cSld', 'p:clrMapOvr', 'p:transition', 'p:timing'])
const PRESENTATION_MODELLED = new Set(['p:sldMasterIdLst', 'p:notesMasterIdLst', 'p:handoutMasterIdLst', 'p:sldIdLst', 'p:sldSz', 'p:notesSz', 'p:defaultTextStyle'])
const PRESENTATION_ATTRS_MODELLED = new Set(['firstSlideNum', 'rtl'])

function clrMapOverride(root: XNode): Record<string, string> | undefined {
  const mapping = at(root, 'p:clrMapOvr/a:overrideClrMapping')
  return mapping ? Object.fromEntries(Object.entries(mapping.a).filter(([key]) => !key.startsWith('xmlns'))) : undefined
}

/** Slide relationships nothing in the slide's XML names but that must survive an export. */
const SLIDE_KEPT_RELS: ReadonlySet<string> = new Set(['comments', 'tags', 'diagramDrawing'])

/** Presentation relationships the writer makes itself (slides, masters, themes) or drops (macros). */
const PRESENTATION_WRITTEN_RELS: ReadonlySet<string> = new Set(['slide', 'slideMaster', 'notesMaster', 'handoutMaster', 'theme', 'vbaProject'])

/** The presentation's other relationships, not yet in `known`. */
function otherPresentationRels(known: Readonly<Record<string, RelTarget>>, rels: ReadonlyMap<string, ResolvedRel>): ResolvedRel[] {
  return [...rels.values()].filter((rel) => !(rel.id in known) && !PRESENTATION_WRITTEN_RELS.has(rel.kind))
}

const TOO_LARGE: ReadonlySet<string> = new Set(['zip_too_large', 'zip_too_many_entries', 'zip_ratio'])

/** Parts we write ourselves (from the model) and so do not keep. */
function isRegenerated(path: string, regenerated: ReadonlySet<string>): boolean {
  return regenerated.has(path.toLowerCase())
}

/**
 * Parses a `.pptx`/`.pptm`/`.potx`/`.ppsx` package. Throws `PptxError` when the bytes are not a
 * readable presentation (encrypted, not a zip, not PresentationML, no slides part).
 */
export function parsePptx(bytes: Uint8Array, options: { limits?: Partial<PptxLimits> } = {}): ParsedPresentation {
  const limits: PptxLimits = { ...DEFAULT_PPTX_LIMITS, ...options.limits }
  const container = sniffContainer(bytes)
  if (container === 'cfb') throw new PptxError('office_file_encrypted', 'The presentation is encrypted or in the old binary format')
  if (container !== 'zip') throw new PptxError('office_file_unreadable', 'Not a PowerPoint presentation')
  let zip
  try {
    zip = readZip(bytes, limits.zip)
  } catch (error) {
    if (error instanceof ZipError && error.code === 'zip_encrypted') throw new PptxError('office_file_encrypted', 'The presentation is encrypted', { cause: error })
    if (error instanceof ZipError && TOO_LARGE.has(error.code)) throw new PptxError('office_file_too_large', 'The presentation is too large to open', { cause: error })
    throw new PptxError('office_file_unreadable', 'The presentation is damaged', { cause: error })
  }
  const identity = identifyOfficePackage(zip)
  const report = new ParseReport()
  const pkg = new PackageReader(zip, (path, error) => report.add('unreadable_part', 1, `${path}: ${error instanceof Error ? error.message : String(error)}`))
  let mainPart = identity?.mainPart
  if (!identity) {
    // Some writers omit or misstate content types; accept a package with the standard main part.
    if (pkg.has('ppt/presentation.xml')) mainPart = 'ppt/presentation.xml'
  } else if (identity.kind !== 'presentation') {
    throw new PptxError('office_file_unreadable', `This file is a ${identity.kind}, not a presentation`)
  }
  const presentation = mainPart ? pkg.xml(mainPart) : null
  if (!mainPart || !presentation || localName(presentation.n) !== 'presentation') throw new PptxError('office_file_unreadable', 'The presentation part is missing or damaged')

  const presentationRels = pkg.rels(mainPart)
  const presentationCtx = partContext(pkg, mainPart, new Map(), report)
  const regenerated = new Set<string>([mainPart.toLowerCase(), `${mainPart.slice(0, mainPart.lastIndexOf('/') + 1)}_rels/${baseName(mainPart)}.xml.rels`.toLowerCase(), '[content_types].xml'])
  const relsPartOf = (path: string) => `${path.slice(0, path.lastIndexOf('/') + 1)}_rels/${path.slice(path.lastIndexOf('/') + 1)}.rels`.toLowerCase()

  // Slide parts first, so links between slides resolve while parsing.
  const slideEntries: { part: string; sldId?: number; id: string }[] = []
  const usedSlideIds = new Set<string>()
  const seenSlideParts = new Set<string>()
  for (const entry of kids(kid(presentation, 'p:sldIdLst'), 'p:sldId')) {
    const rel = entry.a['r:id'] ? presentationRels.get(entry.a['r:id']) : undefined
    if (!rel || rel.external || !pkg.has(rel.target)) continue
    const targetLower = rel.target.toLowerCase()
    if (seenSlideParts.has(targetLower)) continue
    seenSlideParts.add(targetLower)
    if (slideEntries.length >= limits.slides) {
      report.add('truncated', 1, 'slides')
      break
    }
    const sldId = int(entry.a.id)
    slideEntries.push({ part: rel.target, ...(sldId !== undefined ? { sldId } : {}), id: uniquePartId(sldId !== undefined ? `s${sldId}` : baseName(rel.target), usedSlideIds) })
  }
  const slideIdByPath = new Map(slideEntries.map((entry) => [entry.part, entry.id]))
  const deckElements = { count: 0 }

  const size = kid(presentation, 'p:sldSz')
  const notesSize = kid(presentation, 'p:notesSz')
  const tableStylesRel = [...presentationRels.values()].find((rel) => rel.kind === 'tableStyles' && !rel.external)
  const tableStyles = parseTableStyles(tableStylesRel ? pkg.xml(tableStylesRel.target) : null, partContext(pkg, tableStylesRel?.target ?? mainPart, slideIdByPath, report))
  const deck: Deck = {
    size: { cx: clampSlideDimension(num(size?.a.cx), 9_144_000), cy: clampSlideDimension(num(size?.a.cy), 6_858_000) },
    tableStyles: tableStyles.styles,
    themes: {},
    masters: {},
    layouts: {},
    slides: [],
  }
  if (size?.a.type) deck.size.type = size.a.type
  if (notesSize) deck.notesSize = { cx: num(notesSize.a.cx) ?? 6_858_000, cy: num(notesSize.a.cy) ?? 9_144_000 }
  if (tableStyles.defaultId) deck.defaultTableStyleId = tableStyles.defaultId
  const firstSlide = int(presentation.a.firstSlideNum)
  if (firstSlide !== undefined) deck.firstSlideNumber = firstSlide
  if (bool(presentation.a.rtl)) deck.rtl = true
  const defaultTextStyle = parseListStyle(kid(presentation, 'p:defaultTextStyle'), presentationCtx)
  if (defaultTextStyle.length) deck.defaultTextStyle = defaultTextStyle
  const presentationAttrs: Record<string, string> = {}
  for (const [key, value] of Object.entries(presentation.a)) if (!key.startsWith('xmlns') && !key.includes(':') && !PRESENTATION_ATTRS_MODELLED.has(key)) presentationAttrs[key] = value
  if (Object.keys(presentationAttrs).length) deck.presentationAttrs = presentationAttrs
  const keptPresentation = keepRootChildren(presentation, PRESENTATION_MODELLED, presentationCtx)
  if (keptPresentation.extra) deck.extra = keptPresentation.extra
  // Relationships the presentation part has besides its slides, masters, and themes (properties,
  // table styles, comment authors, custom XML, …) are recreated on export under the same ids.
  const deckRels: Record<string, RelTarget> = { ...keptPresentation.extraRels }
  for (const rel of otherPresentationRels(deckRels, presentationRels)) deckRels[rel.id] = toRelTarget(rel)
  if (Object.keys(deckRels).length) deck.extraRels = deckRels

  const usedPartIds = new Set<string>()
  const themeIdByPath = new Map<string, string>()
  const masterIdByPath = new Map<string, string>()
  const layoutIdByPath = new Map<string, string>()
  const layoutOrder = new Map<string, number>()

  const loadTheme = (path: string): string | undefined => {
    const known = themeIdByPath.get(path)
    if (known) return known
    const root = pkg.xml(path)
    if (!root) return undefined
    const id = uniquePartId(baseName(path), usedPartIds)
    themeIdByPath.set(path, id)
    deck.themes[id] = parseTheme(id, path, root, partContext(pkg, path, slideIdByPath, report))
    return id
  }

  const loadMaster = (path: string): string | undefined => {
    const known = masterIdByPath.get(path)
    if (known) return known
    const root = pkg.xml(path)
    if (!root) return undefined
    const ctx = partContext(pkg, path, slideIdByPath, report)
    const themeRel = pkg.relOfKind(path, 'theme')
    const themeId = themeRel ? loadTheme(themeRel.target) : undefined
    if (!themeId) {
      report.add('unreadable_part', 1, `${path}: no theme`)
      return undefined
    }
    const id = uniquePartId(baseName(path), usedPartIds)
    masterIdByPath.set(path, id)
    const cSld = kid(root, 'p:cSld')
    const styles = kid(root, 'p:txStyles')
    const master: Master = {
      id,
      order: orderKeyAt(masterIdByPath.size - 1),
      themeId,
      clrMap: Object.fromEntries(Object.entries(kid(root, 'p:clrMap')?.a ?? {}).filter(([key]) => !key.startsWith('xmlns'))),
      textStyles: {
        title: parseListStyle(kid(styles, 'p:titleStyle'), ctx),
        body: parseListStyle(kid(styles, 'p:bodyStyle'), ctx),
        other: parseListStyle(kid(styles, 'p:otherStyle'), ctx),
      },
      elements: parseSpTree(kid(cSld, 'p:spTree'), ctx, limits, deckElements),
    }
    if (cSld?.a.name) master.name = cSld.a.name
    const background = parseBackground(cSld, ctx)
    if (background) master.background = background
    const hf = parseHeaderFooter(kid(root, 'p:hf'))
    if (hf) master.headerFooter = hf
    const preserve = bool(root.a.preserve)
    if (preserve !== undefined) master.preserve = preserve
    const transition = parseTransition(root, ctx)
    if (transition) master.transition = transition
    Object.assign(master, keepRootChildren(root, MASTER_MODELLED, ctx))
    // Layout order within the master comes from its layout list.
    kids(kid(root, 'p:sldLayoutIdLst'), 'p:sldLayoutId').forEach((entry, index) => {
      const rel = entry.a['r:id'] ? ctx.rels.get(entry.a['r:id']) : undefined
      if (rel && !rel.external && !layoutOrder.has(rel.target)) layoutOrder.set(rel.target, index)
    })
    master.source = { path, hash: partHash(master) }
    deck.masters[id] = master
    report.stats.masters += 1
    return id
  }

  const loadLayout = (path: string): string | undefined => {
    const known = layoutIdByPath.get(path)
    if (known) return known
    const root = pkg.xml(path)
    if (!root) return undefined
    const masterRel = pkg.relOfKind(path, 'slideMaster')
    const masterId = masterRel ? loadMaster(masterRel.target) : undefined
    if (!masterId) return undefined
    const ctx = partContext(pkg, path, slideIdByPath, report)
    const id = uniquePartId(baseName(path), usedPartIds)
    layoutIdByPath.set(path, id)
    const cSld = kid(root, 'p:cSld')
    const layout: Layout = {
      id,
      masterId,
      order: orderKeyAt(layoutOrder.get(path) ?? 1000 + layoutIdByPath.size),
      name: cSld?.a.name ?? '',
      showMasterShapes: root.a.showMasterSp !== '0' && root.a.showMasterSp !== 'false',
      elements: parseSpTree(kid(cSld, 'p:spTree'), ctx, limits, deckElements),
    }
    if (root.a.type) layout.type = root.a.type
    if (root.a.matchingName) layout.matchingName = root.a.matchingName
    const preserve = bool(root.a.preserve)
    if (preserve !== undefined) layout.preserve = preserve
    const userDrawn = bool(root.a.userDrawn)
    if (userDrawn !== undefined) layout.userDrawn = userDrawn
    const background = parseBackground(cSld, ctx)
    if (background) layout.background = background
    const override = clrMapOverride(root)
    if (override) layout.clrMapOverride = override
    const hf = parseHeaderFooter(kid(root, 'p:hf'))
    if (hf) layout.headerFooter = hf
    const transition = parseTransition(root, ctx)
    if (transition) layout.transition = transition
    Object.assign(layout, keepRootChildren(root, LAYOUT_MODELLED, ctx))
    layout.source = { path, hash: partHash(layout) }
    deck.layouts[id] = layout
    report.stats.layouts += 1
    return id
  }

  for (const entry of kids(kid(presentation, 'p:sldMasterIdLst'), 'p:sldMasterId')) {
    const rel = entry.a['r:id'] ? presentationRels.get(entry.a['r:id']) : undefined
    if (!rel || rel.external) continue
    loadMaster(rel.target)
    // Every layout of the master, used or not, so the layout picker shows them all.
    for (const layoutRel of pkg.rels(rel.target).values()) if (layoutRel.kind === 'slideLayout' && !layoutRel.external) loadLayout(layoutRel.target)
  }

  const fallbackLayout = () => Object.keys(deck.layouts)[0]
  slideEntries.forEach((entry, index) => {
    const root = pkg.xml(entry.part)
    if (!root) return
    const ctx = partContext(pkg, entry.part, slideIdByPath, report)
    regenerated.add(entry.part.toLowerCase())
    regenerated.add(relsPartOf(entry.part))
    const layoutRel = pkg.relOfKind(entry.part, 'slideLayout')
    const layoutId = (layoutRel ? loadLayout(layoutRel.target) : undefined) ?? fallbackLayout()
    if (!layoutId) {
      report.add('unreadable_part', 1, `${entry.part}: no layout`)
      return
    }
    const cSld = kid(root, 'p:cSld')
    const slide: Slide = { id: entry.id, order: orderKeyAt(index), layoutId, elements: parseSpTree(kid(cSld, 'p:spTree'), ctx, limits, deckElements) }
    if (entry.sldId !== undefined) slide.sldId = entry.sldId
    const background = parseBackground(cSld, ctx)
    if (background) slide.background = background
    if (root.a.showMasterSp === '0' || root.a.showMasterSp === 'false') slide.showMasterShapes = false
    if (root.a.show === '0' || root.a.show === 'false') {
      slide.hidden = true
      report.stats.hiddenSlides += 1
    }
    const override = clrMapOverride(root)
    if (override) slide.clrMapOverride = override
    const transition = parseTransition(root, ctx)
    if (transition) slide.transition = transition
    const timing = kid(root, 'p:timing')
    if (timing) {
      slide.timing = raw(timing, ctx)
      report.add('animations')
    }
    const kept = keepRootChildren(root, SLIDE_MODELLED, ctx)
    if (kept.extra) slide.extra = kept.extra
    // Relationships no XML of ours mentions (comments, tags) must survive too.
    const extraRels: Record<string, RelTarget> = { ...kept.extraRels }
    // SmartArt data parts name their cached drawing by the slide's relationship id, so it keeps its id too.
    for (const rel of ctx.rels.values()) if (SLIDE_KEPT_RELS.has(rel.kind) || /\/comments$/.test(rel.type)) extraRels[rel.id] = toRelTarget(rel)
    if (Object.keys(extraRels).length) slide.extraRels = extraRels
    const notesRel = pkg.relOfKind(entry.part, 'notesSlide')
    if (notesRel && pkg.has(notesRel.target)) {
      regenerated.add(notesRel.target.toLowerCase())
      regenerated.add(relsPartOf(notesRel.target))
      const notesRoot = pkg.xml(notesRel.target)
      const notesCtx = partContext(pkg, notesRel.target, slideIdByPath, report)
      for (const sp of kids(at(notesRoot ?? undefined, 'p:cSld/p:spTree'), 'p:sp')) {
        if (at(sp, 'p:nvSpPr/p:nvPr/p:ph')?.a.type !== 'body') continue
        const txBody = kid(sp, 'p:txBody')
        const body = parseTextBody(txBody, notesCtx)
        if (body && body.paragraphs.some((p) => p.runs.length)) {
          slide.notes = { body: {}, listStyle: body.listStyle, paragraphs: parseParagraphs(txBody, notesCtx) }
          report.stats.notes += 1
        }
        break
      }
    }
    deck.slides.push(slide)
    report.stats.slides += 1
  })

  // Parts we do not model are kept in one zip asset, written back on export.
  const macroEnabled = identity?.macroEnabled ?? false
  const kept: Record<string, string> = {}
  const keptEntries: { path: string; data: Uint8Array }[] = []
  for (const entry of zip.entries) {
    const path = entry.path
    const lower = path.toLowerCase()
    if (isRegenerated(path, regenerated) || pkg.mediaParts.has(path)) continue
    if (lower === 'docprops/thumbnail.jpeg' || lower === 'docprops/thumbnail.jpg' || lower === 'docprops/thumbnail.png') continue
    if (/vbaproject|vbadata|activex/i.test(lower)) {
      report.add('macros_removed')
      continue
    }
    const data = zip.read(path)
    if (!data) continue
    keptEntries.push({ path, data })
    kept[path] = pkg.contentType(path) ?? (lower.endsWith('.rels') ? 'application/vnd.openxmlformats-package.relationships+xml' : 'application/octet-stream')
  }
  if (keptEntries.length) {
    const asset: AssetRef = pkg.addAsset(writeZip(keptEntries), 'application/zip')
    const keptPackage: KeptPackage = {
      asset, parts: kept, media: Object.fromEntries(pkg.mediaParts),
      slides: Object.fromEntries(slideEntries.filter((entry) => deck.slides.some((slide) => slide.id === entry.id)).map((entry) => [entry.part, entry.id])),
    }
    if (!kid(presentation, 'p:notesMasterIdLst') && [...presentationRels.values()].some((rel) => rel.kind === 'notesMaster' && !rel.external)) {
      keptPackage.implicitNotesMaster = true
    }
    deck.kept = keptPackage
  }

  return {
    deck,
    assets: [...pkg.assets.values()],
    issues: report.list(),
    stats: report.stats,
    fonts: [...report.fonts].sort(),
    macroEnabled,
    template: identity?.template ?? false,
    slideshow: identity?.slideshow ?? false,
  }
}

