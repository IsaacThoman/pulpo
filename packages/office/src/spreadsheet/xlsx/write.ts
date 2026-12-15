/**
 * Writing `.xlsx` from the model: a valid SpreadsheetML package that Excel opens without a repair
 * prompt and LibreOffice and openpyxl read, with formulas' last computed values cached (when the
 * caller has them) so viewers that do not calculate still show numbers.
 *
 * Everything is written in the order the schemas require (Excel checks element order), names
 * and limits are kept to what Excel accepts (32,767 characters in a cell, 255 in a list
 * validation), and Excel recalculates on open (`fullCalcOnLoad`), so cached values only ever
 * stand in until it does.
 */
import * as Y from 'yjs'
import { CONTENT_TYPES_PART, NS, REL_TYPES, serializeContentTypes, serializeRelationships, type ContentTypes, type Relationship } from '../../ooxml/opc.js'
import { escapeXmlAttribute, escapeXmlText, XML_DECLARATION } from '../../ooxml/xml.js'
import { writeZip, type ZipWriteEntry } from '../../ooxml/zip.js'
import { formatCellAddress, formatRange, MAX_COLUMNS, MAX_ROWS, parseRangeReference, quoteSheetName, sanitizeExternalUrl, type CellRange } from '../address.js'
import { scalarText } from '../csv.js'
import { positionKey, type ComputedValue, type ComputedValues } from '../projection.js'
import { workbookSnapshot, type SheetSnapshot, type SnapshotCell, type SnapshotDrawing, type WorkbookSnapshot } from '../snapshot.js'
import type { Cfvo, CellStyle, ConditionalRule, DataValidation, FilterCriteria, FontStyle, ProtectionPassword, RichTextRun } from '../types.js'
import { isValidDefinedName } from '../workbook.js'
import { chartSpecHash, writeChart, type ChartData, type ChartDataLookup } from './chart.js'
import { argb, safeHexColor } from './colors.js'
import { guidFor, PERSON_REL, THREADED_COMMENT_REL, VML_DRAWING_REL, writeLegacyComments, writePersons, writeThreadedComments, excelText, type NoteWrite } from './comments.js'
import { formulaToFile } from './formula-text.js'
import { IMAGE_EXTENSIONS } from './images.js'
import { CHART_COLORS_REL, CHART_STYLE_REL, isSafeXmlPart } from './read-drawing.js'
import { pixelsToColumnWidth } from './read-sheet.js'
import { fontXml, SPREADSHEETML_NS, StyleTable } from './styles.js'
import { themeXml } from './theme.js'

export interface WriteXlsxOptions {
  /** Formulas' computed values (from `evaluateWorkbook`), cached in the file. */
  values?: ComputedValues
  /** An asset's bytes by SHA-256 (images, kept chart parts); null when missing. */
  readAsset?: (sha256: string) => Promise<Uint8Array | null> | Uint8Array | null
  /** Static copies for a converter that cannot open embedded charts. Native exports omit this. */
  renderChartPng?: (xml: string, width: number, height: number) => Promise<Uint8Array>
  /** Document title (core properties). */
  title?: string
  /** Timestamp for the core properties (default now). */
  modified?: Date
}

const MAIN_TYPES = {
  workbook: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  worksheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',
  styles: 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml',
  sharedStrings: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml',
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
  drawing: 'application/vnd.openxmlformats-officedocument.drawing+xml',
  chart: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
  chartStyle: 'application/vnd.ms-office.chartstyle+xml',
  chartColors: 'application/vnd.ms-office.chartcolorstyle+xml',
  comments: 'application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml',
  vml: 'application/vnd.openxmlformats-officedocument.vmlDrawing',
  threadedComments: 'application/vnd.ms-excel.threadedcomments+xml',
  persons: 'application/vnd.ms-excel.person+xml',
  metadata: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml',
  core: 'application/vnd.openxmlformats-package.core-properties+xml',
  app: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
} as const

const SHEET_METADATA_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/sheetMetadata'
const XDR_NS = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const C_NS = 'http://schemas.openxmlformats.org/drawingml/2006/chart'

/** Excel's limits. */
const MAX_CELL_TEXT = 32_767
const MAX_LIST_VALIDATION = 255
const MAX_FORMULA = 8_192

const attr = (name: string, value: string | number | undefined | null | false) =>
  value === undefined || value === null || value === false ? '' : ` ${name}="${escapeXmlAttribute(String(value))}"`
const preserve = (text: string) => /^\s|\s$|[\n\t]/.test(text) ? ' xml:space="preserve"' : ''
const ref = (row: number, col: number) => formatCellAddress({ row, column: col })
const rangeRef = (range: CellRange) => formatRange(clampRange(range))
const clampRange = (range: CellRange): CellRange => ({
  startRow: Math.max(0, Math.min(range.startRow, MAX_ROWS - 1)),
  startColumn: Math.max(0, Math.min(range.startColumn, MAX_COLUMNS - 1)),
  endRow: Math.max(0, Math.min(range.endRow, MAX_ROWS - 1)),
  endColumn: Math.max(0, Math.min(range.endColumn, MAX_COLUMNS - 1)),
})
const sqref = (ranges: CellRange[]) => ranges.map(rangeRef).join(' ')

/** A row height in points, within Excel's 0–409 pt. */
const points = (px: number) => Math.round(Math.max(0, Math.min(409, px * 0.75)) * 100) / 100
/** A column width in Excel's units, within its 0–255 characters. */
const columnWidth = (px: number) => Math.min(255, pixelsToColumnWidth(Math.max(0, px)))

function numberText(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return Object.is(value, -0) ? '0' : String(value)
}

function clipText(text: string): string {
  return text.length > MAX_CELL_TEXT ? text.slice(0, MAX_CELL_TEXT) : text
}

/** A safe external hyperlink target: explicit https/http/mailto scheme, percent-encoded where needed, or null when unusable. */
function hyperlinkTarget(url: string): string | null {
  const safe = sanitizeExternalUrl(url)
  if (!safe) return null
  let decoded = safe
  try {
    decoded = decodeURI(safe)
  } catch {
    // Already malformed escapes: encode what is there.
  }
  try {
    const encoded = encodeURI(decoded).replace(/%25([0-9A-Fa-f]{2})/g, '%$1')
    return sanitizeExternalUrl(encoded)
  } catch {
    return null
  }
}

function passwordAttrs(password: ProtectionPassword | undefined, prefix = ''): string {
  if (!password) return ''
  const name = (base: string) => prefix ? `${prefix}${base[0]!.toUpperCase()}${base.slice(1)}` : base
  return attr(prefix ? `${prefix}Password` : 'password', password.legacy)
    + attr(name('algorithmName'), password.algorithm)
    + attr(name('hashValue'), password.hash)
    + attr(name('saltValue'), password.salt)
    + attr(name('spinCount'), password.spinCount)
}

/** Shared strings, deduplicated by their XML. */
class SharedStrings {
  private readonly items: string[] = []
  private readonly index = new Map<string, number>()
  count = 0

  add(xml: string): number {
    this.count++
    let at = this.index.get(xml)
    if (at === undefined) {
      at = this.items.length
      this.items.push(xml)
      this.index.set(xml, at)
    }
    return at
  }

  text(text: string): number {
    const clipped = clipText(text)
    return this.add(`<si><t${preserve(clipped)}>${excelText(clipped)}</t></si>`)
  }

  rich(runs: RichTextRun[], base: FontStyle & { name: string; size: number }): number {
    let remaining = MAX_CELL_TEXT
    const parts: string[] = []
    for (const run of runs) {
      if (remaining <= 0) break
      const text = run.t.slice(0, remaining)
      remaining -= text.length
      const rPr = run.font ? `<rPr>${fontXml({ ...base, ...run.font }, 'rFont')}</rPr>` : ''
      parts.push(`<r>${rPr}<t${preserve(text)}>${excelText(text)}</t></r>`)
    }
    return this.add(`<si>${parts.join('')}</si>`)
  }

  toXml(): string {
    return `${XML_DECLARATION}<sst xmlns="${SPREADSHEETML_NS}" count="${this.count}" uniqueCount="${this.items.length}">${this.items.join('')}</sst>`
  }

  get size(): number {
    return this.items.length
  }
}

