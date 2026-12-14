/**
 * The workbook model's value types. Everything stored in the Y.Doc is plain JSON of these shapes
 * (no class instances), so any replica, the server, and agents can read it.
 *
 * Conventions:
 * - Formula text never has the leading `=` (as in SpreadsheetML): cells, conditional formats, data
 *   validation, defined names, and chart series all store `SUM(A1:A3)`, never `=SUM(A1:A3)`.
 *   Formulas use A1 references and are rewritten by structural edits (see `formula-refs.ts`).
 * - Regions a sheet owns (merges, conditional format and validation ranges, filters, anchors)
 *   are stored by row and column id (`IdRange`), so they follow inserts and deletes by themselves.
 * - Colours are `#RRGGBB` (uppercase hex). Theme colours are resolved when a file is imported.
 * - Sizes are CSS pixels at 96 dpi; conversion to Excel's character widths and points happens
 *   only in the file codecs.
 */

export type RowId = string
export type ColId = string
export type SheetId = string
/** `rowId:colId`. */
export type CellKey = string

export type CellScalar = string | number | boolean

export const ERROR_CODES = [
  '#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#GETTING_DATA',
  '#SPILL!', '#CALC!', '#FIELD!', '#BLOCKED!', '#CONNECT!', '#BUSY!', '#UNKNOWN!',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

/** A run of in-cell rich text; `font` is applied on top of the cell's style. */
export interface RichTextRun {
  t: string
  font?: FontStyle
}

/**
 * What a cell holds, independent of how it looks. A formula cell keeps no computed value:
 * values are calculated by each replica's engine (or the server's, for agents and exports).
 */
export interface CellContent {
  /** The value: number, text, or boolean; for an error literal (`t: 'e'`), its code. */
  v?: CellScalar
  /** `'e'` marks `v` as an error code rather than text. */
  t?: 'e'
  /** Formula text without the leading `=`. */
  f?: string
  /** Rich text: the runs concatenate to `v`. */
  r?: RichTextRun[]
  /** A legacy (CSE) array formula entered over `rows × cols` cells, anchored here. */
  a?: { rows: number; cols: number }
  /** A dynamic-array formula (spills; written without implicit intersection). */
  d?: true
}

export type UnderlineStyle = 'single' | 'double' | 'singleAccounting' | 'doubleAccounting'

export interface FontStyle {
  name?: string
  /** Points. */
  size?: number
  bold?: boolean
  italic?: boolean
  underline?: UnderlineStyle
  strike?: boolean
  color?: string
  vertAlign?: 'superscript' | 'subscript'
}

export type FillPattern =
  | 'solid' | 'darkGray' | 'mediumGray' | 'lightGray' | 'gray125' | 'gray0625'
  | 'darkHorizontal' | 'darkVertical' | 'darkDown' | 'darkUp' | 'darkGrid' | 'darkTrellis'
  | 'lightHorizontal' | 'lightVertical' | 'lightDown' | 'lightUp' | 'lightGrid' | 'lightTrellis'

export interface GradientStop {
  /** 0–1. */
  position: number
  color: string
}

export interface FillStyle {
  /** Default `solid`. */
  pattern?: FillPattern
  /** The fill (solid) or pattern foreground colour. */
  color?: string
  /** The pattern background colour. */
  background?: string
  gradient?: { type: 'linear' | 'path'; degree?: number; stops: GradientStop[] }
}

export type BorderLineStyle =
  | 'thin' | 'medium' | 'thick' | 'dashed' | 'dotted' | 'double' | 'hair' | 'mediumDashed'
  | 'dashDot' | 'mediumDashDot' | 'dashDotDot' | 'mediumDashDotDot' | 'slantDashDot'

export interface BorderSide {
  style: BorderLineStyle
  /** Default black. */
  color?: string
}

export interface BorderStyle {
  top?: BorderSide
  right?: BorderSide
  bottom?: BorderSide
  left?: BorderSide
  diagonal?: BorderSide
  diagonalUp?: boolean
  diagonalDown?: boolean
}

export type HorizontalAlignment = 'left' | 'center' | 'right' | 'fill' | 'justify' | 'centerContinuous' | 'distributed'
export type VerticalAlignment = 'top' | 'middle' | 'justify' | 'distributed'

export interface AlignmentStyle {
  /** Absent means General (text left, numbers right). */
  horizontal?: HorizontalAlignment
  /** Absent means bottom. */
  vertical?: VerticalAlignment
  wrap?: boolean
  shrink?: boolean
  /** Degrees, -90 to 90; 255 stacks the letters vertically (Excel's convention). */
  rotation?: number
  indent?: number
  readingOrder?: 'ltr' | 'rtl'
}

export interface ProtectionStyle {
  /** Default true. Stored only when false. */
  locked?: boolean
  hidden?: boolean
}

/** A cell style. Stored once per distinct value in the `sheetStyles` root, by content hash. */
export interface CellStyle {
  font?: FontStyle
  fill?: FillStyle
  border?: BorderStyle
  alignment?: AlignmentStyle
  /** An Excel number format code; absent means General. */
  numFmt?: string
  protection?: ProtectionStyle
}

/** A conditional format's style: only these parts apply (Excel's differential formats). */
export type DifferentialStyle = Pick<CellStyle, 'font' | 'fill' | 'border' | 'numFmt'>

export interface RowMeta {
  /** Pixels; absent means the sheet default. */
  size?: number
  hidden?: true
  /** A style applied to the row's empty cells (whole-row formatting). */
  style?: string
  /** Outline (grouping) level 1–7. */
  level?: number
  collapsed?: true
}

export type ColMeta = RowMeta

/**
 * A rectangle by row and column ids (inclusive). A null edge is open: `r0: null, r1: null` covers
 * whole columns, including rows added later.
 */
export interface IdRange {
  r0: RowId | null
  c0: ColId | null
  r1: RowId | null
  c1: ColId | null
}

/** A merge, stored under its top-left cell key. */
export interface MergeEnd {
  r1: RowId
  c1: ColId
}

export type SheetState = 'visible' | 'hidden' | 'veryHidden'

export type ComparisonOperator =
  | 'between' | 'notBetween' | 'equal' | 'notEqual'
  | 'greaterThan' | 'lessThan' | 'greaterThanOrEqual' | 'lessThanOrEqual'

/** A conditional formatting value object: how a colour scale, data bar, or icon set threshold is found. */
export interface Cfvo {
  type: 'min' | 'max' | 'num' | 'percent' | 'percentile' | 'formula' | 'autoMin' | 'autoMax'
  value?: string
  /** Icon sets: whether the threshold is `>=` (default) or `>`. */
  gte?: boolean
}

export type TimePeriod =
  | 'today' | 'yesterday' | 'tomorrow' | 'last7Days' | 'thisWeek' | 'lastWeek' | 'nextWeek'
  | 'thisMonth' | 'lastMonth' | 'nextMonth'

export type ConditionalRule =
  | { type: 'cellIs'; operator: ComparisonOperator; formulas: string[]; style: DifferentialStyle }
  | { type: 'expression'; formula: string; style: DifferentialStyle }
  | { type: 'text'; operator: 'contains' | 'notContains' | 'beginsWith' | 'endsWith'; text: string; style: DifferentialStyle }
  | { type: 'blanks' | 'noBlanks' | 'errors' | 'noErrors' | 'duplicates' | 'unique'; style: DifferentialStyle }
  | { type: 'top10'; rank: number; percent?: boolean; bottom?: boolean; style: DifferentialStyle }
  | { type: 'aboveAverage'; below?: boolean; equal?: boolean; stdDev?: number; style: DifferentialStyle }
  | { type: 'timePeriod'; period: TimePeriod; style: DifferentialStyle }
  | { type: 'colorScale'; points: Array<Cfvo & { color: string }> }
  | { type: 'dataBar'; min: Cfvo; max: Cfvo; color: string; negativeColor?: string; borderColor?: string; gradient?: boolean; showValue?: boolean; direction?: 'leftToRight' | 'rightToLeft' }
  | { type: 'iconSet'; iconSet: string; thresholds: Cfvo[]; reverse?: boolean; showValue?: boolean }

/**
 * A conditional format. Formulas are relative to the top-left cell of the first range, as in
 * Excel. Lower `priority` wins.
 */
export interface ConditionalFormat {
  ranges: IdRange[]
  priority: number
  stopIfTrue?: boolean
  rule: ConditionalRule
}

export interface DataValidation {
  ranges: IdRange[]
  type: 'any' | 'list' | 'whole' | 'decimal' | 'date' | 'time' | 'textLength' | 'custom' | 'checkbox'
  operator?: ComparisonOperator
  /** Formulas (relative to the first range's top-left cell); for `list`, a range or expression. */
  formula1?: string
  formula2?: string
  /** A literal list's items (Excel's `"a,b,c"`). */
  values?: string[]
  /** Checkbox values when not TRUE/FALSE. */
  checked?: CellScalar
  unchecked?: CellScalar
  allowBlank?: boolean
  /** Whether a list shows its in-cell dropdown (default true). */
  showDropdown?: boolean
  errorStyle?: 'stop' | 'warning' | 'information'
  showError?: boolean
  errorTitle?: string
  error?: string
  showPrompt?: boolean
  promptTitle?: string
  prompt?: string
}

export type FilterOperator = ComparisonOperator | 'contains' | 'notContains' | 'beginsWith' | 'endsWith'

/** One filtered column's criteria; the fields combine like Excel's `filterColumn`. */
export interface FilterCriteria {
  /** Values to show (as displayed text). */
  values?: string[]
  /** With `values`: also show blanks. */
  blanks?: boolean
  /** Custom conditions (up to two in Excel), joined by `and` (default: or). */
  conditions?: Array<{ operator: FilterOperator; value: string }>
  and?: boolean
  top?: { count: number; percent?: boolean; bottom?: boolean }
  /** A dynamic filter (e.g. `aboveAverage`, `today`, `thisMonth`). */
  dynamic?: string
  /** Filter by cell fill (`cell`) or font colour. */
  color?: { color: string; font?: boolean }
}

export interface AutoFilter {
  range: IdRange
  /** Criteria by column id. */
  columns?: Record<ColId, FilterCriteria>
}

export interface SortState {
  range: IdRange
  keys: Array<{ col: ColId; descending?: boolean }>
  caseSensitive?: boolean
  /** Whether the first row of the range is a header that stays put. */
  header?: boolean
}

/** A legacy cell note (Excel's "Notes"). */
export interface CellNote {
  text: string
  author?: string
  /** Shown permanently rather than on hover. */
  visible?: boolean
  /** Pixels. */
  width?: number
  height?: number
}

/**
 * A threaded-comment message. A thread's first message has `cell`; replies have `parent` (the
 * thread's first message id). Each message is its own map entry, so concurrent replies never
 * overwrite each other.
 */
export interface CellComment {
  cell?: CellKey
  parent?: string
  author: string
  /** The Pulpo user id, when written by a Pulpo user. */
  authorId?: string
  text: string
  /** ISO 8601. */
  createdAt: string
  editedAt?: string
  /** On a thread's first message. */
  resolved?: boolean
}

export interface CellLink {
  /** An external target (`https:`, `mailto:`, …). */
  url?: string
  /** An internal target, e.g. `Sheet2!A1` or a defined name. */
  location?: string
  tooltip?: string
}

export interface DrawingPoint {
  row: RowId
  col: ColId
  /** Pixel offset inside the cell. */
  dx: number
  dy: number
}

/**
 * Where a drawing sits. `twoCell` moves and sizes with its cells; `oneCell` moves with `from` and
 * keeps `width × height`; `absolute` stays at `x, y`.
 */
export interface DrawingAnchor {
  type: 'twoCell' | 'oneCell' | 'absolute'
  from: DrawingPoint
  to?: DrawingPoint
  width?: number
  height?: number
  x?: number
  y?: number
}

export interface DrawingBase {
  anchor: DrawingAnchor
  /** Stacking order; higher is in front. */
  z: number
  name?: string
  /** Alternative text. */
  alt?: string
  /** Hidden from view. */
  hidden?: true
}

export interface ImageDrawing extends DrawingBase {
  kind: 'image'
  /** The image's bytes are a document asset (`/api/files/:id/assets/:sha256`). */
  image: {
    sha256: string
    mimeType: string
    /** Natural size in pixels, when known. */
    width?: number
    height?: number
    /** How much of each edge is cropped away, as a fraction (0–1) of the image's size. */
    crop?: { left: number; top: number; right: number; bottom: number }
  }
}

export type ChartType = 'column' | 'bar' | 'line' | 'area' | 'pie' | 'doughnut' | 'scatter' | 'radar' | 'bubble'

/** Chart text: literal, or a reference to a cell (A1, sheet-qualified). */
export interface ChartText {
  text?: string
  ref?: string
  font?: FontStyle
  overlay?: boolean
}

export interface ChartAxis {
  title?: ChartText
  visible?: boolean
  min?: number
  max?: number
  majorUnit?: number
  minorUnit?: number
  /** Log base, e.g. 10. */
  logBase?: number
  reverse?: boolean
  numFmt?: string
  gridlines?: boolean
  minorGridlines?: boolean
  position?: 'bottom' | 'top' | 'left' | 'right'
  font?: FontStyle
}

export interface ChartDataLabels {
  value?: boolean
  category?: boolean
  series?: boolean
  percent?: boolean
  position?: 'center' | 'insideEnd' | 'insideBase' | 'outsideEnd' | 'left' | 'right' | 'top' | 'bottom' | 'bestFit'
  numFmt?: string
}

export interface ChartSeries {
  name?: ChartText
  /** References (A1, sheet-qualified, without `=`). */
  categories?: string
  values: string
  /** Scatter and bubble: x values. */
  xValues?: string
  /** Bubble sizes. */
  sizes?: string
  /** Combination charts: this series' own type. */
  type?: ChartType
  color?: string
  /** Per-point colours (pie slices, varied bars), by point index. */
  pointColors?: Record<number, string>
  secondaryAxis?: boolean
  smooth?: boolean
  marker?: { symbol?: 'none' | 'circle' | 'square' | 'diamond' | 'triangle' | 'x' | 'star' | 'dash' | 'dot' | 'plus'; size?: number }
  lineWidth?: number
  dataLabels?: ChartDataLabels
  trendline?: { type: 'linear' | 'exponential' | 'logarithmic' | 'polynomial' | 'power' | 'movingAverage'; order?: number; period?: number }
}

/** A chart, renderer-independent (the editor draws it with ECharts; the codec writes DrawingML). */
export interface ChartSpec {
  type: ChartType
  grouping?: 'clustered' | 'stacked' | 'percentStacked' | 'standard'
  title?: ChartText
  legend?: { position: 'top' | 'bottom' | 'left' | 'right' | 'none' }
  axes?: { category?: ChartAxis; value?: ChartAxis; secondaryValue?: ChartAxis }
  series: ChartSeries[]
  dataLabels?: ChartDataLabels
  /** Series colour palette, in order. */
  colors?: string[]
  background?: string
  /** Pie and doughnut: colour each point. */
  varyColors?: boolean
  /** Doughnut hole, percent. */
  holeSize?: number
  firstSliceAngle?: number
  /** How blank cells plot. */
  blanks?: 'gap' | 'zero' | 'span'
  /** The range the chart was made from, for the editor's "Data range" field. */
  source?: { range: string; seriesIn: 'columns' | 'rows'; headers?: boolean; labels?: boolean }
}

/**
 * A chart part kept as it was imported. Its spec is a reading of the part; while the spec is
 * unchanged (same `specHash`), export writes the original part back, so everything the spec does
 * not model (styles, effects, text formatting) survives a round trip. Any change to the chart,
 * including references rewritten by row inserts or sheet renames, makes export write the spec.
 */
export interface ChartOriginal {
  /** The `c:chartSpace` part, as a document asset (SHA-256). */
  part: string
  /** The chart's style and colour parts (Office 2013+), as assets. */
  style?: string
  colors?: string
  /** `chartSpecHash` of the spec read from the part. */
  specHash: string
}

export interface ChartDrawing extends DrawingBase {
  kind: 'chart'
  chart: ChartSpec
  original?: ChartOriginal
}

export type Drawing = ImageDrawing | ChartDrawing

export interface DefinedName {
  name: string
  /** Formula text without `=`, usually a sheet-qualified absolute range. */
  ref: string
  /** A sheet id for a sheet-scoped name; absent for the workbook. */
  scope?: SheetId
  comment?: string
  hidden?: boolean
}

export type ProtectionPermission =
  | 'formatCells' | 'formatColumns' | 'formatRows' | 'insertColumns' | 'insertRows' | 'insertHyperlinks'
  | 'deleteColumns' | 'deleteRows' | 'selectLockedCells' | 'selectUnlockedCells' | 'sort' | 'autoFilter'
  | 'pivotTables' | 'objects' | 'scenarios'

/** Excel's password verifier (kept for round trips; Pulpo never asks for the password). */
export interface ProtectionPassword {
  /** Modern: algorithm name, base64 hash and salt, spin count. */
  algorithm?: string
  hash?: string
  salt?: string
  spinCount?: number
  /** Legacy 16-bit hash (hex). */
  legacy?: string
}

/** Present when the sheet is protected. `allow` lists what users may still do. */
export interface SheetProtection {
  allow?: Partial<Record<ProtectionPermission, boolean>>
  password?: ProtectionPassword
  /** Ranges that stay editable while the sheet is protected. */
  ranges?: Array<{ name: string; range: IdRange; password?: ProtectionPassword }>
}

export interface WorkbookProtection {
  structure?: boolean
  windows?: boolean
  password?: ProtectionPassword
}

export interface CalcSettings {
  mode?: 'auto' | 'manual' | 'autoNoTable'
  /** Iterative calculation for circular references. */
  iterate?: boolean
  iterateCount?: number
  iterateDelta?: number
  /** Dates count from 1904 (old Mac Excel). */
  date1904?: boolean
  /** Precision as displayed when false. */
  fullPrecision?: boolean
}

export interface DefaultFont {
  name: string
  size: number
}
