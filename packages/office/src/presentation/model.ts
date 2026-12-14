/**
 * The presentation model in plain data: what the `.pptx` parser produces, what `readDeck` reads
 * back out of a live Y.Doc, and what the renderer draws.
 *
 * It keeps PowerPoint's own structure. Slides refer to layouts, layouts to masters, masters to
 * themes, and placeholders store only what they override, so "change layout" and "change theme"
 * keep working and an export can write the structure back. Inheritance is resolved only when
 * drawing (`./render`).
 *
 * Units, chosen so that values from the file round-trip exactly:
 * - positions and sizes in EMU (914,400 per inch, 12,700 per point, 9,525 per CSS pixel);
 * - font sizes in hundredths of a point (`sz` in the file);
 * - angles in degrees (the file's 60,000ths divided out);
 * - percentages as plain percent (100 = 100 %), colour modifier values as in the file
 *   (thousandths of a percent, so `lumMod 75000` is 75 %).
 */

export type Emu = number

/* ------------------------------------------------------------------ raw XML */

/** Where a relationship from a part points: another part of the package, or an external URL. */
export interface RelTarget {
  /** The relationship type URI, as written. */
  type: string
  /** A package path (no leading slash) or, when `external`, the URL as written. */
  target: string
  external?: boolean
}

/**
 * XML we keep but do not model, written back as is. `rels` lists the relationships the XML
 * refers to by `r:id`, so an export can re-create them under new ids.
 */
export interface RawXml {
  xml: string
  rels?: Record<string, RelTarget>
}

/* ------------------------------------------------------------------ assets */

/** A binary part stored outside the Y.Doc, content addressed by SHA-256 (lowercase hex). */
export interface AssetRef {
  sha256: string
  mime: string
  /** Pixel size for images whose header we can read. */
  width?: number
  height?: number
}

/* ------------------------------------------------------------------ colours, fills, lines */

/** A colour transform (`lumMod`, `tint`, `alpha`, …). `val` is as in the file (100000 = 100 %). */
export interface ColorMod {
  kind: string
  val: number
}

export type Color =
  | { kind: 'srgb'; hex: string; mods?: ColorMod[] }
  | { kind: 'scheme'; name: string; mods?: ColorMod[] }
  | { kind: 'system'; name: string; lastColor?: string; mods?: ColorMod[] }
  | { kind: 'preset'; name: string; mods?: ColorMod[] }
  /** `scrgbClr`, linear components in thousandths of a percent. */
  | { kind: 'scrgb'; r: number; g: number; b: number; mods?: ColorMod[] }
  /** `hslClr`: hue in degrees, saturation and luminance in percent. */
  | { kind: 'hsl'; hue: number; sat: number; lum: number; mods?: ColorMod[] }

export interface Rect {
  l: number
  t: number
  r: number
  b: number
}

export interface GradientStop {
  /** 0–100 */
  pos: number
  color: Color
}

export interface SolidFill {
  kind: 'solid'
  color: Color
}

export interface GradientFill {
  kind: 'gradient'
  stops: GradientStop[]
  /** Linear gradients: the angle in degrees (0 = left to right, clockwise). */
  angle?: number
  scaled?: boolean
  /** Path gradients. */
  path?: 'circle' | 'rect' | 'shape'
  /** `fillToRect`, in percent of the box. */
  focus?: Rect
  tileRect?: Rect
  flip?: string
  rotWithShape?: boolean
}

export interface ImageFill {
  kind: 'image'
  /** Null when the picture's part is missing or external. */
  image: AssetRef | null
  /** An SVG version of the same picture (Office 2016+ `svgBlip`), drawn in its place. */
  svg?: AssetRef
  /** `srcRect`, percent cropped from each side (negative values pad). */
  crop?: Rect
  /** `stretch/fillRect`, percent inset from each side; absent with `tile`. */
  stretch?: Rect
  /** Tiling: offset in EMU, scale as a fraction (1 = the picture at its own size). */
  tile?: { tx?: Emu; ty?: Emu; sx: number; sy: number; flip?: string; align?: string }
  /** Opacity in percent, from `alphaModFix`. */
  alpha?: number
  /** `duotone`: luminance mapped between two colours. */
  duotone?: [Color, Color]
  /** `grayscl`. */
  grayscale?: boolean
  /** Other blip effects (`lum`, `clrChange`, `biLevel`, …), kept as XML. */
  effects?: string
  /** An external picture link (`r:link`), never fetched. */
  link?: string
  dpi?: number
  rotWithShape?: boolean
}

