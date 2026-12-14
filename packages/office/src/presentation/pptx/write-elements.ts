/**
 * Shape trees: slide, layout, and master elements written as PresentationML (`p:sp`, `p:cxnSp`,
 * `p:pic`, `p:grpSp`, `p:graphicFrame`), the mirror of the element half of `./parse.ts`.
 *
 * Elements we draw but do not model (SmartArt, OLE objects, ink, equations) and imported charts
 * are written from the XML they were imported with, with their position, size, and name updated
 * from the model; everything else is written from the model, with its kept XML put back.
 */
import { XMLValidator } from 'fast-xml-parser'
import { escapeXmlAttribute, escapeXmlText } from '../../ooxml/xml.js'
import type {
  ChartElement, GraphicElement, GroupElement, PictureElement, PlaceholderRef, RelTarget, ShapeElement, SlideElement, TableCell, TableElement, Xfrm,
} from '../model.js'
import {
  blipFillXml, fillXml, geometryXml, hyperlinkXml, lineXml, styleRefsXml, textBodyXml, xfrmXml, type DrawingContext,
} from './write-drawingml.js'
import { localName, parseXmlTree, toXml, type XNode } from './xml.js'
import { el, int, ordered, rotation, sanitizeXmlFragment, XMLNS } from './xml-out.js'

/** What writing a shape tree needs from the part being written. */
export interface TreeContext extends DrawingContext {
  /** The `cNvPr id` an element is written with. */
  shapeId(elementId: string): number | undefined
  /** Re-creates the relationships kept XML refers to in this part; the XML comes back with ids renamed where they clashed. */
  keep(xml: string | undefined, rels: Readonly<Record<string, RelTarget>> | undefined): string
  /** Whether every relationship of kept XML can still be resolved (its parts were kept). */
  resolvable(rels: Readonly<Record<string, RelTarget>> | undefined): boolean
  /** The relationship id of an element's chart part (writing a new part when the chart changed), or undefined when it cannot be written. */
  chart(element: ChartElement): string | undefined
  /** Something the export had to leave out or simplify, by code. */
  warn(code: string): void
}

/* ------------------------------------------------------------------ shape ids */

const MAX_SHAPE_ID = 2_147_483_647

function walkElements(elements: readonly SlideElement[], visit: (element: SlideElement) => void): void {
  for (const element of elements) {
    visit(element)
    if (element.type === 'group') walkElements(element.children, visit)
  }
}

/** `cNvPr id`s in XML we write as kept (its own shapes keep theirs). */
function rawShapeIds(xml: string): number[] {
  return [...xml.matchAll(/<[\w.-]*:?cNvPr\b[^>]*?\sid="(\d+)"/g)].map((match) => Number(match[1]))
}

/**
 * Gives every element of a part (groups' children included) a unique `cNvPr id`: imported
 * elements keep theirs (animations and connectors refer to them), others get the next free one.
 * Id 1 is the shape tree's own group.
 */
export function assignShapeIds(elements: readonly SlideElement[]): Map<string, number> {
  const ids = new Map<string, number>()
  const used = new Set<number>([1])
  const pending: SlideElement[] = []
  walkElements(elements, (element) => {
    const raw = element.type === 'graphic' ? element.raw.xml : element.type === 'chart' ? element.raw?.xml ?? '' : ''
    const own = /^\d+$/.test(element.id) ? Number(element.id) : raw ? rawShapeIds(raw)[0] : undefined
    if (own !== undefined && own > 1 && own <= MAX_SHAPE_ID && !used.has(own) && !ids.has(element.id)) {
      ids.set(element.id, own)
      used.add(own)
    } else if (!ids.has(element.id)) {
      pending.push(element)
    }
  })
  let next = 2
  for (const element of pending) {
    if (ids.has(element.id)) continue
    while (used.has(next)) next += 1
    ids.set(element.id, next)
    used.add(next)
  }
  return ids
}

/* ------------------------------------------------------------------ non-visual properties */

const CNVPR_SEQUENCE = ['hlinkClick', 'hlinkHover', 'extLst']

function cNvPrXml(element: SlideElement, ctx: TreeContext): string {
  const id = ctx.shapeId(element.id) ?? 0
  return el('p:cNvPr', { id, name: element.name ?? '', descr: element.descr, hidden: element.hidden || undefined, title: element.title },
    ordered(CNVPR_SEQUENCE, [['hlinkClick', hyperlinkXml(element.link, ctx)]], ctx.keep(element.extra?.cNvPr, element.extraRels)))
}

