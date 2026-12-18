/**
 * What the Insert menu and toolbar offer: preset shapes by group, lines and connectors, and chart
 * types. Labels are functions so they are translated when shown.
 */
import { PULPO_LAYOUT_IDS } from '@pulpo/office/presentation'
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

// Localize the gallery and menu labels while keeping the OOXML preset ids in the deck.
const shapeNames: Record<string, () => string> = {
  rect: () => ui("Rectangle"),
  roundRect: () => ui("Rounded rectangle"),
  snip1Rect: () => ui("Rectangle with one clipped corner"),
  snip2SameRect: () => ui("Rectangle with two clipped corners"),
  round1Rect: () => ui("Rectangle with one rounded corner"),
  round2SameRect: () => ui("Rectangle with two rounded corners"),
  ellipse: () => ui("Ellipse"),
  triangle: () => ui("Triangle"),
  rtTriangle: () => ui("Right triangle"),
  parallelogram: () => ui("Parallelogram"),
  trapezoid: () => ui("Trapezoid"),
  diamond: () => ui("Diamond"),
  pentagon: () => ui("Pentagon"),
  hexagon: () => ui("Hexagon"),
  heptagon: () => ui("Heptagon"),
  octagon: () => ui("Octagon"),
  decagon: () => ui("Decagon"),
  dodecagon: () => ui("Dodecagon"),
  pie: () => ui("Pie wedge"),
  chord: () => ui("Chord"),
  teardrop: () => ui("Teardrop"),
  frame: () => ui("Frame"),
  halfFrame: () => ui("Half frame"),
  corner: () => ui("Corner"),
  diagStripe: () => ui("Diagonal stripe"),
  plus: () => ui("Plus"),
  plaque: () => ui("Plaque"),
  can: () => ui("Cylinder"),
  cube: () => ui("Cube"),
  bevel: () => ui("Bevel"),
  donut: () => ui("Ring"),
  noSmoking: () => ui("Prohibition sign"),
  blockArc: () => ui("Block arc"),
  foldedCorner: () => ui("Folded corner"),
  smileyFace: () => ui("Smiley face"),
  heart: () => ui("Heart"),
  lightningBolt: () => ui("Lightning bolt"),
  sun: () => ui("Sun"),
  moon: () => ui("Moon"),
  cloud: () => ui("Cloud"),
  arc: () => ui("Arc"),
  bracketPair: () => ui("Bracket pair"),
  bracePair: () => ui("Brace pair"),
  leftBracket: () => ui("Left bracket"),
  rightBracket: () => ui("Right bracket"),
  leftBrace: () => ui("Left brace"),
  rightBrace: () => ui("Right brace"),
  rightArrow: () => ui("Right arrow"),
  leftArrow: () => ui("Left arrow"),
  upArrow: () => ui("Up arrow"),
  downArrow: () => ui("Down arrow"),
  leftRightArrow: () => ui("Left-right arrow"),
  upDownArrow: () => ui("Up-down arrow"),
  quadArrow: () => ui("Four-way arrow"),
  leftRightUpArrow: () => ui("Left-right-up arrow"),
  bentArrow: () => ui("Bent arrow"),
  uturnArrow: () => ui("U-turn arrow"),
  leftUpArrow: () => ui("Left-up arrow"),
  bentUpArrow: () => ui("Bent-up arrow"),
  curvedRightArrow: () => ui("Curved right arrow"),
  curvedLeftArrow: () => ui("Curved left arrow"),
  curvedUpArrow: () => ui("Curved up arrow"),
  curvedDownArrow: () => ui("Curved down arrow"),
  stripedRightArrow: () => ui("Striped right arrow"),
  notchedRightArrow: () => ui("Notched right arrow"),
  homePlate: () => ui("Pentagonal arrow"),
  chevron: () => ui("Chevron"),
  rightArrowCallout: () => ui("Right arrow callout"),
  downArrowCallout: () => ui("Down arrow callout"),
  leftArrowCallout: () => ui("Left arrow callout"),
  upArrowCallout: () => ui("Up arrow callout"),
  leftRightArrowCallout: () => ui("Left-right arrow callout"),
  quadArrowCallout: () => ui("Four-way arrow callout"),
  circularArrow: () => ui("Circular arrow"),
  wedgeRectCallout: () => ui("Rectangular callout"),
  wedgeRoundRectCallout: () => ui("Rounded callout"),
  wedgeEllipseCallout: () => ui("Oval callout"),
  cloudCallout: () => ui("Cloud callout"),
  borderCallout1: () => ui("Line callout with border"),
  borderCallout2: () => ui("Elbow callout with border"),
  borderCallout3: () => ui("Double elbow callout with border"),
  accentCallout1: () => ui("Line callout with accent bar"),
  callout1: () => ui("Line callout"),
  callout2: () => ui("Elbow callout"),
  mathPlus: () => ui("Addition sign"),
  mathMinus: () => ui("Minus sign"),
  mathMultiply: () => ui("Multiplication sign"),
  mathDivide: () => ui("Division sign"),
  mathEqual: () => ui("Equal sign"),
  mathNotEqual: () => ui("Not equal sign"),
  irregularSeal1: () => ui("Explosion 1"),
  irregularSeal2: () => ui("Explosion 2"),
  star4: () => ui("4-point star"),
  star5: () => ui("5-point star"),
  star6: () => ui("6-point star"),
  star7: () => ui("7-point star"),
  star8: () => ui("8-point star"),
  star10: () => ui("10-point star"),
  star12: () => ui("12-point star"),
  star16: () => ui("16-point star"),
  star24: () => ui("24-point star"),
  star32: () => ui("32-point star"),
  ribbon2: () => ui("Up ribbon"),
  ribbon: () => ui("Down ribbon"),
  ellipseRibbon2: () => ui("Curved up ribbon"),
  ellipseRibbon: () => ui("Curved down ribbon"),
  verticalScroll: () => ui("Vertical scroll"),
  horizontalScroll: () => ui("Horizontal scroll"),
  wave: () => ui("Wave"),
  doubleWave: () => ui("Double wave"),
  flowChartProcess: () => ui("Process"),
  flowChartAlternateProcess: () => ui("Alternate process"),
  flowChartDecision: () => ui("Decision"),
  flowChartInputOutput: () => ui("Input or output"),
  flowChartPredefinedProcess: () => ui("Predefined process"),
  flowChartInternalStorage: () => ui("Internal storage"),
  flowChartDocument: () => ui("Document"),
  flowChartMultidocument: () => ui("Multiple documents"),
  flowChartTerminator: () => ui("Terminator"),
  flowChartPreparation: () => ui("Preparation"),
  flowChartManualInput: () => ui("Manual input"),
  flowChartManualOperation: () => ui("Manual operation"),
  flowChartConnector: () => ui("Connector"),
  flowChartOffpageConnector: () => ui("Off-page connector"),
  flowChartPunchedCard: () => ui("Punched card"),
  flowChartPunchedTape: () => ui("Punched tape"),
  flowChartSummingJunction: () => ui("Summing junction"),
  flowChartOr: () => ui("Logical OR"),
  flowChartCollate: () => ui("Collate"),
  flowChartSort: () => ui("Sort"),
  flowChartExtract: () => ui("Extract"),
  flowChartMerge: () => ui("Merge"),
  flowChartOnlineStorage: () => ui("Stored data"),
  flowChartDelay: () => ui("Delay"),
  flowChartMagneticTape: () => ui("Sequential access storage"),
  flowChartMagneticDisk: () => ui("Magnetic disk"),
  flowChartMagneticDrum: () => ui("Direct access storage"),
  flowChartDisplay: () => ui("Display"),
}

export function shapeLabel(name: string): string {
  return shapeNames[name]?.() ?? ui("Shape")
}

export function layoutLabel(layout: { id: string; name?: string }): string {
  switch (layout.id) {
    case PULPO_LAYOUT_IDS.title: return ui("Title Slide")
    case PULPO_LAYOUT_IDS.titleAndContent: return ui("Title and Content")
    case PULPO_LAYOUT_IDS.sectionHeader: return ui("Section Header")
    case PULPO_LAYOUT_IDS.twoContent: return ui("Two Content")
    case PULPO_LAYOUT_IDS.comparison: return ui("Comparison")
    case PULPO_LAYOUT_IDS.titleOnly: return ui("Title Only")
    case PULPO_LAYOUT_IDS.blank: return ui("Blank")
    default: return layout.name || ui("Layout")
  }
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