export interface PatternFill {
  kind: 'pattern'
  preset: string
  fg: Color
  bg: Color
}

export type Fill = { kind: 'none' } | { kind: 'group' } | SolidFill | GradientFill | ImageFill | PatternFill

export interface LineEnd {
  type: string
  w?: string
  len?: string
}

export interface Line {
  fill?: Fill
  width?: Emu
  /** A preset dash name, or custom dash/space pairs in percent of the line width. */
  dash?: string | number[]
  cap?: 'rnd' | 'sq' | 'flat'
  join?: 'round' | 'bevel' | 'miter'
  miterLimit?: number
  compound?: string
  align?: 'ctr' | 'in'
  head?: LineEnd
  tail?: LineEnd
}

/** `p:style`: references into the theme's format scheme, each with the colour to use for `phClr`. */
export interface StyleRefs {
  fill?: { idx: number; color?: Color }
  line?: { idx: number; color?: Color }
  effect?: { idx: number; color?: Color }
  font?: { idx: 'major' | 'minor' | 'none'; color?: Color }
}

/* ------------------------------------------------------------------ text */

export interface Hyperlink {
  /** An external URL (from the relationship), never fetched. */
  url?: string
  /** A jump to another slide of this deck, by slide id. */
  slide?: string
  /** `ppaction://…` actions (`hlinkshowjump?jump=nextslide`, …). */
  action?: string
  tooltip?: string
}

export interface RunProps {
  /** Hundredths of a point. */
  size?: number
  bold?: boolean
  italic?: boolean
  /** `sng`, `dbl`, `heavy`, `dotted`, … or `none`. */
  underline?: string
  /** `sngStrike`, `dblStrike` or `noStrike`. */
  strike?: string
  /** Superscript (positive) or subscript (negative) offset in thousandths of a percent. */
  baseline?: number
  /** Letter spacing in hundredths of a point. */
  spacing?: number
  caps?: 'all' | 'small' | 'none'
  /** Typefaces as written (`+mn-lt` and friends name theme fonts). */
  latin?: string
  ea?: string
  cs?: string
  sym?: string
  fill?: Fill
  highlight?: Color
  link?: Hyperlink
  lang?: string
  altLang?: string
  /** What we keep but do not model: other attributes (`kern`, …) and children (`a:ln`, effects). */
  extra?: { attrs?: Record<string, string>; xml?: string }
}

export interface Bullet {
  type?: 'none' | 'char' | 'autonum' | 'picture'
  char?: string
  /** `arabicPeriod`, `alphaLcParenR`, … */
  scheme?: string
  startAt?: number
  picture?: AssetRef
  /** A typeface, or `text` to follow the text (`buFontTx`). */
  font?: string
  color?: Color | 'text'
  size?: { pct: number } | { pts: number } | 'text'
}

/** Line or paragraph spacing: percent of single spacing, or points. */
export type Spacing = { pct: number } | { pts: number }

export interface TabStop {
  pos: Emu
  align?: 'l' | 'ctr' | 'r' | 'dec'
}

export type ParagraphAlign = 'l' | 'ctr' | 'r' | 'just' | 'dist' | 'justLow' | 'thaiDist'

export interface ParaProps {
  /** 0–8 */
  level?: number
  align?: ParagraphAlign
  marL?: Emu
  indent?: Emu
  lineSpacing?: Spacing
  spaceBefore?: Spacing
  spaceAfter?: Spacing
  bullet?: Bullet
  rtl?: boolean
  tabs?: TabStop[]
  defTab?: Emu
  fontAlign?: string
  /** Default run properties for this paragraph or level (`a:defRPr`). */
  defRun?: RunProps
  extra?: { attrs?: Record<string, string>; xml?: string }
}