/** Parts and relationships of the package being written. */
class PackageWriter {
  readonly entries: ZipWriteEntry[] = []
  readonly types: ContentTypes = {
    defaults: new Map([
      ['rels', 'application/vnd.openxmlformats-package.relationships+xml'],
      ['xml', 'application/xml'],
    ]),
    overrides: new Map(),
  }

  part(path: string, data: string | Uint8Array, contentType?: string, compress = true): void {
    this.entries.push({ path, data, compress })
    if (contentType) this.types.overrides.set(path, contentType)
  }

  defaultType(extension: string, contentType: string): void {
    this.types.defaults.set(extension, contentType)
  }
}

class Rels {
  private readonly list: Relationship[] = []

  add(type: string, target: string, external = false): string {
    const id = `rId${this.list.length + 1}`
    this.list.push({ id, type, target, targetMode: external ? 'External' : 'Internal' })
    return id
  }

  get size(): number {
    return this.list.length
  }

  toXml(): string {
    return serializeRelationships(this.list)
  }
}

interface ExportContext {
  snapshot: WorkbookSnapshot
  styles: StyleTable
  strings: SharedStrings
  pkg: PackageWriter
  values: ComputedValues | undefined
  readAsset: (sha256: string) => Promise<Uint8Array | null>
  media: Map<string, string>
  counters: { drawing: number; chart: number; comments: number; threads: number; image: number }
  persons: Map<string, string>
  usesDynamicArrays: boolean
  renderChartPng?: WriteXlsxOptions['renderChartPng']
  chartDataLookup?: ChartDataLookup
}

/** Writes a workbook (a document or its snapshot) as `.xlsx` bytes. */
export async function writeXlsx(source: Y.Doc | WorkbookSnapshot, options: WriteXlsxOptions = {}): Promise<Uint8Array> {
  const snapshot = source instanceof Y.Doc ? workbookSnapshot(source) : source
  const pkg = new PackageWriter()
  const context: ExportContext = {
    snapshot,
    styles: new StyleTable(snapshot.defaultFont),
    strings: new SharedStrings(),
    pkg,
    values: options.values,
    renderChartPng: options.renderChartPng,
    readAsset: async (sha256) => options.readAsset ? await options.readAsset(sha256) : null,
    media: new Map(),
    counters: { drawing: 0, chart: 0, comments: 0, threads: 0, image: 0 },
    persons: new Map(),
    usesDynamicArrays: false,
  }
  const sheets = snapshot.sheets.length ? snapshot.sheets : []
  if (!sheets.length) throw new Error('A workbook needs at least one sheet')

  const workbookRels = new Rels()
  const sheetParts: string[] = []
  for (const [index, sheet] of sheets.entries()) {
    const path = `xl/worksheets/sheet${index + 1}.xml`
    sheetParts.push(path)
    const xml = await writeSheet(sheet, index, context)
    pkg.part(path, xml.sheet, MAIN_TYPES.worksheet)
    if (xml.rels.size) pkg.part(`xl/worksheets/_rels/sheet${index + 1}.xml.rels`, xml.rels.toXml())
  }
  const sheetRelIds = sheetParts.map((path) => workbookRels.add(REL_TYPES.worksheet, path.slice(3)))
  workbookRels.add(REL_TYPES.theme, 'theme/theme1.xml')
  workbookRels.add(REL_TYPES.styles, 'styles.xml')
  if (context.strings.size) workbookRels.add(REL_TYPES.sharedStrings, 'sharedStrings.xml')
  if (context.usesDynamicArrays) workbookRels.add(SHEET_METADATA_REL, 'metadata.xml')
  if (context.persons.size) workbookRels.add(PERSON_REL, 'persons/person.xml')

  pkg.part('xl/workbook.xml', workbookXml(snapshot, sheetRelIds), MAIN_TYPES.workbook)
  pkg.part('xl/_rels/workbook.xml.rels', workbookRels.toXml())
  pkg.part('xl/theme/theme1.xml', themeXml(snapshot.defaultFont.name), MAIN_TYPES.theme)
  pkg.part('xl/styles.xml', context.styles.toXml(), MAIN_TYPES.styles)
  if (context.strings.size) pkg.part('xl/sharedStrings.xml', context.strings.toXml(), MAIN_TYPES.sharedStrings)
  if (context.usesDynamicArrays) pkg.part('xl/metadata.xml', METADATA_XML, MAIN_TYPES.metadata)
  if (context.persons.size) pkg.part('xl/persons/person.xml', writePersons(context.persons), MAIN_TYPES.persons)

  const modified = (options.modified ?? new Date()).toISOString().replace(/\.\d{3}Z$/, 'Z')
  pkg.part('docProps/core.xml', `${XML_DECLARATION}<cp:coreProperties xmlns:cp="${NS.coreProperties}" xmlns:dc="${NS.dublinCore}" xmlns:dcterms="${NS.dublinCoreTerms}" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="${NS.xsi}">`
    + (options.title ? `<dc:title>${escapeXmlText(options.title)}</dc:title>` : '')
    + `<dcterms:created xsi:type="dcterms:W3CDTF">${modified}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${modified}</dcterms:modified></cp:coreProperties>`, MAIN_TYPES.core)
  pkg.part('docProps/app.xml', `${XML_DECLARATION}<Properties xmlns="${NS.extendedProperties}" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Pulpo</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><Company></Company><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>16.0300</AppVersion></Properties>`, MAIN_TYPES.app)
  const rootRels = new Rels()
  rootRels.add(REL_TYPES.officeDocument, 'xl/workbook.xml')
  rootRels.add(REL_TYPES.coreProperties, 'docProps/core.xml')
  rootRels.add(REL_TYPES.extendedProperties, 'docProps/app.xml')

  const entries: ZipWriteEntry[] = [
    { path: CONTENT_TYPES_PART, data: serializeContentTypes(pkg.types) },
    { path: '_rels/.rels', data: rootRels.toXml() },
    ...pkg.entries,
  ]
  return writeZip(entries)
}

const METADATA_XML = `${XML_DECLARATION}<metadata xmlns="${SPREADSHEETML_NS}" xmlns:xda="http://schemas.microsoft.com/office/spreadsheetml/2017/dynamicarray">`
  + '<metadataTypes count="1"><metadataType name="XLDAPR" minSupportedVersion="120000" copy="1" pasteAll="1" pasteValues="1" merge="1" splitFirst="1" rowColShift="1" clearFormats="1" clearComments="1" assign="1" coerce="1" cellMeta="1"/></metadataTypes>'
  + '<futureMetadata name="XLDAPR" count="1"><bk><extLst><ext uri="{bdbb8cdc-fa1e-496e-a857-3c3f30c029c3}"><xda:dynamicArrayProperties fDynamic="1" fCollapsed="0"/></ext></extLst></bk></futureMetadata>'
  + '<cellMetadata count="1"><bk><rc t="1" v="0"/></bk></cellMetadata>'
  + '</metadata>'

/**
 * Sheet states as written, and the active tab. Excel refuses a workbook without a visible sheet
 * (the first shows if none would) and wants the active tab visible.
 */
function sheetStates(snapshot: WorkbookSnapshot): { states: SheetSnapshot['state'][]; active: number } {
  const states = snapshot.sheets.map((sheet) => sheet.state)
  if (!states.includes('visible')) states[0] = 'visible'
  const wanted = Math.max(0, snapshot.sheets.findIndex((sheet) => sheet.id === snapshot.activeSheet))
  return { states, active: states[wanted] === 'visible' ? wanted : states.indexOf('visible') }
}

