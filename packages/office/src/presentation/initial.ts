/**
 * A new presentation: Pulpo's default theme, a clean master, the seven standard layouts, and one
 * title slide. Everything has fixed ids, so two editors that initialise the same empty deck at
 * once write the same keys and converge on one copy.
 *
 * Fonts are Arial throughout: every PowerPoint, Keynote, and Google Slides install has it, and we
 * draw it with Arimo (metric-compatible, Apache-2.0), so a deck made in Pulpo lays out the same
 * when opened elsewhere. Geometry follows PowerPoint's 16:9 defaults so placeholders line up when
 * a slide moves between decks.
 */
import * as Y from 'yjs'
import type {
  Color, Deck, Layout, Line, ListStyle, Master, ParaProps, Paragraph, PlaceholderRef, ShapeElement, Slide, TextBody, Theme, Xfrm,
} from './model.js'
import { presentationHasContent } from '../kinds/index.js'
import { writeDeck } from './ydeck.js'

export const PULPO_THEME_ID = 'pulpo-theme'
export const PULPO_MASTER_ID = 'pulpo-master'
export const PULPO_LAYOUT_IDS = Object.freeze({
  title: 'pulpo-layout-title',
  titleAndContent: 'pulpo-layout-title-content',
  sectionHeader: 'pulpo-layout-section',
  twoContent: 'pulpo-layout-two-content',
  comparison: 'pulpo-layout-comparison',
  titleOnly: 'pulpo-layout-title-only',
  blank: 'pulpo-layout-blank',
} as const)
export const PULPO_FIRST_SLIDE_ID = 'pulpo-slide-1'

/** 16:9 widescreen, 13.333 × 7.5 in. */
export const DEFAULT_SLIDE_SIZE = Object.freeze({ cx: 12_192_000, cy: 6_858_000 })

const scheme = (name: string, mods?: Color['mods']): Color => (mods ? { kind: 'scheme', name, mods } : { kind: 'scheme', name })
const ph = (mods?: Color['mods']): Color => scheme('phClr', mods)

const PULPO_THEME: Theme = {
  id: PULPO_THEME_ID,
  name: 'Pulpo',
  colorSchemeName: 'Pulpo',
  // Zinc neutrals like Pulpo's interface, with clear accents for charts and shapes.
  colors: {
    dk1: '18181B',
    lt1: 'FFFFFF',
    dk2: '3F3F46',
    lt2: 'F4F4F5',
    accent1: '2563EB',
    accent2: 'EA580C',
    accent3: '059669',
    accent4: '7C3AED',
    accent5: 'DB2777',
    accent6: 'CA8A04',
    hlink: '2563EB',
    folHlink: '7C3AED',
  },
  fontSchemeName: 'Pulpo',
  fonts: { major: { latin: 'Arial' }, minor: { latin: 'Arial' } },
  formatSchemeName: 'Pulpo',
  fillStyles: [
    { kind: 'solid', color: ph() },
    {
      kind: 'gradient', angle: 90, scaled: false, rotWithShape: true,
      stops: [
        { pos: 0, color: ph([{ kind: 'lumMod', val: 110000 }, { kind: 'satMod', val: 105000 }, { kind: 'tint', val: 67000 }]) },
        { pos: 50, color: ph([{ kind: 'lumMod', val: 105000 }, { kind: 'satMod', val: 103000 }, { kind: 'tint', val: 73000 }]) },
        { pos: 100, color: ph([{ kind: 'lumMod', val: 105000 }, { kind: 'satMod', val: 109000 }, { kind: 'tint', val: 81000 }]) },
      ],
    },
    {
      kind: 'gradient', angle: 90, scaled: false, rotWithShape: true,
      stops: [
        { pos: 0, color: ph([{ kind: 'satMod', val: 103000 }, { kind: 'lumMod', val: 102000 }, { kind: 'tint', val: 94000 }]) },
        { pos: 50, color: ph([{ kind: 'satMod', val: 110000 }, { kind: 'lumMod', val: 100000 }, { kind: 'shade', val: 100000 }]) },
        { pos: 100, color: ph([{ kind: 'lumMod', val: 99000 }, { kind: 'satMod', val: 120000 }, { kind: 'shade', val: 78000 }]) },
      ],
    },
  ],
  lineStyles: [6350, 12700, 19050].map((width): Line => ({ width, cap: 'flat', compound: 'sng', align: 'ctr', fill: { kind: 'solid', color: ph() }, dash: 'solid', join: 'miter', miterLimit: 800000 })),
  effectStyles: ['<a:effectStyle><a:effectLst/></a:effectStyle>', '<a:effectStyle><a:effectLst/></a:effectStyle>', '<a:effectStyle><a:effectLst><a:outerShdw blurRad="57150" dist="19050" dir="5400000" algn="ctr" rotWithShape="0"><a:srgbClr val="000000"><a:alpha val="63000"/></a:srgbClr></a:outerShdw></a:effectLst></a:effectStyle>'],
  bgFillStyles: [
    { kind: 'solid', color: ph() },
    { kind: 'solid', color: ph([{ kind: 'tint', val: 95000 }, { kind: 'satMod', val: 170000 }]) },
    {
      kind: 'gradient', angle: 90, scaled: false, rotWithShape: true,
      stops: [
        { pos: 0, color: ph([{ kind: 'tint', val: 93000 }, { kind: 'satMod', val: 150000 }, { kind: 'shade', val: 98000 }, { kind: 'lumMod', val: 102000 }]) },
        { pos: 50, color: ph([{ kind: 'tint', val: 98000 }, { kind: 'satMod', val: 130000 }, { kind: 'shade', val: 90000 }, { kind: 'lumMod', val: 103000 }]) },
        { pos: 100, color: ph([{ kind: 'shade', val: 63000 }, { kind: 'satMod', val: 120000 }]) },
      ],
    },
  ],
}