export type Run =
  | { kind: 'text'; text: string; props: RunProps }
  | { kind: 'break'; props: RunProps }
  /** A field (`slidenum`, `datetime1`, …); `text` is what the file last showed. */
  | { kind: 'field'; fieldType: string; id?: string; text: string; props: RunProps }

export interface Paragraph {
  props: ParaProps
  runs: Run[]
  /** `a:endParaRPr`: how an empty paragraph, or text typed at its end, looks. */
  endProps?: RunProps
}

/** Nine list levels of paragraph properties (index 0 is `lvl1pPr`). */
export type ListStyle = (ParaProps | undefined)[]

export type Autofit =
  | { kind: 'none' }
  /** Shrink text on overflow; the scale and line-spacing reduction PowerPoint (or our editor) computed. */
  | { kind: 'normal'; fontScale?: number; lnSpcReduction?: number }
  /** Resize the shape to fit its text. */
  | { kind: 'shape' }

export interface BodyProps {
  insets?: { l?: Emu; t?: Emu; r?: Emu; b?: Emu }
  anchor?: 't' | 'ctr' | 'b' | 'just' | 'dist'
  anchorCtr?: boolean
  wrap?: 'square' | 'none'
  /** `horz`, `vert`, `vert270`, `wordArtVert`, `eaVert`, `mongolianVert`, `wordArtVertRtl`. */
  vert?: string
  numCol?: number
  spcCol?: Emu
  rtlCol?: boolean
  /** Text rotation in degrees. */
  rot?: number
  upright?: boolean
  horzOverflow?: string
  vertOverflow?: string
  autofit?: Autofit
  /** Unmodelled `bodyPr` attributes and children (`prstTxWarp`, `scene3d`, …). */
  extra?: { attrs?: Record<string, string>; xml?: string }
}

export interface TextBody {
  body: BodyProps
  listStyle: ListStyle
  paragraphs: Paragraph[]
}

/* ------------------------------------------------------------------ elements */

export interface Xfrm {
  x: Emu
  y: Emu
  w: Emu
  h: Emu
  /** Degrees, clockwise. */
  rot?: number
  flipH?: boolean
  flipV?: boolean
}

export interface PlaceholderRef {
  /** `title`, `ctrTitle`, `subTitle`, `body`, `obj`, `pic`, `chart`, `tbl`, `dt`, `ftr`, `sldNum`, … */
  type: string
  idx?: number
  orient?: 'horz' | 'vert'
  size?: 'full' | 'half' | 'quarter'
  hasCustomPrompt?: boolean
}

/** A connection from a connector end to a shape's connection site. */
export interface Connection {
  /** The connected element's id. */
  id: string
  /** The connection site index of its geometry. */
  idx: number
}

/** One path of a custom geometry. `d` uses DrawingML commands; see `./geometry` for the grammar. */
export interface CustomPath {
  d: string
  w?: number
  h?: number
  fill?: 'norm' | 'none' | 'lighten' | 'lightenLess' | 'darken' | 'darkenLess'
  stroke?: boolean
  extrusionOk?: boolean
}

export type Geometry =
  | { kind: 'preset'; name: string; adj?: Record<string, number> }
  | { kind: 'custom'; paths: CustomPath[]; textRect?: Rect; connections?: { x: number; y: number; ang: number }[] }

/** Where an element's unmodelled XML belongs when written back. */
export type ExtraSlot = 'cNvPr' | 'cNvSpPr' | 'nvPr' | 'spPr' | 'style' | 'element'

interface ElementBase {
  /** Unique within its slide, layout, or master; the file's `cNvPr id` for imported elements. */
  id: string
  name: string
  /** Fractional index of the element among its siblings (back to front). */
  z: string
  descr?: string
  title?: string
  hidden?: boolean
  xfrm?: Xfrm
  placeholder?: PlaceholderRef
  /** Click action on the whole element. */
  link?: Hyperlink
  /** Unmodelled XML by where it goes (locks, effects, 3D, `extLst`, …) and the relationships it uses. */
  extra?: Partial<Record<ExtraSlot, string>>
  extraRels?: Record<string, RelTarget>
}