function placeholderXml(placeholder: PlaceholderRef | undefined): string {
  if (!placeholder) return ''
  return el('p:ph', {
    type: placeholder.type && placeholder.type !== 'obj' ? placeholder.type : undefined,
    orient: placeholder.orient,
    sz: placeholder.size,
    idx: placeholder.idx === undefined ? undefined : Math.max(0, int(placeholder.idx)),
    hasCustomPrompt: placeholder.hasCustomPrompt || undefined,
  })
}

function nvPrXml(element: SlideElement, ctx: TreeContext): string {
  return `<p:nvPr>${placeholderXml(element.placeholder)}${ctx.keep(element.extra?.nvPr, element.extraRels)}</p:nvPr>`
}

/* ------------------------------------------------------------------ shapes */

const SPPR_SEQUENCE = ['xfrm', 'custGeom', 'prstGeom', 'noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill', 'ln', 'effectLst', 'effectDag', 'scene3d', 'sp3d', 'extLst']
const CXN_SEQUENCE = ['cxnSpLocks', 'stCxn', 'endCxn', 'extLst']

function spPrXml(tag: string, element: ShapeElement | PictureElement, ctx: TreeContext, geometryFallback: boolean): string {
  const size = element.xfrm ? { w: element.xfrm.w, h: element.xfrm.h } : undefined
  return el(tag, {}, ordered(SPPR_SEQUENCE, [
    ['xfrm', element.xfrm ? xfrmXml('a:xfrm', element.xfrm) : ''],
    ['prstGeom', geometryXml(element.geometry, size, geometryFallback && !element.placeholder)],
    ['solidFill', element.type === 'shape' ? fillXml(element.fill, ctx) : ''],
    ['ln', lineXml(element.line, ctx)],
    ['effectLst', sanitizeXmlFragment(element.effects)],
  ], ctx.keep(element.extra?.spPr, element.extraRels)))
}

function shapeXml(shape: ShapeElement, ctx: TreeContext): string {
  const connector = shape.connector
  let cNv: string
  if (connector) {
    const end = (tag: string, link: { id: string; idx: number } | undefined) => {
      const id = link ? ctx.shapeId(link.id) : undefined
      return id === undefined ? '' : el(tag, { id, idx: Math.max(0, int(link!.idx)) })
    }
    cNv = el('p:cNvCxnSpPr', {}, ordered(CXN_SEQUENCE, [['stCxn', end('a:stCxn', connector.start)], ['endCxn', end('a:endCxn', connector.end)]], ctx.keep(shape.extra?.cNvSpPr, shape.extraRels)))
  } else {
    cNv = el('p:cNvSpPr', { txBox: shape.textBox || undefined }, ctx.keep(shape.extra?.cNvSpPr, shape.extraRels))
  }
  const tag = connector ? 'p:cxnSp' : 'p:sp'
  const nv = el(connector ? 'p:nvCxnSpPr' : 'p:nvSpPr', {}, cNvPrXml(shape, ctx), cNv, nvPrXml(shape, ctx))
  const text = !connector && shape.text ? textBodyXml('p:txBody', shape.text, ctx) : ''
  return `<${tag}>${nv}${spPrXml('p:spPr', shape, ctx, false)}${styleRefsXml(shape.style)}${text}${ctx.keep(shape.extra?.element, shape.extraRels)}</${tag}>`
}

function pictureXml(picture: PictureElement, ctx: TreeContext): string {
  const nv = el('p:nvPicPr', {}, cNvPrXml(picture, ctx), el('p:cNvPicPr', {}, ctx.keep(picture.extra?.cNvSpPr, picture.extraRels)), nvPrXml(picture, ctx))
  return `<p:pic>${nv}${blipFillXml(picture.fill, ctx, 'p:blipFill')}${spPrXml('p:spPr', picture, ctx, true)}${styleRefsXml(picture.style)}${ctx.keep(picture.extra?.element, picture.extraRels)}</p:pic>`
}

const GRPSPPR_SEQUENCE = ['xfrm', 'noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill', 'effectLst', 'effectDag', 'scene3d', 'extLst']

