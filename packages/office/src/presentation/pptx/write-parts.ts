/**
 * Package parts written from the model: themes, masters, layouts, slides, notes slides, the
 * notes master a deck made in Pulpo needs for its notes, and the small parts every package has
 * (presentation properties, view properties, table styles, document properties).
 */
import { escapeXmlText, XML_DECLARATION } from '../../ooxml/xml.js'
import type {
  Background, HeaderFooter, Layout, Line, ListStyle, Master, ParaProps, Paragraph, ShapeElement, Slide, SlideElement, TableStyle, TableStylePart,
  TextBody, Theme, ThemeFonts, Transition,
} from '../model.js'
import { colorXml, fillXml, lineXml, listStyleXml } from './write-drawingml.js'
import { spTreeXml, type TreeContext } from './write-elements.js'
import { findDeep, localName, parseXmlTree, type XNode } from './xml.js'
import { declare, el, int, ordered, sanitizeXmlFragment, XMLNS } from './xml-out.js'

/** A part's text: the XML declaration and its root. */
export const part = (root: string) => `${XML_DECLARATION}${root}`

/* ------------------------------------------------------------------ themes */

const SCHEME_COLORS = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'] as const
const OFFICE_COLORS: Record<string, string> = {
  dk1: '000000', lt1: 'FFFFFF', dk2: '44546A', lt2: 'E7E6E6', accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5',
  accent4: 'FFC000', accent5: '5B9BD5', accent6: '70AD47', hlink: '0563C1', folHlink: '954F72',
}

function fontsXml(tag: string, fonts: ThemeFonts): string {
  const scripts = Object.entries(fonts.scripts ?? {}).map(([script, typeface]) => el('a:font', { script, typeface }))
  return el(tag, {}, el('a:latin', { typeface: fonts.latin || 'Calibri' }), el('a:ea', { typeface: fonts.ea ?? '' }), el('a:cs', { typeface: fonts.cs ?? '' }), ...scripts)
}

/** At least three entries (the schema's minimum), repeating the last. */
function atLeastThree<T>(items: readonly T[], fallback: T): T[] {
  const out = items.length ? [...items] : [fallback]
  while (out.length < 3) out.push(out.at(-1)!)
  return out
}

const PLAIN_LINE: Line = { width: 9525, fill: { kind: 'solid', color: { kind: 'scheme', name: 'phClr' } } }

export function themeXml(theme: Theme, ctx: TreeContext): string {
  const colors = SCHEME_COLORS.map((name) => {
    const system = theme.systemColors?.[name]
    const hex = /^[0-9A-F]{6}$/i.test(theme.colors[name] ?? '') ? theme.colors[name]!.toUpperCase() : OFFICE_COLORS[name]!
    return el(`a:${name}`, {}, system ? el('a:sysClr', { val: system, lastClr: hex }) : el('a:srgbClr', { val: hex }))
  })
  const fills = (list: Theme['fillStyles']) => atLeastThree(list, { kind: 'solid', color: { kind: 'scheme', name: 'phClr' } }).map((fill) => fillXml(fill, ctx) || el('a:noFill')).join('')
  const elements = el('a:themeElements', {},
    el('a:clrScheme', { name: theme.colorSchemeName ?? theme.name ?? 'Office' }, ...colors),
    el('a:fontScheme', { name: theme.fontSchemeName ?? theme.name ?? 'Office' }, fontsXml('a:majorFont', theme.fonts.major), fontsXml('a:minorFont', theme.fonts.minor)),
    el('a:fmtScheme', { name: theme.formatSchemeName ?? theme.name ?? 'Office' },
      `<a:fillStyleLst>${fills(theme.fillStyles)}</a:fillStyleLst>`,
      `<a:lnStyleLst>${atLeastThree(theme.lineStyles, PLAIN_LINE).map((line) => lineXml(line, ctx)).join('')}</a:lnStyleLst>`,
      `<a:effectStyleLst>${atLeastThree(theme.effectStyles.map((entry) => sanitizeXmlFragment(entry)).filter(Boolean), '<a:effectStyle><a:effectLst/></a:effectStyle>').join('')}</a:effectStyleLst>`,
      `<a:bgFillStyleLst>${fills(theme.bgFillStyles)}</a:bgFillStyleLst>`))
  return part(el('a:theme', { ...declare('a', 'r'), name: theme.name || 'Office Theme' }, elements, ctx.keep(theme.extra, undefined)))
}

/* ------------------------------------------------------------------ shared part pieces */