export interface ShapeElement extends ElementBase {
  type: 'shape'
  /** A text box (`txBox="1"`): PowerPoint grows it to its text. */
  textBox?: boolean
  /** A connector (`p:cxnSp`): drawn without fill, re-routed when its ends move. */
  connector?: { start?: Connection; end?: Connection }
  geometry?: Geometry
  fill?: Fill
  line?: Line
  style?: StyleRefs
  /** Effects (`effectLst`/`effectDag`) as XML: shadows, glow, soft edges, reflection. */
  effects?: string
  /** Absent: the shape has no text body. */
  text?: TextBody
  /** SmartArt drawing parts keep their text frame apart from the shape. */
  textXfrm?: Xfrm
}

export interface MediaRef {
  kind: 'video' | 'audio'
  asset?: AssetRef
  /** An external link, never fetched. */
  url?: string
}

export interface PictureElement extends ElementBase {
  type: 'picture'
  fill: ImageFill
  geometry?: Geometry
  line?: Line
  style?: StyleRefs
  effects?: string
  media?: MediaRef
}

export interface TableCell {
  text: TextBody
  gridSpan?: number
  rowSpan?: number
  hMerge?: boolean
  vMerge?: boolean
  fill?: Fill
  borders?: { l?: Line; r?: Line; t?: Line; b?: Line; tl2br?: Line; tr2bl?: Line }
  margins?: { l?: Emu; r?: Emu; t?: Emu; b?: Emu }
  anchor?: 't' | 'ctr' | 'b'
  vert?: string
  extra?: string
}

export interface TableColumn {
  id: string
  w: Emu
}

export interface TableRow {
  id: string
  h: Emu
  /** One cell per column, in column order. */
  cells: TableCell[]
}

export interface TableFlags {
  firstRow?: boolean
  firstCol?: boolean
  lastRow?: boolean
  lastCol?: boolean
  bandRow?: boolean
  bandCol?: boolean
  rtl?: boolean
}

export interface TableElement extends ElementBase {
  type: 'table'
  columns: TableColumn[]
  rows: TableRow[]
  styleId?: string
  flags: TableFlags
  /** A whole-table fill (`tblPr` fill). */
  fill?: Fill
  /** Unmodelled `tblPr` children. */
  tableExtra?: string
}

export interface ChartSeries {
  name: string
  categories: string[]
  values: (number | null)[]
  /** Scatter and bubble charts: x values. */
  xValues?: (number | null)[]
  bubbleSizes?: (number | null)[]
  color?: Color
  /** Per-point colours (`c:dPt`), by point index. */
  pointColors?: Record<number, Color>
  marker?: string
  smooth?: boolean
}

export interface ChartAxis {
  kind: 'category' | 'value' | 'date' | 'series'
  position?: 'b' | 'l' | 'r' | 't'
  title?: string
  min?: number
  max?: number
  majorUnit?: number
  numberFormat?: string
  majorGridlines?: boolean
  deleted?: boolean
  reversed?: boolean
}

export interface ChartPlot {
  /** `bar`, `line`, `pie`, `doughnut`, `area`, `scatter`, `radar`, `bubble`, `stock`, `surface`, `ofPie` (3D variants map to these with `threeD`). */
  type: string
  threeD?: boolean
  barDirection?: 'col' | 'bar'
  /** `clustered`, `stacked`, `percentStacked`, `standard`. */
  grouping?: string
  varyColors?: boolean
  gapWidth?: number
  overlap?: number
  holeSize?: number
  firstSliceAngle?: number
  secondaryAxis?: boolean
  series: ChartSeries[]
}

/** The chart in a form a chart library (ECharts) can draw; the file's cached values. */
export interface ChartModel {
  plots: ChartPlot[]
  title?: string
  autoTitleDeleted?: boolean
  legend?: { position: 'b' | 't' | 'l' | 'r' | 'tr'; overlay?: boolean }
  dataLabels?: { value?: boolean; percent?: boolean; category?: boolean; series?: boolean; position?: string }
  axes: ChartAxis[]
  /** The chart style number (`c:style`). */
  style?: number
  /** The chart's default text size in hundredths of a point (`c:txPr`); PowerPoint uses 18 pt without one. */
  textSize?: number
}