function groupXml(group: GroupElement, ctx: TreeContext, depth: number): string {
  const nv = el('p:nvGrpSpPr', {}, cNvPrXml(group, ctx), el('p:cNvGrpSpPr', {}, ctx.keep(group.extra?.cNvSpPr, group.extraRels)), nvPrXml(group, ctx))
  const xfrm: Xfrm = group.xfrm ?? { x: group.child.x, y: group.child.y, w: group.child.w, h: group.child.h }
  const spPr = el('p:grpSpPr', {}, ordered(GRPSPPR_SEQUENCE, [
    ['xfrm', xfrmXml('a:xfrm', xfrm, group.child)],
    ['solidFill', fillXml(group.fill, ctx)],
    ['effectLst', sanitizeXmlFragment(group.effects)],
  ], ctx.keep(group.extra?.spPr, group.extraRels)))
  return `<p:grpSp>${nv}${spPr}${elementsXml(group.children, ctx, depth + 1)}${ctx.keep(group.extra?.element, group.extraRels)}</p:grpSp>`
}

/* ------------------------------------------------------------------ tables */

const TCPR_SEQUENCE = ['lnL', 'lnR', 'lnT', 'lnB', 'lnTlToBr', 'lnBlToTr', 'cell3D', 'noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill', 'headers', 'extLst']
const TBLPR_SEQUENCE = ['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill', 'effectLst', 'effectDag', 'tableStyle', 'tableStyleId', 'extLst']

const A16 = 'http://schemas.microsoft.com/office/drawing/2014/main'
/** Table row and column ids PowerPoint writes (`a16:rowId`, `a16:colId`): kept when they are numbers, as the file had them. */
function tableIdExt(uri: string, tag: string, id: string): string {
  if (!/^\d{1,10}$/.test(id) || Number(id) > 4_294_967_295) return ''
  return `<a:extLst><a:ext uri="${uri}"><a16:${tag} xmlns:a16="${A16}" val="${id}"/></a:ext></a:extLst>`
}

function cellXml(cell: TableCell, ctx: TreeContext): string {
  const borders = cell.borders ?? {}
  const margins = cell.margins ?? {}
  const tcPr = el('a:tcPr', {
    marL: margins.l === undefined ? undefined : int(margins.l),
    marR: margins.r === undefined ? undefined : int(margins.r),
    marT: margins.t === undefined ? undefined : int(margins.t),
    marB: margins.b === undefined ? undefined : int(margins.b),
    vert: cell.vert,
    anchor: cell.anchor,
  }, ordered(TCPR_SEQUENCE, [
    ['lnL', lineXml(borders.l, ctx, 'a:lnL')],
    ['lnR', lineXml(borders.r, ctx, 'a:lnR')],
    ['lnT', lineXml(borders.t, ctx, 'a:lnT')],
    ['lnB', lineXml(borders.b, ctx, 'a:lnB')],
    ['lnTlToBr', lineXml(borders.tl2br, ctx, 'a:lnTlToBr')],
    ['lnBlToTr', lineXml(borders.tr2bl, ctx, 'a:lnBlToTr')],
    ['solidFill', fillXml(cell.fill, ctx)],
  ], cell.extra))
  return el('a:tc', {
    gridSpan: cell.gridSpan && cell.gridSpan > 1 ? int(cell.gridSpan) : undefined,
    rowSpan: cell.rowSpan && cell.rowSpan > 1 ? int(cell.rowSpan) : undefined,
    hMerge: cell.hMerge || undefined,
    vMerge: cell.vMerge || undefined,
  }, textBodyXml('a:txBody', cell.text, ctx), tcPr)
}

function tableXml(table: TableElement, ctx: TreeContext): string {
  const flags = table.flags ?? {}
  const tblPr = el('a:tblPr', {
    rtl: flags.rtl || undefined, firstRow: flags.firstRow || undefined, firstCol: flags.firstCol || undefined,
    lastRow: flags.lastRow || undefined, lastCol: flags.lastCol || undefined, bandRow: flags.bandRow || undefined, bandCol: flags.bandCol || undefined,
  }, ordered(TBLPR_SEQUENCE, [
    ['solidFill', fillXml(table.fill, ctx)],
    ['tableStyleId', table.styleId ? `<a:tableStyleId>${escapeXmlText(table.styleId)}</a:tableStyleId>` : ''],
  ], table.tableExtra))
  const columns = table.columns.length ? table.columns : [{ id: 'c0', w: table.xfrm?.w ?? 914_400 }]
  const grid = `<a:tblGrid>${columns.map((column) => el('a:gridCol', { w: Math.max(0, int(column.w)) }, tableIdExt('{9D8B030D-6E8A-4147-A177-3AD203B41FA5}', 'colId', column.id))).join('')}</a:tblGrid>`
  const rows = table.rows.map((row) => {
    const cells = columns.map((_, index) => row.cells[index] ?? { text: { body: {}, listStyle: [], paragraphs: [] } })
    return el('a:tr', { h: Math.max(0, int(row.h)) }, ...cells.map((cell) => cellXml(cell, ctx)), tableIdExt('{0D108BD9-81ED-4DB2-BD59-A6C34878D82A}', 'rowId', row.id))
  })
  const nv = el('p:nvGraphicFramePr', {}, cNvPrXml(table, ctx), el('p:cNvGraphicFramePr', {}, ctx.keep(table.extra?.cNvSpPr, table.extraRels)), nvPrXml(table, ctx))
  const graphic = `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>${tblPr}${grid}${rows.join('')}</a:tbl></a:graphicData></a:graphic>`
  return `<p:graphicFrame>${nv}${frameXfrm(table.xfrm)}${graphic}${ctx.keep(table.extra?.element, table.extraRels)}</p:graphicFrame>`
}