function workbookXml(snapshot: WorkbookSnapshot, relIds: string[]): string {
  const sheets = snapshot.sheets
  const { states, active } = sheetStates(snapshot)
  const firstSheet = states.indexOf('visible')
  const protection = snapshot.protection
  const protectionXml = protection && (protection.structure || protection.windows)
    ? `<workbookProtection${passwordAttrs(protection.password, 'workbook')}${attr('lockStructure', protection.structure ? '1' : undefined)}${attr('lockWindows', protection.windows ? '1' : undefined)}/>`
    : ''
  const sheetIndex = new Map(sheets.map((sheet, index) => [sheet.id, index]))
  const names: string[] = []
  sheets.forEach((sheet, index) => {
    if (sheet.filter) names.push(`<definedName name="_xlnm._FilterDatabase" localSheetId="${index}" hidden="1">${escapeXmlText(`${quoteSheetName(sheet.name)}!${absoluteRange(sheet.filter.range)}`)}</definedName>`)
  })
  for (const name of snapshot.names) {
    if (!isValidDefinedName(name.name) && !/^_xlnm\.[A-Za-z_]+$/.test(name.name)) continue
    const local = name.scope !== undefined ? sheetIndex.get(name.scope) : undefined
    if (name.scope !== undefined && local === undefined) continue
    if (name.name === '_xlnm._FilterDatabase') continue
    names.push(`<definedName name="${escapeXmlAttribute(name.name)}"${attr('localSheetId', local)}${attr('hidden', name.hidden ? '1' : undefined)}${attr('comment', name.comment)}>${escapeXmlText(formulaToFile(name.ref))}</definedName>`)
  }
  const calc = snapshot.calc
  const calcMode = calc.mode === 'manual' || calc.mode === 'autoNoTable' ? calc.mode : undefined
  const iterateCount = calc.iterate && typeof calc.iterateCount === 'number' && Number.isFinite(calc.iterateCount) ? calc.iterateCount : undefined
  const iterateDelta = calc.iterate && typeof calc.iterateDelta === 'number' && Number.isFinite(calc.iterateDelta) ? calc.iterateDelta : undefined
  const calcXml = `<calcPr calcId="191029" fullCalcOnLoad="1"${attr('calcMode', calcMode)}${attr('iterate', calc.iterate ? '1' : undefined)}${attr('iterateCount', iterateCount)}${attr('iterateDelta', iterateDelta)}${attr('fullPrecision', calc.fullPrecision === false ? '0' : undefined)}/>`
  const safeState = (state: SheetSnapshot['state']) => state === 'hidden' || state === 'veryHidden' ? state : undefined
  return `${XML_DECLARATION}<workbook xmlns="${SPREADSHEETML_NS}" xmlns:r="${NS.relationships}">`
    + `<workbookPr${attr('date1904', snapshot.calc.date1904 ? '1' : undefined)} defaultThemeVersion="166925"/>`
    + protectionXml
    + `<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="28800" windowHeight="16000"${attr('firstSheet', firstSheet || undefined)}${attr('activeTab', active || undefined)}/></bookViews>`
    + `<sheets>${sheets.map((sheet, index) => `<sheet name="${escapeXmlAttribute(sheet.name)}" sheetId="${index + 1}"${attr('state', safeState(states[index]!))} r:id="${escapeXmlAttribute(relIds[index]!)}"/>`).join('')}</sheets>`
    + (names.length ? `<definedNames>${names.join('')}</definedNames>` : '')
    + calcXml
    + '</workbook>'
}

function absoluteRange(range: CellRange): string {
  return rangeRef(range).replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')
}

// Sheets ----------------------------------------------------------------------------------------

// Excel rejects modern error strings such as #SPILL! in a legacy t="e" cell and
// prompts to repair the workbook. Leave those caches empty for fullCalcOnLoad.
const CELL_ERRORS = new Set(['#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#GETTING_DATA'])

/** Where formula results go: the cached value element and the type attribute. */
function cachedValue(value: ComputedValue | undefined): { t?: string; v: string } | null {
  if (!value || value.v === null) return null
  if (value.t === 'e') return CELL_ERRORS.has(String(value.v)) ? { t: 'e', v: String(value.v) } : null
  if (typeof value.v === 'number') return { v: numberText(value.v) }
  if (typeof value.v === 'boolean') return { t: 'b', v: value.v ? '1' : '0' }
  return { t: 'str', v: clipText(value.v) }
}

/** The rectangle a dynamic-array formula spilled into, from evaluator ownership or fallback scan. */
function spillRange(sheet: SheetSnapshot, cell: SnapshotCell, values: Map<string, ComputedValue> | undefined, occupied: Set<string>): CellRange {
  const range = { startRow: cell.row, startColumn: cell.col, endRow: cell.row, endColumn: cell.col }
  if (!values) return range
  const owned = values.get(positionKey(cell.row, cell.col))?.spill
  if (owned && owned.rows >= 1 && owned.cols >= 1) {
    return {
      startRow: cell.row,
      startColumn: cell.col,
      endRow: Math.min(MAX_ROWS - 1, cell.row + owned.rows - 1),
      endColumn: Math.min(MAX_COLUMNS - 1, cell.col + owned.cols - 1),
    }
  }
  const spilled = (row: number, col: number) => values.has(positionKey(row, col)) && !occupied.has(positionKey(row, col))
  while (range.endColumn + 1 < sheet.colCount && spilled(cell.row, range.endColumn + 1)) range.endColumn++
  while (range.endRow + 1 < sheet.rowCount && spilled(range.endRow + 1, cell.col)) range.endRow++
  return range
}

interface SheetXml {
  sheet: string
  rels: Rels
}

function fullFont(style: CellStyle | undefined, base: { name: string; size: number }): FontStyle & { name: string; size: number } {
  return { ...base, ...(style?.font ?? {}), name: style?.font?.name ?? base.name, size: style?.font?.size ?? base.size }
}