export interface ChartElement extends ElementBase {
  type: 'chart'
  chart: ChartModel
  /** The chart's part in the kept package (with its workbook, colours, and style parts). */
  part?: string
  /** The `p:graphicFrame` as written, for a lossless export while the chart is unedited. */
  raw?: RawXml
}

export interface GroupElement extends ElementBase {
  type: 'group'
  /** The children's coordinate space (`chOff`/`chExt`). */
  child: { x: Emu; y: Emu; w: Emu; h: Emu }
  children: SlideElement[]
  fill?: Fill
  effects?: string
}

/**
 * Something we draw but do not edit beyond moving, resizing, and deleting: SmartArt, OLE objects,
 * ink, math, and other graphic frames. Its XML is written back as is.
 */
export interface GraphicElement extends ElementBase {
  type: 'graphic'
  kind: 'smartart' | 'ole' | 'ink' | 'math' | 'media' | 'other'
  raw: RawXml
  /** The picture Office cached for it, when there is one. */
  fallback?: ImageFill
  /** SmartArt: the laid-out shapes PowerPoint cached in the drawing part, drawn as a group. */
  children?: SlideElement[]
}

export type SlideElement = ShapeElement | PictureElement | TableElement | ChartElement | GroupElement | GraphicElement
export type SlideElementType = SlideElement['type']

/* ------------------------------------------------------------------ parts */

export interface ThemeFonts {
  latin: string
  ea?: string
  cs?: string
  /** Per-script fonts (`a:font script="Jpan"`). */
  scripts?: Record<string, string>
}

export interface Theme {
  id: string
  name: string
  /** Colour scheme name. */
  colorSchemeName?: string
  /** `dk1`, `lt1`, `dk2`, `lt2`, `accent1`–`accent6`, `hlink`, `folHlink` → RRGGBB. */
  colors: Record<string, string>
  /** Scheme colours the file gives as system colours (`dk1` → `windowText`), for writing back. */
  systemColors?: Record<string, string>
  fontSchemeName?: string
  fonts: { major: ThemeFonts; minor: ThemeFonts }
  formatSchemeName?: string
  fillStyles: Fill[]
  lineStyles: Line[]
  /** `effectStyle` entries as XML. */
  effectStyles: string[]
  bgFillStyles: Fill[]
  /** `objectDefaults`, `extraClrSchemeLst`, `extLst`. */
  extra?: string
  source?: SourcePart
}

export interface TextStyles {
  title: ListStyle
  body: ListStyle
  other: ListStyle
}

export interface Background {
  fill?: Fill
  ref?: { idx: number; color?: Color }
  /** Black-and-white mode, kept for writing back. */
  bwMode?: string
  shadeToTitle?: boolean
}

/** Where a part came from in an imported package, and the model hash it had then. */
export interface SourcePart {
  path: string
  /** `partHash` of the model as imported: an unchanged part can be written back verbatim. */
  hash: string
  /** Original media digests referenced by the kept XML when modelled fills were substituted (e.g. EMF → PNG). */
  media?: string[]
}

/** Header and footer placeholders a master or layout shows (`p:hf`); absent means all shown. */
export interface HeaderFooter {
  sldNum?: boolean
  hdr?: boolean
  ftr?: boolean
  dt?: boolean
}

export interface Master {
  id: string
  name?: string
  /** Fractional index among masters. */
  order: string
  themeId: string
  clrMap: Record<string, string>
  background?: Background
  textStyles: TextStyles
  elements: SlideElement[]
  headerFooter?: HeaderFooter
  preserve?: boolean
  transition?: Transition
  /** Unmodelled XML: `p:timing`, `extLst`. */
  extra?: string
  extraRels?: Record<string, RelTarget>
  source?: SourcePart
}

export interface Layout {
  id: string
  masterId: string
  /** Fractional index among the master's layouts. */
  order: string
  name: string
  /** `title`, `obj`, `secHead`, `twoObj`, `twoTxTwoObj`, `titleOnly`, `blank`, `cust`, … */
  type?: string
  background?: Background
  elements: SlideElement[]
  showMasterShapes: boolean
  clrMapOverride?: Record<string, string>
  headerFooter?: HeaderFooter
  preserve?: boolean
  userDrawn?: boolean
  matchingName?: string
  transition?: Transition
  extra?: string
  extraRels?: Record<string, RelTarget>
  source?: SourcePart
}