const STANDARD_CLR_MAP = Object.freeze({
  bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2', accent1: 'accent1', accent2: 'accent2', accent3: 'accent3',
  accent4: 'accent4', accent5: 'accent5', accent6: 'accent6', hlink: 'hlink', folHlink: 'folHlink',
})

const BULLET_FONT = 'Arial'
const pts = (points: number) => ({ pts: points })

function level(props: ParaProps): ParaProps {
  return { align: 'l', defTab: 914_400, rtl: false, fontAlign: 'base', ...props }
}

const bodyLevel = (index: number, size: number): ParaProps => level({
  marL: 228_600 + index * 457_200,
  indent: -228_600,
  lineSpacing: { pct: 90 },
  spaceBefore: pts(index === 0 ? 10 : 5),
  bullet: { type: 'char', char: index % 2 === 0 ? '•' : '–', font: BULLET_FONT },
  defRun: { size, latin: '+mn-lt', ea: '+mn-ea', cs: '+mn-cs', fill: { kind: 'solid', color: scheme('tx1') } },
})

const otherLevel = (index: number): ParaProps => level({
  marL: index * 457_200,
  defRun: { size: 1800, latin: '+mn-lt', ea: '+mn-ea', cs: '+mn-cs', fill: { kind: 'solid', color: scheme('tx1') } },
})

const TITLE_STYLE: ListStyle = [level({
  lineSpacing: { pct: 90 },
  spaceBefore: { pct: 0 },
  bullet: { type: 'none' },
  defRun: { size: 4000, latin: '+mj-lt', ea: '+mj-ea', cs: '+mj-cs', fill: { kind: 'solid', color: scheme('tx1') } },
})]

const BODY_STYLE: ListStyle = [2400, 2000, 1800, 1600, 1600, 1600, 1600, 1600, 1600].map((size, index) => bodyLevel(index, size))
const OTHER_STYLE: ListStyle = Array.from({ length: 9 }, (_, index) => otherLevel(index))

const xfrm = (x: number, y: number, w: number, h: number): Xfrm => ({ x, y, w, h })

function paragraphs(...texts: (string | { text: string; level?: number })[]): Paragraph[] {
  return texts.map((item) => {
    const { text, level: lvl } = typeof item === 'string' ? { text: item, level: 0 } : { text: item.text, level: item.level ?? 0 }
    return { props: lvl ? { level: lvl } : {}, runs: text ? [{ kind: 'text', text, props: { lang: 'en-US' } }] : [], endProps: { lang: 'en-US' } }
  })
}

function textBody(paras: Paragraph[], body: TextBody['body'] = {}, listStyle: ListStyle = []): TextBody {
  return { body, listStyle, paragraphs: paras.length ? paras : [{ props: {}, runs: [], endProps: { lang: 'en-US' } }] }
}