async function writeSheet(sheet: SheetSnapshot, index: number, context: ExportContext): Promise<SheetXml> {
  const { styles, strings, snapshot } = context
  const rels = new Rels()
  const values = context.values?.get(sheet.id)
  const styleOf = (id: string | undefined) => id === undefined ? undefined : snapshot.styles[id]
  const xfOf = (id: string | undefined) => id === undefined ? 0 : styles.xf(id, styleOf(id))

  // Cells, plus value-only cells for spilled and array results.
  const occupied = new Set(sheet.cells.filter((cell) => cell.content).map((cell) => positionKey(cell.row, cell.col)))
  const byRow = new Map<number, string[]>()
  const pushCell = (row: number, col: number, xml: string) => {
    let list = byRow.get(row)
    if (!list) byRow.set(row, list = [])
    list.push(`${col}\u0000${xml}`)
  }
  let maxRow = -1
  let maxCol = -1
  let minRow = Number.POSITIVE_INFINITY
  let minCol = Number.POSITIVE_INFINITY
  const extend = (row: number, col: number) => {
    maxRow = Math.max(maxRow, row)
    maxCol = Math.max(maxCol, col)
    minRow = Math.min(minRow, row)
    minCol = Math.min(minCol, col)
  }
  const written = new Set<string>()
  const formulaCells = new Set<string>()
  const styledEmpty = new Map<string, { row: number; col: number; s: number }>()
  /** Where array formulas put their results: only there do computed values fill empty cells. */
  const arrays: CellRange[] = []
  for (const cell of sheet.cells) {
    const content = cell.content
    const key = positionKey(cell.row, cell.col)
    const s = xfOf(cell.style)
    const sAttr = s ? ` s="${s}"` : ''
    const at = ref(cell.row, cell.col)
    let xml: string
    if (!content) {
      if (s) styledEmpty.set(key, { row: cell.row, col: cell.col, s })
      continue
    } else if (content.f !== undefined && content.f.length <= MAX_FORMULA) {
      formulaCells.add(key)
      const cached = cachedValue(values?.get(key))
      const formula = escapeXmlText(formulaToFile(content.f))
      let f: string
      let cm = ''
      if (content.d) {
        context.usesDynamicArrays = true
        cm = ' cm="1"'
        const range = spillRange(sheet, cell, values, occupied)
        arrays.push(range)
        f = `<f t="array" ref="${rangeRef(range)}">${formula}</f>`
      } else if (content.a) {
        const range = { startRow: cell.row, startColumn: cell.col, endRow: cell.row + content.a.rows - 1, endColumn: cell.col + content.a.cols - 1 }
        arrays.push(range)
        f = `<f t="array" ref="${rangeRef(range)}">${formula}</f>`
      } else {
        f = `<f>${formula}</f>`
      }
      xml = `<c r="${at}"${sAttr}${cached?.t ? ` t="${cached.t}"` : ''}${cm}>${f}${cached ? `<v>${escapeXmlText(cached.v)}</v>` : ''}</c>`
    } else if (content.r?.length) {
      const index = strings.rich(content.r, fullFont(styleOf(cell.style), snapshot.defaultFont))
      xml = `<c r="${at}"${sAttr} t="s"><v>${index}</v></c>`
    } else if (content.t === 'e' && typeof content.v === 'string' && CELL_ERRORS.has(content.v)) {
      xml = `<c r="${at}"${sAttr} t="e"><v>${escapeXmlText(content.v)}</v></c>`
    } else if (typeof content.v === 'number') {
      xml = `<c r="${at}"${sAttr}><v>${numberText(content.v)}</v></c>`
    } else if (typeof content.v === 'boolean') {
      xml = `<c r="${at}"${sAttr} t="b"><v>${content.v ? 1 : 0}</v></c>`
    } else if (typeof content.v === 'string') {
      xml = `<c r="${at}"${sAttr} t="s"><v>${strings.text(content.v)}</v></c>`
    } else if (content.f !== undefined) {
      // A formula over Excel's length limit: its last value only.
      const cached = cachedValue(values?.get(key))
      xml = cached ? `<c r="${at}"${sAttr}${cached.t && cached.t !== 'str' ? ` t="${cached.t}"` : cached.t === 'str' ? ' t="s"' : ''}><v>${cached.t === 'str' ? strings.text(cached.v) : escapeXmlText(cached.v)}</v></c>` : `<c r="${at}"${sAttr}/>`
    } else {
      if (s) styledEmpty.set(key, { row: cell.row, col: cell.col, s })
      continue
    }
    written.add(key)
    pushCell(cell.row, cell.col, xml)
    extend(cell.row, cell.col)
  }
  if (values) {
    // Array results sit in the empty cells of their range (Excel writes them as plain cached
    // values). The engine also spills ordinary formulas that return ranges; Excel would show
    // those intersected, so their extra values are not written.
    for (const [key, value] of values) {
      if (written.has(key) || formulaCells.has(key)) continue
      const [row, col] = key.split(':').map(Number) as [number, number]
      if (!arrays.some((range) => row >= range.startRow && row <= range.endRow && col >= range.startColumn && col <= range.endColumn)) continue
      const cached = cachedValue(value)
      if (!cached || row >= MAX_ROWS || col >= MAX_COLUMNS) continue
      const styled = styledEmpty.get(key)
      if (styled) styledEmpty.delete(key)
      const sAttr = styled ? ` s="${styled.s}"` : ''
      const xml = cached.t === 'str'
        ? `<c r="${ref(row, col)}"${sAttr} t="s"><v>${strings.text(cached.v)}</v></c>`
        : `<c r="${ref(row, col)}"${sAttr}${cached.t ? ` t="${cached.t}"` : ''}><v>${escapeXmlText(cached.v)}</v></c>`
      written.add(key)
      pushCell(row, col, xml)
      extend(row, col)
    }
  }
  for (const { row, col, s } of styledEmpty.values()) {
    pushCell(row, col, `<c r="${ref(row, col)}" s="${s}"/>`)
    extend(row, col)
  }

  const rowMeta = new Map(sheet.rows.map((meta) => [meta.index, meta]))
  const rowIndexes = [...new Set([...byRow.keys(), ...rowMeta.keys()])].sort((a, b) => a - b)
  const rowsXml: string[] = []
  let maxRowLevel = 0
  for (const row of rowIndexes) {
    const meta = rowMeta.get(row)
    const cells = (byRow.get(row) ?? []).sort((a, b) => Number(a.slice(0, a.indexOf('\u0000'))) - Number(b.slice(0, b.indexOf('\u0000')))).map((item) => item.slice(item.indexOf('\u0000') + 1))
    const rowStyle = meta?.style ? xfOf(meta.style) : 0
    if (meta?.level) maxRowLevel = Math.max(maxRowLevel, meta.level)
    const attrs = `<row r="${row + 1}"`
      + (rowStyle ? ` s="${rowStyle}" customFormat="1"` : '')
      + (meta?.size !== undefined ? ` ht="${points(meta.size)}" customHeight="1"` : '')
      + (meta?.hidden ? ' hidden="1"' : '')
      + (meta?.level ? ` outlineLevel="${Math.min(7, meta.level)}"` : '')
      + (meta?.collapsed ? ' collapsed="1"' : '')
    rowsXml.push(cells.length ? `${attrs}>${cells.join('')}</row>` : `${attrs}/>`)
  }

  // Columns, consecutive equal ones grouped.
  const colsXml: string[] = []
  let maxColLevel = 0
  const colSpecs = sheet.cols.map((meta) => {
    if (meta.level) maxColLevel = Math.max(maxColLevel, meta.level)
    const width = columnWidth(meta.size ?? sheet.defaultColWidth)
    const style = meta.style ? xfOf(meta.style) : 0
    return {
      index: meta.index,
      key: `${width}|${meta.size !== undefined}|${meta.hidden === true}|${style}|${meta.level ?? 0}|${meta.collapsed === true}`,
      xml: (min: number, max: number) => `<col min="${min + 1}" max="${max + 1}" width="${width}"${style ? ` style="${style}"` : ''}${meta.hidden ? ' hidden="1"' : ''}${meta.size !== undefined ? ' customWidth="1"' : ''}${meta.level ? ` outlineLevel="${Math.min(7, meta.level)}"` : ''}${meta.collapsed ? ' collapsed="1"' : ''}/>`,
    }
  })
  for (let i = 0; i < colSpecs.length;) {
    let j = i
    while (j + 1 < colSpecs.length && colSpecs[j + 1]!.index === colSpecs[j]!.index + 1 && colSpecs[j + 1]!.key === colSpecs[i]!.key) j++
    colsXml.push(colSpecs[i]!.xml(colSpecs[i]!.index, colSpecs[j]!.index))
    i = j + 1
  }

  const sheetView = sheetViewXml(sheet, sheetStates(snapshot).active === index)
  const dimension = maxRow >= 0 ? rangeRef({ startRow: minRow, startColumn: minCol, endRow: maxRow, endColumn: maxCol }) : 'A1'

  let xml = `${XML_DECLARATION}<worksheet xmlns="${SPREADSHEETML_NS}" xmlns:r="${NS.relationships}">`
  const tabHex = safeHexColor(sheet.tabColor)
  const tab = tabHex ? `<tabColor rgb="FF${tabHex}"/>` : ''
  const fitChart = context.renderChartPng && fitsChartPage(sheet, maxCol)
  const page = fitChart ? '<pageSetUpPr fitToPage="1"/>' : ''
  if (tab || sheet.filter || page) xml += `<sheetPr${sheet.filter && sheet.filter.columns.length ? ' filterMode="1"' : ''}>${tab}${page}</sheetPr>`
  xml += `<dimension ref="${dimension}"/>`
  xml += `<sheetViews>${sheetView}</sheetViews>`
  xml += `<sheetFormatPr defaultRowHeight="${points(sheet.defaultRowHeight)}" customHeight="1" defaultColWidth="${columnWidth(sheet.defaultColWidth)}"${maxRowLevel ? ` outlineLevelRow="${maxRowLevel}"` : ''}${maxColLevel ? ` outlineLevelCol="${maxColLevel}"` : ''}/>`
  if (colsXml.length) xml += `<cols>${colsXml.join('')}</cols>`
  xml += rowsXml.length ? `<sheetData>${rowsXml.join('')}</sheetData>` : '<sheetData/>'
  xml += protectionXml(sheet)
  if (sheet.filter) xml += filterXml(sheet.filter, styles)
  if (sheet.sort && sheet.sort.keys.length) xml += sortXml(sheet.sort)
  if (sheet.merges.length) xml += `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((range) => `<mergeCell ref="${rangeRef(range)}"/>`).join('')}</mergeCells>`
  xml += conditionalFormatsXml(sheet, styles)
  xml += validationsXml(sheet)
  const links = sheet.cells.filter((cell) => cell.link && (cell.link.url || cell.link.location))
  const linkXml = links.flatMap((cell) => {
    const link = cell.link!
    const inner = link.url?.startsWith('#') ? link.url.slice(1) : undefined
    const target = link.url && !inner ? hyperlinkTarget(link.url) : null
    const location = link.location ?? inner
    if (!target && !location) return []
    const rid = target ? rels.add(REL_TYPES.hyperlink, target, true) : undefined
    return [`<hyperlink ref="${ref(cell.row, cell.col)}"${rid ? ` r:id="${rid}"` : ''}${attr('location', location)}${attr('tooltip', link.tooltip?.slice(0, 255))}${attr('display', undefined)}/>`]
  })
  if (linkXml.length) xml += `<hyperlinks>${linkXml.join('')}</hyperlinks>`
  xml += '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>'

  if (fitChart) xml += '<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>'
  const drawingRid = await writeDrawing(sheet, rels, context)
  if (drawingRid) xml += `<drawing r:id="${drawingRid}"/>`
  const legacyRid = writeComments(sheet, index, rels, context)
  if (legacyRid) xml += `<legacyDrawing r:id="${legacyRid}"/>`
  xml += '</worksheet>'
  return { sheet: xml, rels }
}

