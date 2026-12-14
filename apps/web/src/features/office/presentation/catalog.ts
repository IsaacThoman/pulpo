/**
 * What the Insert menu and toolbar offer: preset shapes by group, lines and connectors, and chart
 * types. Labels are functions so they are translated when shown.
 */
import { ui } from '@/i18n/ui'

export interface ShapeGroup {
  id: string
  label: () => string
  shapes: readonly string[]
}

export const SHAPE_GROUPS: readonly ShapeGroup[] = [
  {
    id: 'basic',
    label: () => ui("Shapes"),
    shapes: [
      'rect', 'roundRect', 'snip1Rect', 'snip2SameRect', 'round1Rect', 'round2SameRect', 'ellipse', 'triangle', 'rtTriangle', 'parallelogram', 'trapezoid',
      'diamond', 'pentagon', 'hexagon', 'heptagon', 'octagon', 'decagon', 'dodecagon', 'pie', 'chord', 'teardrop', 'frame', 'halfFrame', 'corner',
      'diagStripe', 'plus', 'plaque', 'can', 'cube', 'bevel', 'donut', 'noSmoking', 'blockArc', 'foldedCorner', 'smileyFace', 'heart', 'lightningBolt',
      'sun', 'moon', 'cloud', 'arc', 'bracketPair', 'bracePair', 'leftBracket', 'rightBracket', 'leftBrace', 'rightBrace',
    ],
  },
  {
    id: 'arrows',
    label: () => ui("Arrows"),
    shapes: [
      'rightArrow', 'leftArrow', 'upArrow', 'downArrow', 'leftRightArrow', 'upDownArrow', 'quadArrow', 'leftRightUpArrow', 'bentArrow', 'uturnArrow',
      'leftUpArrow', 'bentUpArrow', 'curvedRightArrow', 'curvedLeftArrow', 'curvedUpArrow', 'curvedDownArrow', 'stripedRightArrow', 'notchedRightArrow',
      'homePlate', 'chevron', 'rightArrowCallout', 'downArrowCallout', 'leftArrowCallout', 'upArrowCallout', 'leftRightArrowCallout', 'quadArrowCallout', 'circularArrow',
    ],
  },
  {
    id: 'callouts',
    label: () => ui("Callouts"),
    shapes: ['wedgeRectCallout', 'wedgeRoundRectCallout', 'wedgeEllipseCallout', 'cloudCallout', 'borderCallout1', 'borderCallout2', 'borderCallout3', 'accentCallout1', 'callout1', 'callout2'],
  },
  {
    id: 'equation',
    label: () => ui("Equation"),
    shapes: ['mathPlus', 'mathMinus', 'mathMultiply', 'mathDivide', 'mathEqual', 'mathNotEqual'],
  },
  {
    id: 'stars',
    label: () => ui("Stars and banners"),
    shapes: ['irregularSeal1', 'irregularSeal2', 'star4', 'star5', 'star6', 'star7', 'star8', 'star10', 'star12', 'star16', 'star24', 'star32', 'ribbon2', 'ribbon', 'ellipseRibbon2', 'ellipseRibbon', 'verticalScroll', 'horizontalScroll', 'wave', 'doubleWave'],
  },
  {
    id: 'flowchart',
    label: () => ui("Flowchart"),
    shapes: [
      'flowChartProcess', 'flowChartAlternateProcess', 'flowChartDecision', 'flowChartInputOutput', 'flowChartPredefinedProcess', 'flowChartInternalStorage',
      'flowChartDocument', 'flowChartMultidocument', 'flowChartTerminator', 'flowChartPreparation', 'flowChartManualInput', 'flowChartManualOperation',
      'flowChartConnector', 'flowChartOffpageConnector', 'flowChartPunchedCard', 'flowChartPunchedTape', 'flowChartSummingJunction', 'flowChartOr',
      'flowChartCollate', 'flowChartSort', 'flowChartExtract', 'flowChartMerge', 'flowChartOnlineStorage', 'flowChartDelay', 'flowChartMagneticTape',
      'flowChartMagneticDisk', 'flowChartMagneticDrum', 'flowChartDisplay',
    ],
  },
]

/** A readable name for a preset ("roundRect" → "Round rect"), used as the gallery's tooltip. */
export function shapeLabel(name: string): string {
  const words = name.replace(/^flowChart/, '').replace(/([a-z])([A-Z0-9])/g, '$1 $2').replace(/([0-9])([A-Za-z])/g, '$1 $2').toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export type LineKind = 'line' | 'arrow' | 'doubleArrow' | 'elbow' | 'curved'

export const LINE_KINDS: readonly LineKind[] = ['line', 'arrow', 'doubleArrow', 'elbow', 'curved']

export function lineLabel(kind: LineKind): string {
  switch (kind) {
    case 'line': return ui("Line")
    case 'arrow': return ui("Arrow")
    case 'doubleArrow': return ui("Double arrow")
    case 'elbow': return ui("Elbow connector")
    case 'curved': return ui("Curved connector")
  }
}

export type ChartKind = 'column' | 'bar' | 'line' | 'pie' | 'doughnut' | 'area' | 'scatter'

export const CHART_KINDS: readonly ChartKind[] = ['column', 'bar', 'line', 'pie', 'doughnut', 'area', 'scatter']

export function chartLabel(kind: ChartKind): string {
  switch (kind) {
    case 'column': return ui("Column")
    case 'bar': return ui("Bar")
    case 'line': return ui("Line")
    case 'pie': return ui("Pie")
    case 'doughnut': return ui("Doughnut")
    case 'area': return ui("Area")
    case 'scatter': return ui("Scatter")
  }
}

/** Slide sizes offered in File › Page setup, in EMU. */
export const SLIDE_SIZES = [
  { id: 'wide', cx: 12_192_000, cy: 6_858_000, type: undefined as string | undefined },
  { id: 'standard', cx: 9_144_000, cy: 6_858_000, type: 'screen4x3' },
  { id: 'wide1610', cx: 10_972_800, cy: 6_858_000, type: 'screen16x10' },
] as const

export function slideSizeLabel(id: (typeof SLIDE_SIZES)[number]['id']): string {
  switch (id) {
    case 'wide': return ui("Widescreen 16:9")
    case 'standard': return ui("Standard 4:3")
    case 'wide1610': return ui("Widescreen 16:10")
  }
}

/** Transitions the slide show plays (the rest of PowerPoint's play as a fade). */
export const TRANSITIONS = ['none', 'fade', 'push', 'wipe', 'cover', 'cut', 'split', 'zoom'] as const
export type TransitionKind = (typeof TRANSITIONS)[number]

export function transitionLabel(kind: TransitionKind): string {
  switch (kind) {
    case 'none': return ui("None")
    case 'fade': return ui("Fade")
    case 'push': return ui("Push")
    case 'wipe': return ui("Wipe")
    case 'cover': return ui("Cover")
    case 'cut': return ui("Cut")
    case 'split': return ui("Split")
    case 'zoom': return ui("Zoom")
  }
}