function placeholder(id: number, name: string, ref: PlaceholderRef, options: { xfrm?: Xfrm; text?: TextBody; z: string }): ShapeElement {
  const element: ShapeElement = { type: 'shape', id: String(id), name, z: options.z, placeholder: ref, text: options.text ?? textBody([]) }
  if (options.xfrm) element.xfrm = options.xfrm
  return element
}

const FOOTER_Y = 6_356_350
const FOOTER_H = 365_125
const footerRun = (align: 'l' | 'ctr' | 'r'): ListStyle => [{ align, defRun: { size: 1200, fill: { kind: 'solid', color: scheme('tx1', [{ kind: 'tint', val: 75000 }]) } } }]

function footerPlaceholders(firstId: number, z: (index: number) => string, withGeometry: boolean): ShapeElement[] {
  const date = placeholder(firstId, `Date Placeholder ${firstId - 1}`, { type: 'dt', idx: 10, size: 'half' }, {
    z: z(0),
    xfrm: withGeometry ? xfrm(838_200, FOOTER_Y, 2_743_200, FOOTER_H) : undefined,
    text: textBody([{ props: {}, runs: [{ kind: 'field', fieldType: 'datetime1', id: '{B0F4C7A4-6B0E-4E44-9B3A-2D7E9F0C1A01}', text: '', props: { lang: 'en-US' } }], endProps: { lang: 'en-US' } }], withGeometry ? { anchor: 'ctr', insets: { l: 91_440, t: 45_720, r: 91_440, b: 45_720 }, vert: 'horz', wrap: 'square', rtlCol: false } : {}, withGeometry ? footerRun('l') : []),
  })
  const footer = placeholder(firstId + 1, `Footer Placeholder ${firstId}`, { type: 'ftr', idx: 11, size: 'quarter' }, {
    z: z(1),
    xfrm: withGeometry ? xfrm(4_038_600, FOOTER_Y, 4_114_800, FOOTER_H) : undefined,
    text: textBody([], withGeometry ? { anchor: 'ctr', insets: { l: 91_440, t: 45_720, r: 91_440, b: 45_720 }, vert: 'horz', wrap: 'square', rtlCol: false } : {}, withGeometry ? footerRun('ctr') : []),
  })
  const number = placeholder(firstId + 2, `Slide Number Placeholder ${firstId + 1}`, { type: 'sldNum', idx: 12, size: 'quarter' }, {
    z: z(2),
    xfrm: withGeometry ? xfrm(8_610_600, FOOTER_Y, 2_743_200, FOOTER_H) : undefined,
    text: textBody([{ props: {}, runs: [{ kind: 'field', fieldType: 'slidenum', id: '{3C1D4E2B-8F6A-4B7D-A1C2-5E9F0D3B2A02}', text: '‹#›', props: { lang: 'en-US' } }], endProps: { lang: 'en-US' } }], withGeometry ? { anchor: 'ctr', insets: { l: 91_440, t: 45_720, r: 91_440, b: 45_720 }, vert: 'horz', wrap: 'square', rtlCol: false } : {}, withGeometry ? footerRun('r') : []),
  })
  return [date, footer, number]
}

const zKey = (index: number) => `a${'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'[index]}`

function pulpoMaster(): Master {
  const bodyInsets = { l: 91_440, t: 45_720, r: 91_440, b: 45_720 }
  return {
    id: PULPO_MASTER_ID,
    name: 'Pulpo',
    order: 'a0',
    themeId: PULPO_THEME_ID,
    clrMap: { ...STANDARD_CLR_MAP },
    background: { ref: { idx: 1001, color: scheme('bg1') } },
    textStyles: { title: TITLE_STYLE, body: BODY_STYLE, other: OTHER_STYLE },
    elements: [
      placeholder(2, 'Title Placeholder 1', { type: 'title' }, {
        z: zKey(0),
        xfrm: xfrm(838_200, 365_125, 10_515_600, 1_325_563),
        text: textBody(paragraphs('Click to edit Master title style'), { vert: 'horz', insets: bodyInsets, rtlCol: false, anchor: 'ctr', autofit: { kind: 'normal' } }),
      }),
      placeholder(3, 'Text Placeholder 2', { type: 'body', idx: 1 }, {
        z: zKey(1),
        xfrm: xfrm(838_200, 1_825_625, 10_515_600, 4_351_338),
        text: textBody(paragraphs('Click to edit Master text styles', { text: 'Second level', level: 1 }, { text: 'Third level', level: 2 }, { text: 'Fourth level', level: 3 }, { text: 'Fifth level', level: 4 }), { vert: 'horz', insets: bodyInsets, rtlCol: false, autofit: { kind: 'normal' } }),
      }),
      ...footerPlaceholders(4, (index) => zKey(2 + index), true),
    ],
    headerFooter: { hdr: false, ftr: false, dt: false },
  }
}