function sheetViewXml(sheet: SheetSnapshot, active: boolean): string {
  const safeZoom = typeof sheet.zoom === 'number' && Number.isFinite(sheet.zoom) ? Math.max(10, Math.min(400, Math.round(sheet.zoom))) : 100
  const zoom = safeZoom !== 100 ? ` zoomScale="${safeZoom}" zoomScaleNormal="${safeZoom}"` : ''
  const head = `<sheetView${active ? ' tabSelected="1"' : ''}${sheet.showGridlines ? '' : ' showGridLines="0"'}${sheet.rightToLeft ? ' rightToLeft="1"' : ''}${zoom} workbookViewId="0">`
  const rows = Math.min(sheet.frozenRows, MAX_ROWS - 1)
  const cols = Math.min(sheet.frozenCols, MAX_COLUMNS - 1)
  if (!rows && !cols) return `${head}<selection activeCell="A1" sqref="A1"/></sheetView>`
  const pane = rows && cols ? 'bottomRight' : rows ? 'bottomLeft' : 'topRight'
  const topLeft = ref(rows, cols)
  return `${head}<pane${cols ? ` xSplit="${cols}"` : ''}${rows ? ` ySplit="${rows}"` : ''} topLeftCell="${topLeft}" activePane="${pane}" state="frozen"/><selection pane="${pane}" activeCell="${topLeft}" sqref="${topLeft}"/></sheetView>`
}

const PERMISSIONS = ['formatCells', 'formatColumns', 'formatRows', 'insertColumns', 'insertRows', 'insertHyperlinks', 'deleteColumns', 'deleteRows', 'sort', 'autoFilter', 'pivotTables'] as const

function protectionXml(sheet: SheetSnapshot): string {
  const protection = sheet.protection
  if (!protection) return ''
  const allow = protection.allow ?? {}
  let xml = `<sheetProtection${passwordAttrs(protection.password)} sheet="1"`
  // Attributes name what is protected; objects and scenarios are protected only when said so.
  xml += allow.objects ? '' : ' objects="1"'
  xml += allow.scenarios ? '' : ' scenarios="1"'
  for (const permission of PERMISSIONS) if (allow[permission]) xml += ` ${permission}="0"`
  if (allow.selectLockedCells === false) xml += ' selectLockedCells="1"'
  if (allow.selectUnlockedCells === false) xml += ' selectUnlockedCells="1"'
  xml += '/>'
  if (protection.ranges?.length) {
    xml += `<protectedRanges>${protection.ranges.map((entry) => `<protectedRange${passwordAttrs(entry.password)} sqref="${rangeRef(entry.range)}" name="${escapeXmlAttribute(entry.name || 'Range')}"/>`).join('')}</protectedRanges>`
  }
  return xml
}

const CUSTOM_FILTER_OPERATORS = new Set(['equal', 'notEqual', 'greaterThan', 'greaterThanOrEqual', 'lessThan', 'lessThanOrEqual'])

function customFilterXml(condition: { operator: string; value: string }): string {
  const value = condition.value
  switch (condition.operator) {
    case 'contains': return `<customFilter val="*${escapeXmlAttribute(value)}*"/>`
    case 'notContains': return `<customFilter operator="notEqual" val="*${escapeXmlAttribute(value)}*"/>`
    case 'beginsWith': return `<customFilter val="${escapeXmlAttribute(value)}*"/>`
    case 'endsWith': return `<customFilter val="*${escapeXmlAttribute(value)}"/>`
    case 'equal': return `<customFilter val="${escapeXmlAttribute(value)}"/>`
    case 'between':
    case 'notBetween':
      return `<customFilter val="${escapeXmlAttribute(value)}"/>`
    default:
      return CUSTOM_FILTER_OPERATORS.has(condition.operator)
        ? `<customFilter operator="${escapeXmlAttribute(condition.operator)}" val="${escapeXmlAttribute(value)}"/>`
        : `<customFilter val="${escapeXmlAttribute(value)}"/>`
  }
}

function filterColumnXml(criteria: FilterCriteria & { col: number }, start: number, styles: StyleTable): string {
  let inner = ''
  if (criteria.values || criteria.blanks) {
    inner = `<filters${criteria.blanks ? ' blank="1"' : ''}>${(criteria.values ?? []).map((value) => `<filter val="${escapeXmlAttribute(value)}"/>`).join('')}</filters>`
  } else if (criteria.conditions?.length) {
    inner = `<customFilters${criteria.and ? ' and="1"' : ''}>${criteria.conditions.slice(0, 2).map(customFilterXml).join('')}</customFilters>`
  } else if (criteria.top) {
    const count = typeof criteria.top.count === 'number' && Number.isFinite(criteria.top.count) ? Math.max(1, criteria.top.count) : 10
    inner = `<top10${criteria.top.bottom ? ' top="0"' : ''}${criteria.top.percent ? ' percent="1"' : ''} val="${count}"/>`
  } else if (criteria.dynamic) {
    inner = `<dynamicFilter type="${escapeXmlAttribute(criteria.dynamic)}"/>`
  } else if (criteria.color) {
    const dxf = styles.dxf(criteria.color.font ? { font: { color: criteria.color.color } } : { fill: { color: criteria.color.color } })
    inner = `<colorFilter dxfId="${dxf}"${criteria.color.font ? ' cellColor="0"' : ''}/>`
  }
  return inner ? `<filterColumn colId="${Math.max(0, Math.trunc(criteria.col - start))}">${inner}</filterColumn>` : ''
}

function filterXml(filter: NonNullable<SheetSnapshot['filter']>, styles: StyleTable): string {
  const columns = filter.columns
    .filter((column) => column.col >= filter.range.startColumn && column.col <= filter.range.endColumn)
    .map((column) => filterColumnXml(column, filter.range.startColumn, styles))
    .join('')
  return `<autoFilter ref="${rangeRef(filter.range)}"${columns ? `>${columns}</autoFilter>` : '/>'}`
}

function sortXml(sort: NonNullable<SheetSnapshot['sort']>): string {
  const range = sort.range
  const conditions = sort.keys
    .filter((key) => key.col >= range.startColumn && key.col <= range.endColumn)
    .map((key) => `<sortCondition${key.descending ? ' descending="1"' : ''} ref="${rangeRef({ startRow: range.startRow, endRow: range.endRow, startColumn: key.col, endColumn: key.col })}"/>`)
  return conditions.length ? `<sortState ref="${rangeRef(range)}"${sort.caseSensitive ? ' caseSensitive="1"' : ''}>${conditions.join('')}</sortState>` : ''
}

const BASE_ICON_SETS = new Set(['3Arrows', '3ArrowsGray', '3Flags', '3TrafficLights1', '3TrafficLights2', '3Signs', '3Symbols', '3Symbols2', '4Arrows', '4ArrowsGray', '4RedToBlack', '4Rating', '4TrafficLights', '5Arrows', '5ArrowsGray', '5Rating', '5Quarters'])
const CFVO_TYPES = new Set<Cfvo['type']>(['min', 'max', 'num', 'percent', 'percentile', 'formula', 'autoMin', 'autoMax'])
const COMPARISON_OPERATORS = new Set(['between', 'notBetween', 'equal', 'notEqual', 'greaterThan', 'lessThan', 'greaterThanOrEqual', 'lessThanOrEqual'])
const TIME_PERIODS = new Set(['today', 'yesterday', 'tomorrow', 'last7Days', 'thisWeek', 'lastWeek', 'nextWeek', 'thisMonth', 'lastMonth', 'nextMonth'])
const VALIDATION_TYPES = new Set(['none', 'list', 'whole', 'decimal', 'date', 'time', 'textLength', 'custom'])
const ERROR_STYLES = new Set(['stop', 'warning', 'information'])