function backgroundXml(background: Background | undefined, ctx: TreeContext): string {
  if (!background) return ''
  if (background.fill) {
    return el('p:bg', { bwMode: background.bwMode }, el('p:bgPr', { shadeToTitle: background.shadeToTitle || undefined }, fillXml(background.fill, ctx), el('a:effectLst')))
  }
  if (background.ref) {
    return el('p:bg', { bwMode: background.bwMode }, el('p:bgRef', { idx: int(background.ref.idx) }, colorXml(background.ref.color ?? { kind: 'scheme', name: 'bg1' })))
  }
  return ''
}

const STANDARD_CLR_MAP: Record<string, string> = {
  bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2', accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4',
  accent5: 'accent5', accent6: 'accent6', hlink: 'hlink', folHlink: 'folHlink',
}

function clrMapAttrs(map: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of Object.keys(STANDARD_CLR_MAP)) out[key] = map?.[key] ?? STANDARD_CLR_MAP[key]!
  return out
}

const clrMapOverrideXml = (map: Record<string, string> | undefined) => (map ? `<p:clrMapOvr>${el('a:overrideClrMapping', clrMapAttrs(map))}</p:clrMapOvr>` : '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>')

function headerFooterXml(hf: HeaderFooter | undefined): string {
  return hf ? el('p:hf', { sldNum: hf.sldNum, hdr: hf.hdr, ftr: hf.ftr, dt: hf.dt }) : ''
}

/* ------------------------------------------------------------------ transitions */

const TRANSITIONS_2006 = new Set([
  'blinds', 'checker', 'circle', 'comb', 'cover', 'cut', 'diamond', 'dissolve', 'fade', 'newsflash', 'plus', 'pull', 'push', 'random', 'randomBar',
  'split', 'strips', 'wedge', 'wheel', 'wipe', 'zoom',
])
const TRANSITIONS_P14 = new Set([
  'vortex', 'switch', 'flip', 'ripple', 'honeycomb', 'prism', 'doors', 'window', 'ferris', 'gallery', 'conveyor', 'pan', 'glitter', 'warp',
  'flythrough', 'flash', 'shred', 'reveal', 'wheelReverse',
])
const TRANSITION_NAMESPACES: Record<string, string> = {
  p14: XMLNS.p14,
  p15: 'http://schemas.microsoft.com/office/powerpoint/2012/main',
  p159: 'http://schemas.microsoft.com/office/powerpoint/2015/09/main',
}

/** Whether a transition's kept XML still says what the model says (else it was edited). */
function rawTransitionMatches(transition: Transition): boolean {
  let root: XNode
  try {
    root = parseXmlTree(transition.raw!.xml)
  } catch {
    return false
  }
  const node = findDeep(root.n === 'mc:AlternateContent' ? root.c[0] : root, 'p:transition') ?? findDeep(root, 'p:transition')
  if (!node) return false
  const effect = node.c.find((child) => !['p:sndAc', 'p:extLst', 'p14:sndAc'].includes(child.n))
  const options = effect ? Object.fromEntries(Object.entries(effect.a).filter(([key]) => !key.startsWith('xmlns'))) : {}
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  const dur = node.a['p14:dur'] === undefined ? undefined : Number(node.a['p14:dur'])
  const click = node.a.advClick === undefined ? undefined : node.a.advClick === '1' || node.a.advClick === 'true'
  const after = node.a.advTm === undefined ? undefined : Number(node.a.advTm)
  return (effect ? localName(effect.n) : 'none') === transition.type
    && same(Object.keys(options).length ? sortKeys(options) : undefined, transition.options && Object.keys(transition.options).length ? sortKeys(transition.options) : undefined)
    && same(node.a.spd, transition.speed) && same(dur, transition.durationMs) && same(click, transition.advanceOnClick) && same(after, transition.advanceAfterMs)
}

const sortKeys = (value: Record<string, string>) => Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))

