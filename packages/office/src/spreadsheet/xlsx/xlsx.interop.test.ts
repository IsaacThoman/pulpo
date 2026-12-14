/**
 * Exported workbooks read by other software. Each check needs a tool from the environment and
 * is skipped without it:
 *
 * - `PULPO_OFFICE_PYTHON`: a Python with openpyxl 3.1, which must load every export and see the
 *   same sheets, merges, values, and cached formula results.
 * - `PULPO_OFFICE_SOFFICE` (with the Python): LibreOffice recalculates exports written without
 *   cached values; its results must equal the engine's.
 * - `PULPO_OFFICE_XSD`: a directory with the ECMA-376 transitional schemas (Part 4,
 *   `OfficeOpenXML-XMLSchema-Transitional.zip`); every SpreadsheetML and DrawingML part an
 *   export writes must validate with `xmllint`.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { readZip } from '../../ooxml/zip.js'
import { formatCellAddress } from '../address.js'
import { evaluateWorkbook } from '../formula/index.js'
import type { ComputedValues } from '../projection.js'
import type { WorkbookSnapshot } from '../snapshot.js'
import { readXlsx, writeXlsx } from './index.js'

const FIXTURES = join(import.meta.dirname, 'fixtures')
const NAMES = readdirSync(FIXTURES).filter((name) => name.endsWith('.xlsx')).sort()
const PYTHON = process.env.PULPO_OFFICE_PYTHON
const SOFFICE = process.env.PULPO_OFFICE_SOFFICE
const XSD = process.env.PULPO_OFFICE_XSD
const work = mkdtempSync(join(tmpdir(), 'pulpo-xlsx-interop-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

interface Exported {
  name: string
  path: string
  snapshot: WorkbookSnapshot
  values: ComputedValues
}

async function exportFixture(name: string, withValues: boolean, dir: string): Promise<Exported> {
  const read = readXlsx(new Uint8Array(readFileSync(join(FIXTURES, name))))
  const assets = new Map(read.assets.map((asset) => [asset.sha256, asset.bytes]))
  const values = (await evaluateWorkbook(read.snapshot)).values
  mkdirSync(dir, { recursive: true })
  const path = join(dir, name)
  writeFileSync(path, await writeXlsx(read.snapshot, { values: withValues ? values : undefined, readAsset: (sha256) => assets.get(sha256) ?? null }))
  return { name, path, snapshot: read.snapshot, values }
}

type PyValue = string | number | boolean | null | { date: string }
interface PyBook {
  error?: string
  sheets: Array<{ name: string; state: string; merges: string[]; cells: Record<string, { value: PyValue; formula?: string; cached: PyValue }> }>
}

function openpyxl(paths: string[]): Record<string, PyBook> {
  const out = execFileSync(PYTHON!, ['-I', join(FIXTURES, 'read_openpyxl.py'), ...paths], { maxBuffer: 1 << 28 })
  return JSON.parse(out.toString()) as Record<string, PyBook>
}

const EPOCH = Date.UTC(1899, 11, 30)
/** A value openpyxl read, in the model's terms (dates as serial numbers). */
function plain(value: PyValue): string | number | boolean | null {
  if (value && typeof value === 'object') {
    const iso = value.date.length === 10 ? `${value.date}T00:00:00Z` : /^\d\d:/.test(value.date) ? `1899-12-30T${value.date}Z` : `${value.date}Z`
    return (Date.parse(iso) - EPOCH) / 86_400_000
  }
  return value
}

function same(actual: unknown, expected: unknown): boolean {
  if (typeof actual === 'number' && typeof expected === 'number') return Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected))
  return actual === expected
}

describe.skipIf(!PYTHON)('openpyxl reads exports', () => {
  it('loads every export with the same sheets, merges, values, and cached results', async () => {
    const exported = await Promise.all(NAMES.map((name) => exportFixture(name, true, join(work, 'openpyxl'))))
    const books = openpyxl(exported.map((item) => item.path))
    let cached = 0
    for (const item of exported) {
      const book = books[item.path]!
      expect(book.error, item.name).toBeUndefined()
      expect(book.sheets.map((sheet) => [sheet.name, sheet.state]), item.name).toEqual(item.snapshot.sheets.map((sheet) => [sheet.name, sheet.state]))
      for (const [index, sheet] of item.snapshot.sheets.entries()) {
        const py = book.sheets[index]!
        expect(py.merges.length, `${item.name} ${sheet.name} merges`).toBe(sheet.merges.length)
        const values = item.values.get(sheet.id)
        for (const cell of sheet.cells) {
          if (!cell.content) continue
          const address = formatCellAddress({ row: cell.row, column: cell.col })
          const seen = py.cells[address]
          expect(seen, `${item.name} ${sheet.name}!${address}`).toBeDefined()
          if (cell.content.f !== undefined) {
            expect(seen!.formula, `${item.name} ${sheet.name}!${address}`).toMatch(/^=/)
            const computed = values?.get(`${cell.row}:${cell.col}`)?.v ?? null
            if (computed === null) continue
            expect(same(plain(seen!.cached), computed), `${item.name} ${sheet.name}!${address} cached ${JSON.stringify(seen!.cached)} vs ${JSON.stringify(computed)}`).toBe(true)
            cached++
          } else if (cell.content.r) {
            expect(seen!.formula ?? null).toBeNull()
          } else if (cell.content.t !== 'e') {
            expect(same(plain(seen!.value), cell.content.v), `${item.name} ${sheet.name}!${address}`).toBe(true)
          }
        }
      }
    }
    expect(cached).toBeGreaterThan(40)
  }, 120_000)
})