function cfvoXml(cfvo: Cfvo): string {
  const safeRaw = CFVO_TYPES.has(cfvo.type) ? cfvo.type : 'num'
  const needsValue = safeRaw === 'num' || safeRaw === 'percent' || safeRaw === 'percentile' || safeRaw === 'formula'
  const type = safeRaw === 'autoMin' ? 'min' : safeRaw === 'autoMax' ? 'max' : safeRaw
  const value = needsValue ? (safeRaw === 'formula' ? formulaToFile(cfvo.value ?? '0') : cfvo.value ?? '0') : undefined
  return `<cfvo type="${escapeXmlAttribute(type)}"${attr('val', value)}${cfvo.gte === false ? ' gte="0"' : ''}/>`
}

const quoteFormulaText = (text: string) => `"${text.replace(/"/g, '""')}"`

function timePeriodFormula(period: string, cell: string): string {
  switch (period) {
    case 'today': return `FLOOR(${cell},1)=TODAY()`
    case 'yesterday': return `FLOOR(${cell},1)=TODAY()-1`
    case 'tomorrow': return `FLOOR(${cell},1)=TODAY()+1`
    case 'last7Days': return `AND(TODAY()-FLOOR(${cell},1)<=6,FLOOR(${cell},1)<=TODAY())`
    case 'thisWeek': return `AND(TODAY()-ROUNDDOWN(${cell},0)<=WEEKDAY(TODAY())-1,ROUNDDOWN(${cell},0)-TODAY()<=7-WEEKDAY(TODAY()))`
    case 'lastWeek': return `AND(TODAY()-ROUNDDOWN(${cell},0)>=(WEEKDAY(TODAY())),TODAY()-ROUNDDOWN(${cell},0)<(WEEKDAY(TODAY())+7))`
    case 'nextWeek': return `AND(ROUNDDOWN(${cell},0)-TODAY()>(7-WEEKDAY(TODAY())),ROUNDDOWN(${cell},0)-TODAY()<(15-WEEKDAY(TODAY())))`
    case 'thisMonth': return `AND(MONTH(${cell})=MONTH(TODAY()),YEAR(${cell})=YEAR(TODAY()))`
    case 'lastMonth': return `AND(MONTH(${cell})=MONTH(EDATE(TODAY(),0-1)),YEAR(${cell})=YEAR(EDATE(TODAY(),0-1)))`
    default: return `AND(MONTH(${cell})=MONTH(EDATE(TODAY(),0+1)),YEAR(${cell})=YEAR(EDATE(TODAY(),0+1)))`
  }
}

function ruleXml(rule: ConditionalRule, priority: number, stopIfTrue: boolean, anchor: string, styles: StyleTable): string {
  const head = (type: string, extra = '', dxf = true) => `<cfRule type="${escapeXmlAttribute(type)}"${dxf && 'style' in rule ? ` dxfId="${styles.dxf(rule.style)}"` : ''} priority="${priority}"${stopIfTrue ? ' stopIfTrue="1"' : ''}${extra}>`
  const formula = (text: string) => `<formula>${escapeXmlText(formulaToFile(text))}</formula>`
  switch (rule.type) {
    case 'cellIs': {
      if (!COMPARISON_OPERATORS.has(rule.operator)) return ''
      const formulas = rule.formulas.slice(0, rule.operator === 'between' || rule.operator === 'notBetween' ? 2 : 1)
      if (!formulas.length) return ''
      return `${head('cellIs', attr('operator', rule.operator))}${formulas.map(formula).join('')}</cfRule>`
    }
    case 'expression':
      return `${head('expression')}${formula(rule.formula)}</cfRule>`
    case 'text': {
      const text = quoteFormulaText(rule.text)
      const types = { contains: 'containsText', notContains: 'notContainsText', beginsWith: 'beginsWith', endsWith: 'endsWith' } as const
      const operators = { contains: 'containsText', notContains: 'notContains', beginsWith: 'beginsWith', endsWith: 'endsWith' } as const
      const expressions = {
        contains: `NOT(ISERROR(SEARCH(${text},${anchor})))`,
        notContains: `ISERROR(SEARCH(${text},${anchor}))`,
        beginsWith: `LEFT(${anchor},LEN(${text}))=${text}`,
        endsWith: `RIGHT(${anchor},LEN(${text}))=${text}`,
      }
      if (!(rule.operator in types)) return ''
      return `${head(types[rule.operator], `${attr('operator', operators[rule.operator])}${attr('text', rule.text)}`)}<formula>${escapeXmlText(expressions[rule.operator])}</formula></cfRule>`
    }
    case 'blanks': return `${head('containsBlanks')}<formula>${escapeXmlText(`LEN(TRIM(${anchor}))=0`)}</formula></cfRule>`
    case 'noBlanks': return `${head('notContainsBlanks')}<formula>${escapeXmlText(`LEN(TRIM(${anchor}))>0`)}</formula></cfRule>`
    case 'errors': return `${head('containsErrors')}<formula>ISERROR(${anchor})</formula></cfRule>`
    case 'noErrors': return `${head('notContainsErrors')}<formula>NOT(ISERROR(${anchor}))</formula></cfRule>`
    case 'duplicates': return `${head('duplicateValues')}</cfRule>`
    case 'unique': return `${head('uniqueValues')}</cfRule>`
    case 'top10': {
      const rank = typeof rule.rank === 'number' && Number.isFinite(rule.rank) ? Math.max(1, Math.min(1000, Math.round(rule.rank))) : 10
      return `${head('top10', `${rule.percent ? ' percent="1"' : ''}${rule.bottom ? ' bottom="1"' : ''} rank="${rank}"`)}</cfRule>`
    }
    case 'aboveAverage': {
      const stdDev = typeof rule.stdDev === 'number' && Number.isFinite(rule.stdDev) && rule.stdDev > 0 ? Math.trunc(rule.stdDev) : undefined
      return `${head('aboveAverage', `${rule.below ? ' aboveAverage="0"' : ''}${rule.equal ? ' equalAverage="1"' : ''}${stdDev ? ` stdDev="${stdDev}"` : ''}`)}</cfRule>`
    }
    case 'timePeriod':
      if (!TIME_PERIODS.has(rule.period)) return ''
      return `${head('timePeriod', attr('timePeriod', rule.period))}<formula>${escapeXmlText(timePeriodFormula(rule.period, anchor))}</formula></cfRule>`
    case 'colorScale': {
      const points = rule.points.slice(0, 3)
      if (points.length < 2) return ''
      return `${head('colorScale', '', false)}<colorScale>${points.map(cfvoXml).join('')}${points.map((point) => `<color rgb="${argb(point.color)}"/>`).join('')}</colorScale></cfRule>`
    }
    case 'dataBar':
      return `${head('dataBar', '', false)}<dataBar${rule.showValue === false ? ' showValue="0"' : ''}>${cfvoXml(rule.min)}${cfvoXml(rule.max)}<color rgb="${argb(rule.color)}"/></dataBar></cfRule>`
    case 'iconSet': {
      const set = BASE_ICON_SETS.has(rule.iconSet) ? rule.iconSet : '3TrafficLights1'
      const count = Number(set[0])
      const thresholds = rule.thresholds.length === count ? rule.thresholds : Array.from({ length: count }, (_, i) => ({ type: 'percent' as const, value: String(Math.round((i * 100) / count)) }))
      return `${head('iconSet', '', false)}<iconSet iconSet="${escapeXmlAttribute(set)}"${rule.reverse ? ' reverse="1"' : ''}${rule.showValue === false ? ' showValue="0"' : ''}>${thresholds.map(cfvoXml).join('')}</iconSet></cfRule>`
    }
  }
}

function conditionalFormatsXml(sheet: SheetSnapshot, styles: StyleTable): string {
  const formats = [...sheet.conditionalFormats].sort((a, b) => a.priority - b.priority)
  return formats.map((format, index) => {
    const ranges = format.ranges.map(clampRange)
    if (!ranges.length) return ''
    const anchor = ref(ranges[0]!.startRow, ranges[0]!.startColumn)
    const rule = ruleXml(format.rule, index + 1, format.stopIfTrue === true, anchor, styles)
    return rule ? `<conditionalFormatting sqref="${sqref(ranges)}">${rule}</conditionalFormatting>` : ''
  }).join('')
}

