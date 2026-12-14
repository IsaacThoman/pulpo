/**
 * Reading `.xlsx` (and `.xlsm`/`.xltx`/`.xltm`) packages into a `WorkbookSnapshot`, the plain
 * description `buildWorkbook` turns into the live model.
 */
import { CONTENT_TYPES_PART, contentTypeOf, isRelationshipType, parseContentTypes, readRelationships, relationshipTypeName, resolveRelationshipTarget, type Relationship } from '../../ooxml/opc.js'
import { identifyOfficePackage } from '../../ooxml/package.js'
import { readZip, sniffContainer, ZipError, type ZipLimits, type ZipReader } from '../../ooxml/zip.js'
import { formatRange, MAX_COLUMNS, parseRange, quoteSheetName, sanitizeExternalUrl, uniqueSheetName, type CellRange } from '../address.js'
import { sha256Hex } from '../hash.js'
import type { SheetSnapshot, SnapshotCell, WorkbookSnapshot } from '../snapshot.js'
import type { CalcSettings, CellStyle, DefinedName, SheetState, WorkbookProtection } from '../types.js'
import { DEFAULT_COLOR_CONTEXT, readTheme, type ColorContext, type Theme } from './colors.js'
import { PERSON_REL, readNotes, readPersons, readThreads, THREADED_COMMENT_REL } from './comments.js'
import { formulaFromFile, hasExternalReference, parseStructuredSpecifier, replaceStructuredReferences } from './formula-text.js'
import { ImportIssues, type ImportIssue } from './issues.js'
import { readDrawingPart, type AssetSink } from './read-drawing.js'
import { readPassword, readStringItem, readWorksheet, type SharedString, type SheetReadBudget } from './read-sheet.js'
import { readStyles } from './styles.js'
import { boolAttr, child, children, descendants, numAttr, parseXmlTree, XmlScanner, type XNode } from './xml.js'

export type XlsxReadErrorCode = 'unreadable' | 'encrypted' | 'not_spreadsheet' | 'too_large'

export interface XlsxReadLimits {
  /** Maximum uncompressed bytes across the archive (default 128 MB). */
  maxTotalBytes?: number
  /** Maximum uncompressed bytes for a single zip entry (default 64 MB). */
  maxEntryBytes?: number
  /** Maximum entries in the zip archive (default 10,000). */
  maxEntries?: number
  /** Maximum compression ratio for large entries (default 250). */
  maxCompressionRatio?: number
  /** Maximum worksheets in one workbook (default 256). */
  maxSheets?: number
  /** Maximum populated cells across the workbook (default 500,000). */
  maxCells?: number
  /** Maximum hyperlink cell assignments across the workbook (default 50,000). */
  maxHyperlinkCells?: number
  /** Maximum merged ranges across the workbook (default 50,000). */
  maxMerges?: number
  /** Maximum rows per worksheet (default 200,000). */
  maxRows?: number
  /** Maximum columns per worksheet (default 2,000). */
  maxColumns?: number
  /** Maximum total Yjs axis IDs (`sum(rowCount + colCount)`) across the workbook (default 250,000). */
  maxTotalAxisIds?: number
}

export const DEFAULT_XLSX_LIMITS: Readonly<Required<XlsxReadLimits>> = Object.freeze({
  maxTotalBytes: 128 * 1024 * 1024,
  maxEntryBytes: 64 * 1024 * 1024,
  maxEntries: 10_000,
  maxCompressionRatio: 250,
  maxSheets: 256,
  maxCells: 500_000,
  maxHyperlinkCells: 50_000,
  maxMerges: 50_000,
  maxRows: 200_000,
  maxColumns: 2_000,
  maxTotalAxisIds: 250_000,
})

export interface XlsxReadOptions {
  limits?: XlsxReadLimits
  /** Dry-run preview: skip hashing and retaining binary asset buffers. */
  skipAssets?: boolean
}

export class XlsxReadError extends Error {
  constructor(readonly code: XlsxReadErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'XlsxReadError'
  }
}