function transitionXml(transition: Transition | undefined, ctx: TreeContext): string {
  if (!transition) return ''
  if (transition.raw?.xml && ctx.resolvable(transition.raw.rels) && rawTransitionMatches(transition)) return ctx.keep(transition.raw.xml, transition.raw.rels)
  const base = { spd: transition.speed, advClick: transition.advanceOnClick, advTm: transition.advanceAfterMs === undefined ? undefined : Math.max(0, int(transition.advanceAfterMs)) }
  const type = transition.type
  const plain = (effect: string) => el('p:transition', base, effect)
  if (type === 'none' || !type) return transition.durationMs === undefined ? plain('') : alternate('p14', el('p:transition', { ...base, 'p14:dur': int(transition.durationMs) }), plain(''))
  const options = transition.options ?? {}
  const prefix = TRANSITIONS_2006.has(type) ? 'p' : TRANSITIONS_P14.has(type) ? 'p14' : type === 'prstTrans' ? 'p15' : type === 'morph' ? 'p159' : undefined
  if (!prefix) return plain(el('p:fade'))
  const effect = el(`${prefix}:${type}`, options)
  if (prefix === 'p' && transition.durationMs === undefined) return plain(effect)
  const needs = prefix === 'p' ? 'p14' : prefix
  const choice = el('p:transition', { ...base, 'p14:dur': transition.durationMs === undefined ? undefined : int(transition.durationMs) }, effect)
  return alternate(needs, choice, plain(prefix === 'p' ? effect : el('p:fade')))
}

/** `mc:AlternateContent` with a choice for readers that know `requires` and a fallback for others. */
function alternate(requires: string, choice: string, fallback: string): string {
  const namespaces: Record<string, string> = { 'xmlns:p14': XMLNS.p14 }
  if (requires !== 'p14') namespaces[`xmlns:${requires}`] = TRANSITION_NAMESPACES[requires]!
  return el('mc:AlternateContent', { 'xmlns:mc': XMLNS.mc }, el('mc:Choice', { ...namespaces, Requires: requires }, choice), el('mc:Fallback', {}, fallback))
}

/* ------------------------------------------------------------------ masters, layouts, slides */

const MASTER_SEQUENCE = ['cSld', 'clrMap', 'sldLayoutIdLst', 'transition', 'timing', 'hf', 'txStyles', 'extLst']
const LAYOUT_SEQUENCE = ['cSld', 'clrMapOvr', 'transition', 'timing', 'hf', 'extLst']
const SLIDE_SEQUENCE = ['cSld', 'clrMapOvr', 'transition', 'timing', 'extLst']
const ROOT_NAMESPACES = declare('a', 'r', 'p')

function cSldXml(name: string | undefined, background: Background | undefined, elements: readonly SlideElement[], ctx: TreeContext): string {
  return el('p:cSld', { name: name || undefined }, backgroundXml(background, ctx), spTreeXml(elements, ctx))
}

export function masterXml(master: Master, layouts: readonly { id: number; relId: string }[], ctx: TreeContext): string {
  const layoutList = layouts.length ? `<p:sldLayoutIdLst>${layouts.map((layout) => el('p:sldLayoutId', { id: layout.id, 'r:id': layout.relId })).join('')}</p:sldLayoutIdLst>` : ''
  const styles = `<p:txStyles>${listStyleXml('p:titleStyle', master.textStyles.title, ctx)}${listStyleXml('p:bodyStyle', master.textStyles.body, ctx)}${listStyleXml('p:otherStyle', master.textStyles.other, ctx)}</p:txStyles>`
  const children = ordered(MASTER_SEQUENCE, [
    ['cSld', cSldXml(master.name, master.background, master.elements, ctx)],
    ['clrMap', el('p:clrMap', clrMapAttrs(master.clrMap))],
    ['sldLayoutIdLst', layoutList],
    ['transition', transitionXml(master.transition, ctx)],
    ['hf', headerFooterXml(master.headerFooter)],
    ['txStyles', styles],
  ], ctx.keep(master.extra, master.extraRels))
  return part(el('p:sldMaster', { ...ROOT_NAMESPACES, preserve: master.preserve }, children))
}

export function layoutXml(layout: Layout, ctx: TreeContext): string {
  const children = ordered(LAYOUT_SEQUENCE, [
    ['cSld', cSldXml(layout.name, layout.background, layout.elements, ctx)],
    ['clrMapOvr', clrMapOverrideXml(layout.clrMapOverride)],
    ['transition', transitionXml(layout.transition, ctx)],
    ['hf', headerFooterXml(layout.headerFooter)],
  ], ctx.keep(layout.extra, layout.extraRels))
  return part(el('p:sldLayout', {
    ...ROOT_NAMESPACES,
    showMasterSp: layout.showMasterShapes === false ? false : undefined,
    matchingName: layout.matchingName,
    type: layout.type,
    preserve: layout.preserve,
    userDrawn: layout.userDrawn,
  }, children))
}