function listLiteral(values: string[]): string {
  let text = ''
  for (const value of values) {
    const next = text ? `${text},${value.replace(/,/g, ' ')}` : value.replace(/,/g, ' ')
    if (next.length > MAX_LIST_VALIDATION - 2) break
    text = next
  }
  return `"${text.replace(/"/g, '""')}"`
}

function validationXml(validation: Omit<DataValidation, 'ranges'> & { ranges: CellRange[] }): string {
  let type: string = validation.type
  let formula1 = validation.formula1 !== undefined ? formulaToFile(validation.formula1) : undefined
  let formula2 = validation.formula2 !== undefined ? formulaToFile(validation.formula2) : undefined
  if (type === 'list') {
    if (validation.values?.length) formula1 = listLiteral(validation.values)
    formula2 = undefined
  } else if (type === 'checkbox') {
    type = 'list'
    formula1 = listLiteral([scalarText(validation.checked ?? true), scalarText(validation.unchecked ?? false)])
    formula2 = undefined
  } else if (type === 'any') {
    type = 'none'
  }
  if (!VALIDATION_TYPES.has(type)) return ''
  if ((type !== 'none') && formula1 === undefined) return ''
  const rawOperator = type === 'list' || type === 'custom' || type === 'none' ? undefined : validation.operator ?? 'between'
  const operator = rawOperator && COMPARISON_OPERATORS.has(rawOperator) ? rawOperator : (type === 'list' || type === 'custom' || type === 'none' ? undefined : 'between')
  if ((operator === 'between' || operator === 'notBetween') && formula2 === undefined) return ''
  const errorStyle = validation.errorStyle && ERROR_STYLES.has(validation.errorStyle) && validation.errorStyle !== 'stop' ? validation.errorStyle : undefined
  return `<dataValidation${type === 'none' ? '' : attr('type', type)}`
    + attr('errorStyle', errorStyle)
    + attr('operator', operator && operator !== 'between' ? operator : undefined)
    + (validation.allowBlank ? ' allowBlank="1"' : '')
    + (type === 'list' && validation.showDropdown === false ? ' showDropDown="1"' : '')
    + (validation.showPrompt ? ' showInputMessage="1"' : '')
    + (validation.showError ? ' showErrorMessage="1"' : '')
    + attr('errorTitle', validation.errorTitle?.slice(0, 32))
    + attr('error', validation.error?.slice(0, 255))
    + attr('promptTitle', validation.promptTitle?.slice(0, 32))
    + attr('prompt', validation.prompt?.slice(0, 255))
    + ` sqref="${sqref(validation.ranges.map(clampRange))}">`
    + (formula1 !== undefined ? `<formula1>${escapeXmlText(formula1)}</formula1>` : '')
    + (formula2 !== undefined && operator && (operator === 'between' || operator === 'notBetween') ? `<formula2>${escapeXmlText(formula2)}</formula2>` : '')
    + '</dataValidation>'
}

function validationsXml(sheet: SheetSnapshot): string {
  const first = (ranges: CellRange[]) => ranges[0] ?? { startRow: 0, startColumn: 0 }
  const ordered = [...sheet.validations].sort((a, b) => first(a.ranges).startRow - first(b.ranges).startRow || first(a.ranges).startColumn - first(b.ranges).startColumn)
  const items = ordered.map(validationXml).filter(Boolean)
  return items.length ? `<dataValidations count="${items.length}">${items.join('')}</dataValidations>` : ''
}

// Drawings --------------------------------------------------------------------------------------

/** Pixel offsets of rows and columns, for sizes Excel wants in transforms. */
function sheetGeometry(sheet: SheetSnapshot) {
  const rows = new Map(sheet.rows.map((meta) => [meta.index, meta.hidden ? 0 : meta.size ?? sheet.defaultRowHeight]))
  const cols = new Map(sheet.cols.map((meta) => [meta.index, meta.hidden ? 0 : meta.size ?? sheet.defaultColWidth]))
  const span = (sizes: Map<number, number>, fallback: number, from: number, to: number) => {
    let total = 0
    for (let i = from; i < to; i++) total += sizes.get(i) ?? fallback
    return total
  }
  return {
    x: (col: number, dx: number) => span(cols, sheet.defaultColWidth, 0, col) + dx,
    y: (row: number, dy: number) => span(rows, sheet.defaultRowHeight, 0, row) + dy,
    width: (col: number) => cols.get(col) ?? sheet.defaultColWidth,
    height: (row: number) => rows.get(row) ?? sheet.defaultRowHeight,
  }
}

/** Avoid slicing a chart across pages. A landscape page has about 920 printable CSS pixels.
 * Keep normal pagination for wide sheets that would shrink the text below two-thirds size. */
function fitsChartPage(sheet: SheetSnapshot, maxCol: number): boolean {
  if (!sheet.drawings.some((drawing) => drawing.kind === 'chart' && !drawing.hidden)) return false
  const geometry = sheetGeometry(sheet)
  const limit = 1380
  if (geometry.x(maxCol + 1, 0) > limit) return false
  return sheet.drawings.every(({ anchor }) => {
    if (anchor.type === 'twoCell' && anchor.to) return geometry.x(anchor.to.col, anchor.to.dx) <= limit
    const x = anchor.type === 'absolute' ? anchor.x ?? 0 : geometry.x(anchor.from.col, anchor.from.dx)
    return x + (anchor.width ?? 0) <= limit
  })
}

const emu = (px: number) => Number.isFinite(px) ? Math.max(0, Math.round(px * 9525)) : 0

function drawingSize(anchor: SnapshotDrawing['anchor'], geometry: ReturnType<typeof sheetGeometry>) {
  const to = anchor.to
  if (anchor.type !== 'twoCell' || !to) return { width: anchor.width ?? 0, height: anchor.height ?? 0 }
  const width = Math.max(0, geometry.x(to.col, to.dx) - geometry.x(anchor.from.col, anchor.from.dx))
  const height = Math.max(0, geometry.y(to.row, to.dy) - geometry.y(anchor.from.row, anchor.from.dy))
  return { width, height }
}

function anchorXml(anchor: SnapshotDrawing['anchor'], { width, height }: ReturnType<typeof drawingSize>, body: string): string {
  const marker = (tag: string, point: { row: number; col: number; dx: number; dy: number }) =>
    `<xdr:${tag}><xdr:col>${Math.min(point.col, MAX_COLUMNS - 1)}</xdr:col><xdr:colOff>${emu(point.dx)}</xdr:colOff><xdr:row>${Math.min(point.row, MAX_ROWS - 1)}</xdr:row><xdr:rowOff>${emu(point.dy)}</xdr:rowOff></xdr:${tag}>`
  if (anchor.type === 'absolute') {
    return `<xdr:absoluteAnchor><xdr:pos x="${emu(anchor.x ?? 0)}" y="${emu(anchor.y ?? 0)}"/><xdr:ext cx="${emu(width)}" cy="${emu(height)}"/>${body}<xdr:clientData/></xdr:absoluteAnchor>`
  }
  if (anchor.type === 'oneCell' || !anchor.to) {
    return `<xdr:oneCellAnchor>${marker('from', anchor.from)}<xdr:ext cx="${emu(width)}" cy="${emu(height)}"/>${body}<xdr:clientData/></xdr:oneCellAnchor>`
  }
  const to = anchor.to
  return `<xdr:twoCellAnchor>${marker('from', anchor.from)}${marker('to', to)}${body}<xdr:clientData/></xdr:twoCellAnchor>`
}