const titlePh = (id: number, z: string, options: { xfrm?: Xfrm; text?: TextBody } = {}) => placeholder(id, `Title ${id - 1}`, { type: 'title' }, { z, ...options })

function layout(id: string, index: number, name: string, type: string, elements: ShapeElement[]): Layout {
  return { id, masterId: PULPO_MASTER_ID, order: zKey(index), name, type, showMasterShapes: true, preserve: true, elements }
}

function layoutFooters(firstId: number, firstZ: number): ShapeElement[] {
  return footerPlaceholders(firstId, (index) => zKey(firstZ + index), false)
}

function pulpoLayouts(): Layout[] {
  const noBullets = (size: number, extra: ParaProps = {}): ListStyle => [{ marL: 0, indent: 0, bullet: { type: 'none' }, defRun: { size }, ...extra }]
  const prompt = (text: string) => textBody(paragraphs(text))
  return [
    layout(PULPO_LAYOUT_IDS.title, 0, 'Title Slide', 'title', [
      placeholder(2, 'Title 1', { type: 'ctrTitle' }, {
        z: zKey(0),
        xfrm: xfrm(1_524_000, 1_122_363, 9_144_000, 2_387_600),
        text: textBody(paragraphs('Click to edit Master title style'), { anchor: 'b' }, [{ align: 'ctr', defRun: { size: 6000 } }]),
      }),
      placeholder(3, 'Subtitle 2', { type: 'subTitle', idx: 1 }, {
        z: zKey(1),
        xfrm: xfrm(1_524_000, 3_602_038, 9_144_000, 1_655_762),
        text: textBody(paragraphs('Click to edit Master subtitle style'), {}, noBullets(2400, { align: 'ctr' })),
      }),
      ...layoutFooters(4, 2),
    ]),
    layout(PULPO_LAYOUT_IDS.titleAndContent, 1, 'Title and Content', 'obj', [
      titlePh(2, zKey(0), { text: prompt('Click to edit Master title style') }),
      placeholder(3, 'Content Placeholder 2', { type: 'obj', idx: 1 }, { z: zKey(1), text: prompt('Click to edit Master text styles') }),
      ...layoutFooters(4, 2),
    ]),
    layout(PULPO_LAYOUT_IDS.sectionHeader, 2, 'Section Header', 'secHead', [
      titlePh(2, zKey(0), {
        xfrm: xfrm(831_850, 1_709_738, 10_515_600, 2_852_737),
        text: textBody(paragraphs('Click to edit Master title style'), { anchor: 'b' }, [{ defRun: { size: 6000 } }]),
      }),
      placeholder(3, 'Text Placeholder 2', { type: 'body', idx: 1 }, {
        z: zKey(1),
        xfrm: xfrm(831_850, 4_589_463, 10_515_600, 1_500_187),
        text: textBody(paragraphs('Click to edit Master text styles'), {}, noBullets(2400, { defRun: { size: 2400, fill: { kind: 'solid', color: scheme('tx1', [{ kind: 'tint', val: 75000 }]) } } })),
      }),
      ...layoutFooters(4, 2),
    ]),
    layout(PULPO_LAYOUT_IDS.twoContent, 3, 'Two Content', 'twoObj', [
      titlePh(2, zKey(0), { text: prompt('Click to edit Master title style') }),
      placeholder(3, 'Content Placeholder 2', { type: 'obj', idx: 1, size: 'half' }, { z: zKey(1), xfrm: xfrm(838_200, 1_825_625, 5_181_600, 4_351_338), text: prompt('Click to edit Master text styles') }),
      placeholder(4, 'Content Placeholder 3', { type: 'obj', idx: 2, size: 'half' }, { z: zKey(2), xfrm: xfrm(6_172_200, 1_825_625, 5_181_600, 4_351_338), text: prompt('Click to edit Master text styles') }),
      ...layoutFooters(5, 3),
    ]),
    layout(PULPO_LAYOUT_IDS.comparison, 4, 'Comparison', 'twoTxTwoObj', [
      titlePh(2, zKey(0), { xfrm: xfrm(839_788, 365_125, 10_515_600, 1_325_563), text: prompt('Click to edit Master title style') }),
      placeholder(3, 'Text Placeholder 2', { type: 'body', idx: 1 }, {
        z: zKey(1), xfrm: xfrm(839_788, 1_681_163, 5_157_787, 823_912),
        text: textBody(paragraphs('Click to edit Master text styles'), { anchor: 'b' }, noBullets(2400, { defRun: { size: 2400, bold: true } })),
      }),
      placeholder(4, 'Content Placeholder 3', { type: 'obj', idx: 2, size: 'half' }, { z: zKey(2), xfrm: xfrm(839_788, 2_505_075, 5_157_787, 3_684_588), text: prompt('Click to edit Master text styles') }),
      placeholder(5, 'Text Placeholder 4', { type: 'body', idx: 3, size: 'quarter' }, {
        z: zKey(3), xfrm: xfrm(6_172_200, 1_681_163, 5_183_188, 823_912),
        text: textBody(paragraphs('Click to edit Master text styles'), { anchor: 'b' }, noBullets(2400, { defRun: { size: 2400, bold: true } })),
      }),
      placeholder(6, 'Content Placeholder 5', { type: 'obj', idx: 4, size: 'quarter' }, { z: zKey(4), xfrm: xfrm(6_172_200, 2_505_075, 5_183_188, 3_684_588), text: prompt('Click to edit Master text styles') }),
      ...layoutFooters(7, 5),
    ]),
    layout(PULPO_LAYOUT_IDS.titleOnly, 5, 'Title Only', 'titleOnly', [
      titlePh(2, zKey(0), { text: prompt('Click to edit Master title style') }),
      ...layoutFooters(3, 1),
    ]),
    layout(PULPO_LAYOUT_IDS.blank, 6, 'Blank', 'blank', layoutFooters(2, 0)),
  ]
}