export function slideXml(slide: Slide, ctx: TreeContext, timing: string): string {
  const children = ordered(SLIDE_SEQUENCE, [
    ['cSld', cSldXml(undefined, slide.background, slide.elements, ctx)],
    ['clrMapOvr', clrMapOverrideXml(slide.clrMapOverride)],
    ['transition', transitionXml(slide.transition, ctx)],
    ['timing', timing],
  ], ctx.keep(slide.extra, slide.extraRels))
  return part(el('p:sld', { ...ROOT_NAMESPACES, showMasterSp: slide.showMasterShapes === false ? false : undefined, show: slide.hidden ? false : undefined }, children))
}

/* ------------------------------------------------------------------ notes */

const notesShape = (id: number, name: string, type: string, idx: number | undefined, xfrm: ShapeElement['xfrm'], text?: TextBody, locks = '<a:spLocks noGrp="1"/>'): ShapeElement => ({
  type: 'shape', id: String(id), name, z: '', placeholder: { type, ...(idx === undefined ? {} : { idx }) }, ...(xfrm ? { xfrm } : {}), ...(text ? { text } : {}),
  extra: { cNvSpPr: locks },
})

const emptyText = (listStyle: ListStyle = []): TextBody => ({ body: {}, listStyle, paragraphs: [{ props: {}, runs: [] }] })

/** A notes slide: the slide's picture and the notes text, on the notes master. */
export function notesSlideXml(paragraphs: readonly Paragraph[], notes: TextBody | undefined, ctx: TreeContext): string {
  const text: TextBody = { body: notes?.body ?? {}, listStyle: notes?.listStyle ?? [], paragraphs: paragraphs.length ? [...paragraphs] : [{ props: {}, runs: [] }] }
  const elements: SlideElement[] = [
    notesShape(2, 'Slide Image Placeholder 1', 'sldImg', undefined, undefined, undefined, '<a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/>'),
    notesShape(3, 'Notes Placeholder 2', 'body', 1, undefined, text),
  ]
  return part(el('p:notes', ROOT_NAMESPACES, el('p:cSld', {}, spTreeXml(elements, ctx)), clrMapOverrideXml(undefined)))
}

const notesLevel = (index: number): ParaProps => ({
  marL: index * 457_200, align: 'l', defTab: 914_400, rtl: false,
  defRun: { size: 1200, extra: { attrs: { kern: '1200' } }, fill: { kind: 'solid', color: { kind: 'scheme', name: 'tx1' } }, latin: '+mn-lt', ea: '+mn-ea', cs: '+mn-cs' },
})

/** The notes master for decks that have none: header, date, slide picture, notes, footer, number. */
export function defaultNotesMasterXml(slideSize: { cx: number; cy: number }, notesSize: { cx: number; cy: number }, ctx: TreeContext): string {
  const { cx: w, cy: h } = notesSize
  const marginX = int(w * 0.1)
  const imageWidth = w - 2 * marginX
  let imageHeight = int((imageWidth * slideSize.cy) / Math.max(1, slideSize.cx))
  let imageX = marginX
  const maxImage = int(h * 0.45)
  if (imageHeight > maxImage) {
    const width = int((maxImage * slideSize.cx) / Math.max(1, slideSize.cy))
    imageX = int((w - width) / 2)
    imageHeight = maxImage
  }
  const band = int(h * 0.05)
  const half = int(w * 0.4333)
  const imageY = int(h * 0.125)
  const bodyY = imageY + imageHeight + int(h * 0.05)
  const right = (align: 'r'): ListStyle => [{ align }]
  const elements: SlideElement[] = [
    notesShape(2, 'Header Placeholder 1', 'hdr', undefined, { x: 0, y: 0, w: half, h: band }, emptyText()),
    notesShape(3, 'Date Placeholder 2', 'dt', 1, { x: w - half, y: 0, w: half, h: band }, emptyText(right('r'))),
    notesShape(4, 'Slide Image Placeholder 3', 'sldImg', 2, { x: imageX, y: imageY, w: w - 2 * imageX, h: imageHeight }, undefined, '<a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/>'),
    notesShape(5, 'Notes Placeholder 4', 'body', 3, { x: marginX, y: bodyY, w: imageWidth, h: Math.max(band, h - bodyY - 2 * band) }, emptyText()),
    notesShape(6, 'Footer Placeholder 5', 'ftr', 4, { x: 0, y: h - band, w: half, h: band }, emptyText()),
    notesShape(7, 'Slide Number Placeholder 6', 'sldNum', 5, { x: w - half, y: h - band, w: half, h: band }, emptyText(right('r'))),
  ]
  for (const element of elements) if (element.type === 'shape' && element.placeholder?.type !== 'sldImg' && element.placeholder?.type !== 'body') element.text!.body = { anchor: element.placeholder?.type === 'ftr' || element.placeholder?.type === 'sldNum' ? 'b' : 't' }
  const sldImg = elements[2] as ShapeElement
  sldImg.line = { width: 12_700, fill: { kind: 'solid', color: { kind: 'preset', name: 'black' } } }
  sldImg.fill = { kind: 'none' }
  sldImg.geometry = { kind: 'preset', name: 'rect' }
  for (const element of elements) if (element.type === 'shape' && !element.geometry) element.geometry = { kind: 'preset', name: 'rect' }
  const notesStyle = listStyleXml('p:notesStyle', Array.from({ length: 9 }, (_, index) => notesLevel(index)), ctx)
  return part(el('p:notesMaster', ROOT_NAMESPACES,
    el('p:cSld', {}, el('p:bg', {}, el('p:bgRef', { idx: 1001 }, '<a:schemeClr val="bg1"/>')), spTreeXml(elements, ctx)),
    el('p:clrMap', clrMapAttrs(undefined)),
    notesStyle))
}