export interface XlsxAsset {
  sha256: string
  mimeType: string
  bytes: Uint8Array
  width?: number
  height?: number
}

export interface XlsxReadStats {
  sheets: number
  cells: number
  formulas: number
  charts: number
  images: number
  notes: number
  comments: number
}

export interface XlsxReadResult {
  snapshot: WorkbookSnapshot
  assets: XlsxAsset[]
  warnings: ImportIssue[]
  unsupported: ImportIssue[]
  stats: XlsxReadStats
  /** The package was macro-enabled (`.xlsm`) or a template (`.xltx`). */
  macroEnabled: boolean
  template: boolean
}

const SHEET_METADATA_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/sheetMetadata'
const PIVOT_TABLE_REL = 'pivotTable'

interface TableInfo {
  name: string
  sheet: string
  range: CellRange
  headerRows: number
  totalsRows: number
  columns: string[]
}

/** Opens a package, mapping container problems to `XlsxReadError`s. */
/** A link target as people read it: percent escapes decoded where that is unambiguous. */
function readableUrl(target: string): string {
  try {
    return decodeURI(target)
  } catch {
    return target
  }
}

const ZIP_TOO_LARGE_CODES = new Set(['zip_too_large', 'zip_ratio', 'zip_too_many_entries'])

function openPackage(bytes: Uint8Array, limits: Required<XlsxReadLimits>): ZipReader {
  const container = sniffContainer(bytes)
  // Encrypted OOXML files are OLE compound files that wrap the encrypted package.
  if (container === 'cfb') throw new XlsxReadError('encrypted', 'This workbook is encrypted or is an older Excel format')
  if (container !== 'zip') throw new XlsxReadError('unreadable', 'This file is not an Excel workbook')
  const zipLimits: Partial<ZipLimits> = {
    maxTotalBytes: limits.maxTotalBytes,
    maxEntryBytes: limits.maxEntryBytes,
    maxEntries: limits.maxEntries,
    maxCompressionRatio: limits.maxCompressionRatio,
  }
  try {
    return readZip(bytes, zipLimits)
  } catch (error) {
    if (error instanceof ZipError) {
      if (error.code === 'zip_encrypted') throw new XlsxReadError('encrypted', 'This workbook is encrypted', { cause: error })
      if (ZIP_TOO_LARGE_CODES.has(error.code)) throw new XlsxReadError('too_large', `This workbook is too large: ${error.message}`, { cause: error })
    }
    throw new XlsxReadError('unreadable', `This workbook is damaged: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}

function readTree(zip: ZipReader, path: string | null): XNode | null {
  if (!path) return null
  const text = zip.readText(path)
  return text === null ? null : parseXmlTree(text)
}

/** Shared strings, streamed (the table can be large). */
function readSharedStrings(zip: ZipReader, path: string | null, context: Parameters<typeof readStringItem>[1]): SharedString[] {
  const text = path ? zip.readText(path) : null
  if (text === null) return []
  const scanner = new XmlScanner(text)
  const strings: SharedString[] = []
  for (let token = scanner.next(); token; token = scanner.next()) {
    if (token.type === 'open' && token.name === 'si') strings.push(readStringItem(scanner.readElement(token), context))
  }
  return strings
}

/** Cell metadata indexes (1-based `cm`) that mark dynamic-array formulas, from `xl/metadata.xml`. */
function readDynamicArrayMetadata(root: XNode | null): Set<number> {
  const out = new Set<number>()
  if (!root) return out
  const types = children(child(root, 'metadataTypes'), 'metadataType').map((item) => item.attrs.name ?? '')
  const future = new Map<string, XNode[]>()
  for (const item of children(root, 'futureMetadata')) future.set(item.attrs.name ?? '', children(item, 'bk'))
  children(child(root, 'cellMetadata'), 'bk').forEach((block, index) => {
    const record = child(block, 'rc')
    const type = types[(numAttr(record, 't') ?? 0) - 1]
    if (type !== 'XLDAPR') return
    const entry = future.get('XLDAPR')?.[numAttr(record, 'v') ?? -1]
    const properties = entry ? descendants(entry, 'xda:dynamicArrayProperties')[0] : undefined
    if (properties && boolAttr(properties, 'fDynamic')) out.add(index + 1)
  })
  return out
}

function readTable(zip: ZipReader, path: string, sheet: string): TableInfo | null {
  const root = readTree(zip, path)
  if (!root) return null
  const range = parseRange((root.attrs.ref ?? '').replace(/\$/g, ''))
  const name = root.attrs.displayName ?? root.attrs.name
  if (!range || !name) return null
  return {
    name,
    sheet,
    range,
    headerRows: root.attrs.headerRowCount === undefined ? 1 : Number(root.attrs.headerRowCount) || 0,
    totalsRows: Number(root.attrs.totalsRowCount ?? 0) || 0,
    columns: children(child(root, 'tableColumns'), 'tableColumn').map((item) => item.attrs.name ?? ''),
  }
}

/** A1 text for a structured reference, or null when it does not resolve. */
function resolveStructured(table: TableInfo, specifier: string, host: { sheet: string; row: number }): string | null {
  const parsed = parseStructuredSpecifier(specifier)
  if (!parsed) return null
  const { range } = table
  const dataStart = range.startRow + table.headerRows
  const dataEnd = range.endRow - table.totalsRows
  let startRow = dataStart
  let endRow = dataEnd
  let thisRow = false
  const items = parsed.items.map((item) => item.toLowerCase().replace(/\s+/g, ' '))
  if (items.includes('#all')) {
    startRow = range.startRow
    endRow = range.endRow
  } else if (items.includes('#this row')) {
    thisRow = true
    startRow = endRow = host.row
  } else {
    const headers = items.includes('#headers')
    const totals = items.includes('#totals')
    const data = items.includes('#data') || (!headers && !totals)
    startRow = headers ? range.startRow : data ? dataStart : dataEnd + 1
    endRow = totals ? range.endRow : data ? dataEnd : range.startRow
  }
  let startColumn = range.startColumn
  let endColumn = range.endColumn
  if (parsed.columns) {
    const find = (name: string) => table.columns.findIndex((column) => column.toLowerCase() === name.toLowerCase())
    const first = find(parsed.columns[0])
    const last = find(parsed.columns[1])
    if (first < 0 || last < 0) return null
    startColumn = range.startColumn + Math.min(first, last)
    endColumn = range.startColumn + Math.max(first, last)
  }
  if (endRow < startRow) return '#REF!'
  const prefix = table.sheet.toLowerCase() === host.sheet.toLowerCase() ? '' : `${quoteSheetName(table.sheet)}!`
  const absolute = (text: string) => text.replace(/([A-Z]+)(\d+)/g, thisRow ? '$$$1$2' : '$$$1$$$2')
  return prefix + absolute(formatRange({ startRow, startColumn, endRow, endColumn }))
}

/** Reads a workbook package. Throws `XlsxReadError` for files that are not readable workbooks. */
export function readXlsx(bytes: Uint8Array, options: XlsxReadOptions = {}): XlsxReadResult {
  const limits: Required<XlsxReadLimits> = { ...DEFAULT_XLSX_LIMITS, ...options.limits }
  const zip = openPackage(bytes, limits)
  const identified = identifyOfficePackage(zip)
  if (identified && identified.kind !== 'spreadsheet') throw new XlsxReadError('not_spreadsheet', `This file is a ${identified.kind}, not a workbook`)
  let workbookPath = identified?.mainPart ?? null
  if (!workbookPath) {
    // A package without (valid) package relationships: Excel still opens xl/workbook.xml.
    const types = zip.readText(CONTENT_TYPES_PART)
    const candidate = zip.has('xl/workbook.xml') ? 'xl/workbook.xml' : null
    if (!candidate || (types && !/spreadsheetml|ms-excel/i.test(contentTypeOf(parseContentTypes(types), candidate) ?? 'spreadsheetml'))) {
      throw new XlsxReadError('unreadable', 'This file is not an Excel workbook')
    }
    workbookPath = candidate
  }
  try {
    return readPackage(zip, workbookPath, identified?.macroEnabled ?? false, identified?.template ?? false, limits, Boolean(options.skipAssets))
  } catch (error) {
    if (error instanceof XlsxReadError) throw error
    if (error instanceof ZipError && ZIP_TOO_LARGE_CODES.has(error.code)) {
      throw new XlsxReadError('too_large', `This workbook is too large: ${error.message}`, { cause: error })
    }
    throw new XlsxReadError('unreadable', `This workbook could not be read: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }
}

const MACRO_ENTRY_RE = /(?:^|\/)(?:vbaProject\.bin|vbaData\.xml|activeX\/)/i

function readPackage(
  zip: ZipReader,
  workbookPath: string,
  macroEnabled: boolean,
  template: boolean,
  limits: Required<XlsxReadLimits>,
  skipAssets: boolean,
): XlsxReadResult {
  const issues = new ImportIssues()
  const hasMacros = macroEnabled || zip.entries.some((entry) => MACRO_ENTRY_RE.test(entry.path))
  if (hasMacros) issues.add('macros_removed')
  const workbookRels = readRelationships(zip, workbookPath)
  const relTarget = (rel: Relationship | undefined) => rel && rel.targetMode === 'Internal' ? resolveRelationshipTarget(workbookPath, rel.target) : null
  const relOfType = (name: string) => workbookRels.find((rel) => relationshipTypeName(rel.type) === name || rel.type === name)

  const themeRoot = readTree(zip, relTarget(relOfType('theme')))
  const theme: Theme = themeRoot ? readTheme(themeRoot) : DEFAULT_COLOR_CONTEXT.theme
  const baseColors: ColorContext = { theme, indexed: DEFAULT_COLOR_CONTEXT.indexed }
  const styles = readStyles(readTree(zip, relTarget(relOfType('styles'))), baseColors)
  const colors: ColorContext = { theme, indexed: styles.indexed }
  const strings = readSharedStrings(zip, relTarget(relOfType('sharedStrings')), { colors, styles })
  const dynamicArrays = readDynamicArrayMetadata(readTree(zip, relTarget(workbookRels.find((rel) => rel.type === SHEET_METADATA_REL || relationshipTypeName(rel.type) === 'sheetMetadata'))))
  const personsPath = relTarget(workbookRels.find((rel) => rel.type === PERSON_REL))
  const persons = readPersons(personsPath ? zip.readText(personsPath) : null)

  const workbook = readTree(zip, workbookPath)
  if (!workbook) throw new XlsxReadError('unreadable', 'The workbook part is missing')
  const workbookPr = child(workbook, 'workbookPr')
  const date1904 = boolAttr(workbookPr, 'date1904')

  // Sheets in tab order (chart sheets and macro sheets are dropped, but keep their place for localSheetId).
  const entries = children(child(workbook, 'sheets'), 'sheet').map((node, position) => {
    const rel = workbookRels.find((item) => item.id === node.attrs['r:id'])
    return { node, position, rel, path: relTarget(rel) }
  })
  const sheetEntries = entries.filter((entry) => {
    if (!entry.rel || !entry.path) return false
    if (isRelationshipType(entry.rel.type, 'worksheet')) return zip.has(entry.path)
    if (relationshipTypeName(entry.rel.type) === 'chartsheet') issues.add('chart_sheets')
    return false
  })
  if (!sheetEntries.length) throw new XlsxReadError('unreadable', 'This workbook has no worksheets')
  if (sheetEntries.length > limits.maxSheets) throw new XlsxReadError('too_large', `This workbook has more than ${limits.maxSheets} sheets`)

  // Names: sanitised and unique (the model's rules), with a map for formulas that use the originals.
  const used = new Set<string>()
  const names = sheetEntries.map((entry) => {
    const original = entry.node.attrs.name ?? `Sheet${entry.position + 1}`
    return uniqueSheetName(original, used, `Sheet${entry.position + 1}`)
  })

  // Tables on every sheet, for structured references anywhere in the workbook.
  const tables = new Map<string, TableInfo>()
  const sheetRels = sheetEntries.map((entry) => readRelationships(zip, entry.path!))
  sheetEntries.forEach((entry, index) => {
    for (const rel of sheetRels[index]!) {
      if (!isRelationshipType(rel.type, 'table') || rel.targetMode !== 'Internal') continue
      const path = resolveRelationshipTarget(entry.path!, rel.target)
      const table = path ? readTable(zip, path, names[index]!) : null
      if (table) tables.set(table.name.toLowerCase(), table)
    }
  })
  if (tables.size) issues.add('tables', tables.size)
  const tableAt = (sheet: string, row: number, col: number) => [...tables.values()].find((table) => table.sheet === sheet
    && row >= table.range.startRow && row <= table.range.endRow && col >= table.range.startColumn && col <= table.range.endColumn)

  const assetsBySha = new Map<string, XlsxAsset>()
  let dryRunAssetSeq = 0
  const assets: AssetSink = skipAssets
    ? { add: () => `dryrun-${++dryRunAssetSeq}` }
    : {
        add(bytes, mimeType, size) {
          const sha256 = sha256Hex(bytes)
          if (!assetsBySha.has(sha256)) assetsBySha.set(sha256, { sha256, mimeType, bytes, ...(size ? { width: size.width, height: size.height } : {}) })
          return sha256
        },
      }

  const formulaFor = (sheet: string) => (text: string, row: number, col: number) => {
    let formula = formulaFromFile(text.trim().replace(/^=/, ''))
    if (tables.size && formula.includes('[')) {
      formula = replaceStructuredReferences(formula, (tableName, specifier) => {
        const table = tableName ? tables.get(tableName.toLowerCase()) : tableAt(sheet, row, col)
        return table ? resolveStructured(table, specifier, { sheet, row }) : null
      })
    }
    return formula
  }

  const budget: SheetReadBudget = {
    maxCells: limits.maxCells,
    maxMerges: limits.maxMerges,
    maxRows: limits.maxRows,
    maxColumns: limits.maxColumns,
    cells: 0,
    merges: 0,
    tooLarge: (message: string) => { throw new XlsxReadError('too_large', message) },
  }
  let hyperlinkCells = 0
  let totalAxisIds = 0
  let cellCount = 0
  let formulaCount = 0
  let chartCount = 0
  let imageCount = 0
  let noteCount = 0
  let commentCount = 0
  const sheets: SheetSnapshot[] = sheetEntries.map((entry, index) => {
    const name = names[index]!
    const rels = new Map(sheetRels[index]!.map((rel) => [rel.id, rel]))
    const partOf = (rel: Relationship | undefined) => rel && rel.targetMode === 'Internal' ? resolveRelationshipTarget(entry.path!, rel.target) : null
    const read = readWorksheet(zip.readText(entry.path!) ?? '', { strings, styles, colors, dynamicArrays, formula: formulaFor(name), date1904, issues, budget })
    const pivots = sheetRels[index]!.filter((rel) => relationshipTypeName(rel.type) === PIVOT_TABLE_REL).length
    if (pivots) issues.add('pivot_tables', pivots)
    if (read.headerFooter) issues.add('print_headers')

    const cells = new Map<string, SnapshotCell>(read.sheet.cells.map((cell) => [`${cell.row}:${cell.col}`, cell]))
    const touch = (row: number, col: number) => {
      if (row >= limits.maxRows) budget.tooLarge(`Worksheet row ${row + 1} exceeds limit of ${limits.maxRows}`)
      if (col >= limits.maxColumns) budget.tooLarge(`Worksheet column ${col + 1} exceeds limit of ${limits.maxColumns}`)
      const key = `${row}:${col}`
      let cell = cells.get(key)
      if (!cell) {
        if (++budget.cells > budget.maxCells) budget.tooLarge(`Workbook exceeds ${budget.maxCells} cells`)
        cell = { row, col }
        cells.set(key, cell)
      }
      return cell
    }
    for (const link of read.hyperlinks) {
      if (hyperlinkCells >= limits.maxHyperlinkCells) break
      const rel = link.rid ? rels.get(link.rid) : undefined
      const target = rel?.targetMode === 'External' ? rel.target : undefined
      // A `#Sheet!A1` target is a jump within the workbook (some writers put it in a relationship).
      const inner = target?.startsWith('#') ? target.slice(1) : undefined
      const rawUrl = target && !inner ? readableUrl(target) : undefined
      const url = rawUrl ? sanitizeExternalUrl(rawUrl) ?? undefined : undefined
      const location = link.location ?? inner
      if (!url && !location) continue
      const { startRow, startColumn } = link.range
      const endRow = Math.min(link.range.endRow, startRow + 999, limits.maxRows - 1)
      const endColumn = Math.min(link.range.endColumn, startColumn + 99, MAX_COLUMNS - 1, limits.maxColumns - 1)
      for (let row = startRow; row <= endRow && hyperlinkCells < limits.maxHyperlinkCells; row++) {
        for (let col = startColumn; col <= endColumn && hyperlinkCells < limits.maxHyperlinkCells; col++) {
          hyperlinkCells++
          touch(row, col).link = { ...(url ? { url } : {}), ...(location ? { location } : {}), ...(link.tooltip ? { tooltip: link.tooltip } : {}) }
        }
      }
    }

    const threadsRel = sheetRels[index]!.find((rel) => rel.type === THREADED_COMMENT_REL)
    const threadsXml = threadsRel ? zip.readText(partOf(threadsRel) ?? '') : null
    const threads = threadsXml ? readThreads(threadsXml, persons) : []
    const commentsRel = sheetRels[index]!.find((rel) => isRelationshipType(rel.type, 'comments'))
    const commentsXml = commentsRel ? zip.readText(partOf(commentsRel) ?? '') : null
    if (commentsXml) {
      const vmlPath = read.legacyDrawingRid ? partOf(rels.get(read.legacyDrawingRid)) : null
      const notes = readNotes(commentsXml, vmlPath ? zip.readText(vmlPath) : null, new Set(threads.map((thread) => `${thread.row}:${thread.col}`)))
      for (const [key, note] of notes) {
        const [row, col] = key.split(':').map(Number) as [number, number]
        touch(row, col).note = note
        noteCount++
      }
    }
    commentCount += threads.reduce((total, thread) => total + thread.messages.length, 0)

    const drawingPath = read.drawingRid ? partOf(rels.get(read.drawingRid)) : null
    const drawings = drawingPath ? readDrawingPart(drawingPath, { zip, theme, issues, assets }) : []
    chartCount += drawings.filter((drawing) => drawing.kind === 'chart').length
    imageCount += drawings.filter((drawing) => drawing.kind === 'image').length
    drawings.forEach((drawing, position) => { drawing.id = `d${index}-${position}` })

    const allCells = [...cells.values()].sort((a, b) => a.row - b.row || a.col - b.col)
    let sheetRowCount = read.sheet.rowCount
    let sheetColCount = read.sheet.colCount
    for (const cell of allCells) {
      if (cell.row + 1 > sheetRowCount) sheetRowCount = cell.row + 1
      if (cell.col + 1 > sheetColCount) sheetColCount = cell.col + 1
      if (cell.content) cellCount++
      if (cell.content?.f !== undefined) formulaCount++
    }
    if (sheetRowCount > limits.maxRows) budget.tooLarge(`Worksheet rows (${sheetRowCount}) exceed limit of ${limits.maxRows}`)
    if (sheetColCount > limits.maxColumns) budget.tooLarge(`Worksheet columns (${sheetColCount}) exceed limit of ${limits.maxColumns}`)
    totalAxisIds += sheetRowCount + sheetColCount
    if (totalAxisIds > limits.maxTotalAxisIds) budget.tooLarge(`Workbook exceeds ${limits.maxTotalAxisIds} total rows and columns`)
    const state = entry.node.attrs.state
    return {
      ...read.sheet,
      id: `sheet${index}`,
      name,
      state: (state === 'hidden' || state === 'veryHidden' ? state : 'visible') as SheetState,
      cells: allCells,
      rowCount: sheetRowCount,
      colCount: sheetColCount,
      threads,
      drawings,
    }
  })

  // Every workbook needs a visible sheet.
  if (!sheets.some((sheet) => sheet.state === 'visible')) sheets[0]!.state = 'visible'

  const sheetIdByPosition = new Map(sheetEntries.map((entry, index) => [entry.position, `sheet${index}`]))
  const definedNames: WorkbookSnapshot['names'] = []
  for (const node of children(child(workbook, 'definedNames'), 'definedName')) {
    const name = node.attrs.name
    const text = node.text.trim()
    if (!name || !text || name === '_xlnm._FilterDatabase') continue
    if (hasExternalReference(text)) {
      issues.add('external_links')
      continue
    }
    const scopePosition = node.attrs.localSheetId === undefined ? undefined : Number(node.attrs.localSheetId)
    const scope = scopePosition === undefined ? undefined : sheetIdByPosition.get(scopePosition)
    if (scopePosition !== undefined && !scope) continue
    const scopeName = scope ? sheets.find((sheet) => sheet.id === scope)?.name : undefined
    const defined: DefinedName & { scopeName?: string } = { name, ref: formulaFor(scopeName ?? names[0]!)(text, 0, 0) }
    if (scope) {
      defined.scope = scope
      defined.scopeName = scopeName
    }
    if (node.attrs.comment) defined.comment = node.attrs.comment
    if (boolAttr(node, 'hidden')) defined.hidden = true
    definedNames.push(defined)
  }

  const calcPr = child(workbook, 'calcPr')
  const calc: CalcSettings = {}
  const mode = calcPr?.attrs.calcMode
  if (mode === 'manual' || mode === 'autoNoTable') calc.mode = mode
  if (boolAttr(calcPr, 'iterate')) {
    calc.iterate = true
    const count = numAttr(calcPr, 'iterateCount')
    if (count !== undefined) calc.iterateCount = count
    const delta = numAttr(calcPr, 'iterateDelta')
    if (delta !== undefined) calc.iterateDelta = delta
  }
  if (calcPr?.attrs.fullPrecision === '0') calc.fullPrecision = false
  if (date1904) calc.date1904 = true

  const protectionNode = child(workbook, 'workbookProtection')
  let protection: WorkbookProtection | null = null
  if (protectionNode && (boolAttr(protectionNode, 'lockStructure') || boolAttr(protectionNode, 'lockWindows'))) {
    protection = {}
    if (boolAttr(protectionNode, 'lockStructure')) protection.structure = true
    if (boolAttr(protectionNode, 'lockWindows')) protection.windows = true
    const password = readPassword(protectionNode, 'workbook')
    if (password) protection.password = password
  }

  const activeTab = numAttr(child(child(workbook, 'bookViews'), 'workbookView'), 'activeTab') ?? 0
  const activeEntry = entries[activeTab]
  const activeSheet = activeEntry ? sheetIdByPosition.get(activeEntry.position) ?? null : null

  const usedStyles = new Set<string>()
  for (const sheet of sheets) {
    for (const cell of sheet.cells) if (cell.style) usedStyles.add(cell.style)
    for (const meta of [...sheet.rows, ...sheet.cols]) if (meta.style) usedStyles.add(meta.style)
  }
  const styleRecord: Record<string, CellStyle> = {}
  for (const id of [...usedStyles].sort()) {
    const style = styles.styles.get(id)
    if (style) styleRecord[id] = style
  }

  const snapshot: WorkbookSnapshot = {
    sheets,
    styles: styleRecord,
    names: definedNames,
    calc,
    defaultFont: styles.defaultFont,
    protection,
    activeSheet: activeSheet === 'sheet0' ? null : activeSheet,
  }
  return {
    snapshot,
    assets: [...assetsBySha.values()],
    warnings: issues.warnings,
    unsupported: issues.unsupported,
    stats: { sheets: sheets.length, cells: cellCount, formulas: formulaCount, charts: chartCount, images: imageCount, notes: noteCount, comments: commentCount },
    macroEnabled: hasMacros,
    template,
  }
}