function frameXfrm(xfrm: Xfrm | undefined): string {
  return xfrmXml('p:xfrm', xfrm)
}

/* ------------------------------------------------------------------ kept frames: charts and graphics */

function setAttr(node: XNode, key: string, value: string | undefined): void {
  if (value === undefined) delete node.a[key]
  else node.a[key] = value
}

/** The transform of a kept element (`p:xfrm` of frames, `a:xfrm` in `spPr`/`grpSpPr`), at any prefix. */
function xfrmNode(node: XNode): XNode | undefined {
  const direct = node.c.find((child) => localName(child.n) === 'xfrm')
  if (direct) return direct
  const properties = node.c.find((child) => ['spPr', 'grpSpPr'].includes(localName(child.n)))
  return properties?.c.find((child) => localName(child.n) === 'xfrm')
}

function patchElement(node: XNode, element: SlideElement, id: number | undefined): void {
  const nv = node.c.find((child) => localName(child.n).startsWith('nv'))
  const cNvPr = nv?.c.find((child) => localName(child.n) === 'cNvPr')
  if (cNvPr) {
    if (id !== undefined) cNvPr.a.id = String(id)
    cNvPr.a.name = element.name ?? ''
    setAttr(cNvPr, 'descr', element.descr)
    setAttr(cNvPr, 'title', element.title)
    setAttr(cNvPr, 'hidden', element.hidden ? '1' : undefined)
  }
  const xfrm = element.xfrm
  const target = xfrmNode(node)
  if (!xfrm || !target) return
  const prefix = target.n.includes(':') ? `${target.n.slice(0, target.n.indexOf(':'))}:` : ''
  // `a:off`/`a:ext` are DrawingML whatever the frame's own prefix.
  const off = target.c.find((child) => localName(child.n) === 'off')
  const ext = target.c.find((child) => localName(child.n) === 'ext')
  if (off) Object.assign(off.a, { x: String(int(xfrm.x)), y: String(int(xfrm.y)) })
  else target.c.unshift({ n: prefix === 'p:' ? 'a:off' : `${prefix}off`, a: { x: String(int(xfrm.x)), y: String(int(xfrm.y)) }, c: [], t: '' })
  if (ext) Object.assign(ext.a, { cx: String(Math.max(0, int(xfrm.w))), cy: String(Math.max(0, int(xfrm.h))) })
  setAttr(target, 'rot', rotation(xfrm.rot)?.toString())
  setAttr(target, 'flipH', xfrm.flipH ? '1' : undefined)
  setAttr(target, 'flipV', xfrm.flipV ? '1' : undefined)
}

/**
 * A kept frame (`p:graphicFrame`, `mc:AlternateContent`, `p:contentPart`) with the element's
 * current id, name, and transform; every branch of alternate content is updated alike.
 */
function patchKeptElement(xml: string, element: SlideElement, id: number | undefined): string {
  if (!xml || XMLValidator.validate(xml) !== true) return ''
  let root: XNode
  try {
    root = parseXmlTree(xml)
  } catch {
    return ''
  }
  if (root.n === 'mc:AlternateContent') {
    for (const branch of root.c) {
      const first = branch.c[0]
      if (first) patchElement(first, element, id)
    }
  } else {
    patchElement(root, element, id)
  }
  return toXml(root)
}

const isChartRel = (rel: RelTarget) => /\/chart$/.test(rel.type)