function firstSlide(): Slide {
  return {
    id: PULPO_FIRST_SLIDE_ID,
    order: 'a0',
    layoutId: PULPO_LAYOUT_IDS.title,
    elements: [
      placeholder(2, 'Title 1', { type: 'ctrTitle' }, { z: zKey(0) }),
      placeholder(3, 'Subtitle 2', { type: 'subTitle', idx: 1 }, { z: zKey(1) }),
    ],
  }
}

/** A new deck: the Pulpo theme, master, standard layouts, and one empty title slide. */
export function createInitialDeck(): Deck {
  const layouts = pulpoLayouts()
  return {
    size: { ...DEFAULT_SLIDE_SIZE },
    notesSize: { cx: 6_858_000, cy: 9_144_000 },
    defaultTextStyle: OTHER_STYLE.map((props) => props && { ...props, defRun: { ...props.defRun, latin: '+mn-lt' } }),
    tableStyles: {},
    defaultTableStyleId: '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}',
    themes: { [PULPO_THEME_ID]: structuredClone(PULPO_THEME) },
    masters: { [PULPO_MASTER_ID]: pulpoMaster() },
    layouts: Object.fromEntries(layouts.map((item) => [item.id, item])),
    slides: [firstSlide()],
  }
}

/**
 * Writes the initial deck into an empty document. Does nothing when the document already has a
 * deck, so an editor can call it on open; concurrent callers write identical keys.
 */
export function initializeDeck(doc: Y.Doc, origin?: unknown): boolean {
  if (presentationHasContent(doc)) return false
  writeDeck(doc, createInitialDeck(), origin)
  return true
}

/** A new presentation's whole state, as one Yjs update (the server's `initialState`). */
export function initialPresentationUpdate(): Uint8Array {
  const doc = new Y.Doc()
  writeDeck(doc, createInitialDeck())
  return Y.encodeStateAsUpdate(doc)
}