/* ------------------------------------------------------------------ small parts */

export const presPropsXml = () => part(el('p:presentationPr', ROOT_NAMESPACES))

export const viewPropsXml = () => part(el('p:viewPr', ROOT_NAMESPACES,
  '<p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr>',
  '<p:gridSpacing cx="76200" cy="76200"/>'))

const TABLE_STYLE_PARTS = ['wholeTbl', 'band1H', 'band2H', 'band1V', 'band2V', 'lastCol', 'firstCol', 'lastRow', 'seCell', 'swCell', 'firstRow', 'neCell', 'nwCell']
const BORDER_ORDER = ['left', 'right', 'top', 'bottom', 'insideH', 'insideV', 'tl2br', 'tr2bl']

function tableStylePartXml(name: string, style: TableStylePart, ctx: TreeContext): string {
  const font = style.font === '+mj-lt' ? el('a:fontRef', { idx: 'major' }) : style.font === '+mn-lt' ? el('a:fontRef', { idx: 'minor' }) : style.font ? el('a:font', {}, el('a:latin', { typeface: style.font }), '<a:ea typeface=""/><a:cs typeface=""/>') : ''
  const text = style.textColor || style.bold || style.italic || font
    ? el('a:tcTxStyle', { b: style.bold ? 'on' : undefined, i: style.italic ? 'on' : undefined }, font || el('a:fontRef', { idx: 'minor' }), style.textColor ? colorXml(style.textColor) : '')
    : ''
  const borders = style.borders ? el('a:tcBdr', {}, ...BORDER_ORDER.filter((key) => style.borders![key]).map((key) => el(`a:${key}`, {}, lineXml(style.borders![key], ctx)))) : ''
  const fill = style.fill ? el('a:fill', {}, fillXml(style.fill, ctx)) : style.fillRef ? el('a:fillRef', { idx: int(style.fillRef.idx) }, style.fillRef.color ? colorXml(style.fillRef.color) : '') : ''
  return el(`a:${name}`, {}, text, borders || fill ? el('a:tcStyle', {}, borders, fill) : '')
}

/** `tableStyles.xml`: the deck's own table styles (built-in ones need no definition). */
export function tableStylesXml(styles: Readonly<Record<string, TableStyle>>, defaultId: string | undefined, ctx: TreeContext): string {
  const list = Object.values(styles).map((style) => el('a:tblStyle', { styleId: style.id, styleName: style.name },
    style.background ? el('a:tblBg', {}, fillXml(style.background, ctx)) : '',
    ...TABLE_STYLE_PARTS.filter((name) => style.parts[name]).map((name) => tableStylePartXml(name, style.parts[name]!, ctx))))
  return part(el('a:tblStyleLst', { 'xmlns:a': XMLNS.a, def: defaultId ?? '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}' }, ...list))
}

const iso = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, 'Z')

export function corePropsXml(options: { title?: string; now: Date }): string {
  return part(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${options.title ? `<dc:title>${escapeXmlText(options.title)}</dc:title>` : ''}<dcterms:created xsi:type="dcterms:W3CDTF">${iso(options.now)}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${iso(options.now)}</dcterms:modified></cp:coreProperties>`)
}

export function appPropsXml(counts: { slides: number; notes: number; hidden: number }): string {
  return part(`<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Pulpo</Application><Slides>${counts.slides}</Slides><Notes>${counts.notes}</Notes><HiddenSlides>${counts.hidden}</HiddenSlides></Properties>`)
}