async function writeDrawing(sheet: SheetSnapshot, sheetRels: Rels, context: ExportContext): Promise<string | null> {
  if (!sheet.drawings.length) return null
  const { pkg } = context
  const number = ++context.counters.drawing
  const path = `xl/drawings/drawing${number}.xml`
  const rels = new Rels()
  const geometry = sheetGeometry(sheet)
  const anchors: string[] = []
  let shapeId = 1
  for (const drawing of [...sheet.drawings].sort((a, b) => a.z - b.z)) {
    shapeId++
    const name = escapeXmlAttribute(drawing.name ?? (drawing.kind === 'image' ? `Picture ${shapeId - 1}` : `Chart ${shapeId - 1}`))
    const nv = `<xdr:cNvPr id="${shapeId}" name="${name}"${attr('descr', drawing.alt)}${drawing.hidden ? ' hidden="1"' : ''}/>`
    const size = drawingSize(drawing.anchor, geometry)
    if (drawing.kind === 'image' || context.renderChartPng) {
      let target: string | null
      if (drawing.kind === 'image') {
        target = await mediaPart(drawing.image.sha256, drawing.image.mimeType, context)
      } else {
        // A saved chart part may still cache old values. Rebuild it from the current cells.
        const xml = writeChart(drawing.chart, (context.chartDataLookup ??= chartLookup(context)))
        const png = await context.renderChartPng!(xml, size.width, size.height)
        target = addMediaPart(png, 'image/png', context)
      }
      if (!target) continue
      const rid = rels.add(REL_TYPES.image, `../media/${target}`)
      const crop = drawing.kind === 'image' ? drawing.image.crop : undefined
      const srcRect = crop ? `<a:srcRect${['l', 't', 'r', 'b'].map((side, i) => {
        const value = Math.round([crop.left, crop.top, crop.right, crop.bottom][i]! * 100_000)
        return value ? ` ${side}="${value}"` : ''
      }).join('')}/>` : ''
      anchors.push(anchorXml(drawing.anchor, size, `<xdr:pic><xdr:nvPicPr>${nv}<xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>`
        + `<xdr:blipFill><a:blip r:embed="${rid}"/>${srcRect}<a:stretch><a:fillRect/></a:stretch></xdr:blipFill>`
        + `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(size.width)}" cy="${emu(size.height)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>`))
    } else {
      const chartNumber = ++context.counters.chart
      const chartPath = `xl/charts/chart${chartNumber}.xml`
      const chartRels = new Rels()
      let chartXml: string | Uint8Array | null = null
      const original = drawing.original
      if (original && original.specHash === chartSpecHash(drawing.chart)) {
        const rawChart = await context.readAsset(original.part)
        if (rawChart && isSafeXmlPart(rawChart)) {
          chartXml = rawChart
          for (const [kind, sha] of [['style', original.style], ['colors', original.colors]] as const) {
            if (!sha) continue
            const bytes = await context.readAsset(sha)
            if (!bytes || !isSafeXmlPart(bytes)) continue
            const partPath = `xl/charts/${kind}${chartNumber}.xml`
            pkg.part(partPath, bytes, kind === 'style' ? MAIN_TYPES.chartStyle : MAIN_TYPES.chartColors)
            chartRels.add(kind === 'style' ? CHART_STYLE_REL : CHART_COLORS_REL, `${kind}${chartNumber}.xml`)
          }
        }
      }
      chartXml ??= writeChart(drawing.chart, (context.chartDataLookup ??= chartLookup(context)))
      pkg.part(chartPath, chartXml, MAIN_TYPES.chart)
      if (chartRels.size) pkg.part(`xl/charts/_rels/chart${chartNumber}.xml.rels`, chartRels.toXml())
      const rid = rels.add(REL_TYPES.chart, `../charts/chart${chartNumber}.xml`)
      anchors.push(anchorXml(drawing.anchor, size, `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr>${nv}<xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>`
        + `<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(size.width)}" cy="${emu(size.height)}"/></xdr:xfrm>`
        + `<a:graphic><a:graphicData uri="${C_NS}"><c:chart xmlns:c="${C_NS}" r:id="${rid}"/></a:graphicData></a:graphic></xdr:graphicFrame>`))
    }
  }
  if (!anchors.length) return null
  pkg.part(path, `${XML_DECLARATION}<xdr:wsDr xmlns:xdr="${XDR_NS}" xmlns:a="${A_NS}" xmlns:r="${NS.relationships}">${anchors.join('')}</xdr:wsDr>`, MAIN_TYPES.drawing)
  if (rels.size) pkg.part(`xl/drawings/_rels/drawing${number}.xml.rels`, rels.toXml())
  return sheetRels.add(REL_TYPES.drawing, `../drawings/drawing${number}.xml`)
}

/** Writes an image asset once under `xl/media/`; returns its file name, or null when the asset is missing. */
async function mediaPart(sha256: string, mimeType: string, context: ExportContext): Promise<string | null> {
  const existing = context.media.get(sha256)
  if (existing) return existing
  const bytes = await context.readAsset(sha256)
  if (!bytes) return null
  const name = addMediaPart(bytes, mimeType, context)
  context.media.set(sha256, name)
  return name
}

function addMediaPart(bytes: Uint8Array, mimeType: string, context: ExportContext): string {
  const extension = IMAGE_EXTENSIONS[mimeType] ?? 'png'
  const name = `image${++context.counters.image}.${extension}`
  context.pkg.part(`xl/media/${name}`, bytes, undefined, false)
  context.pkg.defaultType(extension, mimeType)
  return name
}

/** Cached values for chart references, from the snapshot and computed values. */
function chartLookup(context: ExportContext): ChartDataLookup {
  const { snapshot } = context
  const sheetCells = new Map<string, Map<string, SnapshotCell>>()
  const cellsFor = (sheet: SheetSnapshot) => {
    let map = sheetCells.get(sheet.id)
    if (!map) {
      map = new Map(sheet.cells.map((cell) => [positionKey(cell.row, cell.col), cell]))
      sheetCells.set(sheet.id, map)
    }
    return map
  }
  return (text: string): ChartData | null => {
    const reference = parseRangeReference(text.replace(/\$/g, ''))
    if (!reference) return null
    const sheet = reference.sheet ? snapshot.sheets.find((item) => item.name.toLowerCase() === reference.sheet!.toLowerCase()) : snapshot.sheets[0]
    if (!sheet) return null
    const range = reference.range
    const count = (range.endRow - range.startRow + 1) * (range.endColumn - range.startColumn + 1)
    if (count > 10_000 || count <= 0) return null
    const cells = cellsFor(sheet)
    const values = context.values?.get(sheet.id)
    const out: Array<string | number | null> = []
    let numeric = true
    for (let row = range.startRow; row <= range.endRow; row++) {
      for (let col = range.startColumn; col <= range.endColumn; col++) {
        const key = positionKey(row, col)
        const content = cells.get(key)?.content
        const value = content?.f !== undefined || !content ? values?.get(key)?.v ?? null : content.v ?? null
        if (typeof value === 'string') numeric = false
        out.push(typeof value === 'boolean' ? (value ? 1 : 0) : value)
      }
    }
    return { values: out, numeric }
  }
}

// Comments --------------------------------------------------------------------------------------

function writeComments(sheet: SheetSnapshot, index: number, sheetRels: Rels, context: ExportContext): string | null {
  const notes: NoteWrite[] = sheet.cells.flatMap((cell) => cell.note?.text ? [{ row: cell.row, col: cell.col, note: cell.note }] : [])
  const threads = sheet.threads.filter((thread) => thread.messages.length).sort((a, b) => a.row - b.row || a.col - b.col)
  if (!notes.length && !threads.length) return null
  const { pkg } = context
  const threadIds = new Map<string, string>()
  const messageIds = new Map<string, string>()
  for (const thread of threads) {
    for (const message of thread.messages) messageIds.set(message.id, guidFor(`${sheet.id}:${message.id}`))
    threadIds.set(thread.id, messageIds.get(thread.messages[0]!.id)!)
    for (const message of thread.messages) if (!context.persons.has(message.author)) context.persons.set(message.author, guidFor(`person:${message.author}`))
  }
  const number = ++context.counters.comments
  const legacy = writeLegacyComments(notes, threads, threadIds, index + 1)
  pkg.part(`xl/comments${number}.xml`, legacy.comments, MAIN_TYPES.comments)
  pkg.part(`xl/drawings/vmlDrawing${number}.vml`, legacy.vml)
  pkg.defaultType('vml', MAIN_TYPES.vml)
  sheetRels.add(REL_TYPES.comments, `../comments${number}.xml`)
  if (threads.length) {
    const threadNumber = ++context.counters.threads
    pkg.part(`xl/threadedComments/threadedComment${threadNumber}.xml`, writeThreadedComments(threads, messageIds, context.persons), MAIN_TYPES.threadedComments)
    sheetRels.add(THREADED_COMMENT_REL, `../threadedComments/threadedComment${threadNumber}.xml`)
  }
  return sheetRels.add(VML_DRAWING_REL, `../drawings/vmlDrawing${number}.vml`)
}