export interface Transition {
  /** The effect's element name (`fade`, `push`, `wipe`, `morph`, …) or `none`. */
  type: string
  /** The effect's attributes (`dir`, `thruBlk`, …). */
  options?: Record<string, string>
  speed?: 'slow' | 'med' | 'fast'
  durationMs?: number
  advanceOnClick?: boolean
  advanceAfterMs?: number
  /** The transition as written (including `mc:AlternateContent` and sounds), for writing back. */
  raw?: RawXml
}

export interface Slide {
  id: string
  /** Fractional index of the slide in the deck. */
  order: string
  /** The `p:sldId id` it was imported with (256 and up). */
  sldId?: number
  layoutId: string
  background?: Background
  elements: SlideElement[]
  /** Absent means shown (the default). */
  showMasterShapes?: boolean
  hidden?: boolean
  clrMapOverride?: Record<string, string>
  transition?: Transition
  /** Animations (`p:timing`) as written; they refer to elements by id. */
  timing?: RawXml
  notes?: TextBody
  extra?: string
  extraRels?: Record<string, RelTarget>
}

export interface TableStylePart {
  fill?: Fill
  /** A theme fill reference (`fillRef`). */
  fillRef?: { idx: number; color?: Color }
  textColor?: Color
  bold?: boolean
  italic?: boolean
  font?: string
  /** `left`, `right`, `top`, `bottom`, `insideH`, `insideV`, `tl2br`, `tr2bl`. */
  borders?: Record<string, Line>
}

export interface TableStyle {
  id: string
  name: string
  background?: Fill
  /** `wholeTbl`, `band1H`, `band2H`, `band1V`, `band2V`, `firstCol`, `lastCol`, `firstRow`, `lastRow`, `seCell`, … */
  parts: Record<string, TableStylePart>
}

export interface SlideSize {
  cx: Emu
  cy: Emu
  /** `screen16x9`, `screen4x3`, `custom`, … */
  type?: string
}

/** Minimum slide dimension PowerPoint accepts (1 inch in EMU). */
export const MIN_SLIDE_SIZE_EMU = 914_400
/** Maximum slide dimension PowerPoint accepts (56 inches in EMU). */
export const MAX_SLIDE_SIZE_EMU = 51_206_400

/** Clamps a slide dimension to PowerPoint's valid range, falling back when absent or non-finite. */
export function clampSlideDimension(value: number | undefined, fallback: number): Emu {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(MIN_SLIDE_SIZE_EMU, Math.min(MAX_SLIDE_SIZE_EMU, Math.round(value)))
}

/** Parts of an imported package we do not model, kept in one zip asset and written back. */
export interface KeptPackage {
  /** The zip asset holding the parts. */
  asset: AssetRef
  /** Kept part paths → content type. */
  parts: Record<string, string>
  /** Media part paths of the original package → the asset (SHA-256) that now holds them. */
  media: Record<string, string>
  /**
   * Slide part paths of the original package → the slide imported from each, so kept XML that
   * points at a slide (custom shows, action buttons) can follow it to where it is written.
   */
  slides?: Record<string, string>
  /** The source linked its notes master by relationship only, without p:notesMasterIdLst. */
  implicitNotesMaster?: boolean
}

export interface Deck {
  size: SlideSize
  notesSize?: { cx: Emu; cy: Emu }
  firstSlideNumber?: number
  rtl?: boolean
  defaultTextStyle?: ListStyle
  tableStyles: Record<string, TableStyle>
  defaultTableStyleId?: string
  themes: Record<string, Theme>
  masters: Record<string, Master>
  layouts: Record<string, Layout>
  /** In presentation order. */
  slides: Slide[]
  kept?: KeptPackage
  /** Unmodelled `presentation.xml` children (sections, custom shows, `extLst`, …). */
  extra?: string
  /** `presentation.xml` root attributes we keep (`saveSubsetFonts`, …). */
  presentationAttrs?: Record<string, string>
  extraRels?: Record<string, RelTarget>
}