describe.skipIf(!PYTHON || !SOFFICE)('LibreOffice recalculates exports', () => {
  it('computes every formula as the engine does', async () => {
    const exported = await Promise.all(NAMES.map((name) => exportFixture(name, false, join(work, 'lo-in'))))
    const out = join(work, 'lo-out')
    execFileSync(SOFFICE!, [
      `-env:UserInstallation=file://${join(work, 'lo-profile')}`, '--headless', '--calc', '--convert-to', 'xlsx:Calc Office Open XML', '--outdir', out,
      ...exported.map((item) => item.path),
    ], { stdio: 'ignore', timeout: 180_000 })
    const books = openpyxl(exported.map((item) => join(out, item.name)))
    let compared = 0
    for (const item of exported) {
      const book = books[join(out, item.name)]!
      expect(book.error, item.name).toBeUndefined()
      for (const [index, sheet] of item.snapshot.sheets.entries()) {
        const values = item.values.get(sheet.id)
        for (const cell of sheet.cells) {
          if (cell.content?.f === undefined) continue
          const address = formatCellAddress({ row: cell.row, column: cell.col })
          const theirs = plain(book.sheets[index]!.cells[address]?.cached ?? null)
          const ours = values?.get(`${cell.row}:${cell.col}`)?.v ?? null
          expect(same(theirs, ours), `${item.name} ${sheet.name}!${address} =${cell.content.f}: LibreOffice ${JSON.stringify(theirs)}, engine ${JSON.stringify(ours)}`).toBe(true)
          compared++
        }
      }
    }
    expect(compared).toBeGreaterThan(40)
  }, 240_000)
})

const SCHEMAS: Array<[RegExp, string]> = [
  [/^xl\/(workbook|styles|sharedStrings|metadata)\.xml$|^xl\/worksheets\/[^/]+\.xml$|^xl\/comments\d+\.xml$/, 'sml.xsd'],
  [/^xl\/drawings\/drawing\d+\.xml$/, 'dml-spreadsheetDrawing.xsd'],
  [/^xl\/charts\/chart\d+\.xml$/, 'dml-chart.xsd'],
  [/^xl\/theme\/theme\d+\.xml$/, 'dml-main.xsd'],
  [/^docProps\/app\.xml$/, 'shared-documentPropertiesExtended.xsd'],
]

describe.skipIf(!XSD)('exports validate against the ECMA-376 schemas', () => {
  it('writes schema-valid parts (charts generated from specs included)', async () => {
    const dir = join(work, 'xsd')
    const exported = await Promise.all(NAMES.map((name) => exportFixture(name, true, dir)))
    // Charts written from their specs rather than kept parts (some producers' parts are not valid).
    const generated = await exportFixture('features.xlsx', true, join(dir, 'generated'))
    for (const sheet of generated.snapshot.sheets) for (const drawing of sheet.drawings) if (drawing.kind === 'chart') delete drawing.original
    writeFileSync(generated.path, await writeXlsx(generated.snapshot, { values: generated.values, readAsset: () => null }))
    const failures: string[] = []
    for (const item of [...exported, generated]) {
      const bytes = new Uint8Array(readFileSync(item.path))
      const zip = readZip(bytes)
      const kept = new Set(item === generated ? [] : item.snapshot.sheets.flatMap((sheet) => sheet.drawings.filter((drawing) => drawing.kind === 'chart' && drawing.original).map(() => 'chart')))
      for (const { path } of zip.entries) {
        const schema = SCHEMAS.find(([pattern]) => pattern.test(path))?.[1]
        if (!schema) continue
        // Kept chart parts are the producer's XML, not ours.
        if (kept.size && path.startsWith('xl/charts/')) continue
        const file = join(work, 'part.xml')
        writeFileSync(file, zip.read(path)!)
        try {
          execFileSync('xmllint', ['--noout', '--nonet', '--schema', join(XSD!, schema), file], { stdio: 'pipe' })
        } catch (error) {
          // The schemas leave out xml:space, which every producer writes on <t>.
          const message = String((error as { stderr?: Buffer }).stderr ?? error).split('\n')
            .filter((line) => line.includes('error') && !line.includes("XML/1998/namespace}space': The attribute"))
          if (message.length) failures.push(`${item.name} ${path}: ${message.slice(0, 3).join(' | ')}`)
        }
      }
    }
    expect(failures).toEqual([])
  }, 240_000)
})