function chartXml(chart: ChartElement, ctx: TreeContext): string {
  const relId = ctx.chart(chart)
  if (!relId) {
    ctx.warn('chart_dropped')
    return ''
  }
  const id = ctx.shapeId(chart.id)
  if (chart.raw?.xml) {
    const rels = chart.raw.rels ?? {}
    const others = Object.fromEntries(Object.entries(rels).filter(([, rel]) => !isChartRel(rel)))
    if (ctx.resolvable(others)) {
      // The imported frame, pointing at the chart part this export writes.
      let xml = patchKeptElement(chart.raw.xml, chart, id)
      if (xml) {
        const chartIds = Object.entries(rels).filter(([, rel]) => isChartRel(rel)).map(([relIdOld]) => relIdOld)
        for (const old of chartIds) {
          xml = xml.replace(
            new RegExp(`(\\s[\\w.-]+:id=")${old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(")`, 'g'),
            (_, a: string, b: string) => `${a}${escapeXmlAttribute(relId)}${b}`,
          )
        }
        return ctx.keep(xml, others)
      }
    }
  }
  const nv = el('p:nvGraphicFramePr', {}, cNvPrXml(chart, ctx), el('p:cNvGraphicFramePr', {}, el('a:graphicFrameLocks', { noGrp: true })), nvPrXml(chart, ctx))
  const graphic = `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">${el('c:chart', { 'xmlns:c': XMLNS.c, 'r:id': relId })}</a:graphicData></a:graphic>`
  return `<p:graphicFrame>${nv}${frameXfrm(chart.xfrm)}${graphic}</p:graphicFrame>`
}

function graphicXml(graphic: GraphicElement, ctx: TreeContext, depth: number): string {
  if (graphic.raw.xml && ctx.resolvable(graphic.raw.rels)) {
    const patched = patchKeptElement(graphic.raw.xml, graphic, ctx.shapeId(graphic.id))
    if (patched) return ctx.keep(patched, graphic.raw.rels)
  }
  // Its parts are gone (an export without the kept package): its picture, or its drawn shapes, stand in.
  if (graphic.fallback?.image) {
    ctx.warn('graphic_as_picture')
    const picture: PictureElement = { id: graphic.id, name: graphic.name, z: graphic.z, type: 'picture', fill: graphic.fallback }
    if (graphic.xfrm) picture.xfrm = graphic.xfrm
    if (graphic.descr) picture.descr = graphic.descr
    return pictureXml(picture, ctx)
  }
  if (graphic.children?.length && graphic.xfrm) {
    ctx.warn('graphic_as_shapes')
    // The cached shapes are laid out in the frame's own space, as a group's children are.
    const group: GroupElement = {
      id: graphic.id,
      name: graphic.name,
      z: graphic.z,
      type: 'group',
      xfrm: graphic.xfrm,
      child: { x: 0, y: 0, w: graphic.xfrm.w, h: graphic.xfrm.h },
      children: graphic.children.map((child) => standIn(child, graphic.id)),
    }
    if (graphic.descr) group.descr = graphic.descr
    return groupXml(group, ctx, depth)
  }
  ctx.warn('graphic_dropped')
  return ''
}

/** A cached drawing's shape as a plain slide element: its own id space, none of its drawing-part XML. */
function standIn(element: SlideElement, owner: string): SlideElement {
  const { extra: _extra, extraRels: _rels, ...rest } = element
  const copy = { ...rest, id: `${owner}/${element.id}` } as SlideElement
  if (copy.type === 'group') copy.children = copy.children.map((child) => standIn(child, owner))
  if (copy.type === 'shape') delete copy.textXfrm
  return copy
}

/* ------------------------------------------------------------------ trees */

const MAX_DEPTH = 64

function elementXml(element: SlideElement, ctx: TreeContext, depth = 0): string {
  if (depth > MAX_DEPTH) return ''
  switch (element.type) {
    case 'shape': return shapeXml(element, ctx)
    case 'picture': return pictureXml(element, ctx)
    case 'group': return groupXml(element, ctx, depth)
    case 'table': return tableXml(element, ctx)
    case 'chart': return chartXml(element, ctx)
    case 'graphic': return graphicXml(element, ctx, depth)
  }
}

function elementsXml(elements: readonly SlideElement[], ctx: TreeContext, depth = 0): string {
  return elements.map((element) => elementXml(element, ctx, depth)).join('')
}

/** A part's `p:spTree`: the root group, then the elements back to front. */
export function spTreeXml(elements: readonly SlideElement[], ctx: TreeContext): string {
  const root = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>'
  return `<p:spTree>${root}${elementsXml(elements, ctx)}</p:spTree>`
}

