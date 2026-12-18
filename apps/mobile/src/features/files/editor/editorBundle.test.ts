// @vitest-environment node
import { DOC_SCHEMA_VERSION } from '@pulpo/client-core/doc-schema'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildDocEditorPage } from '../../../../scripts/build-doc-editor.mjs'
import { docEditorInputHash } from '../../../../scripts/doc-editor-inputs.mjs'
import { EDITOR_INPUT_HASH, EDITOR_PAGES } from './editorPages.generated'
import { DOC_KINDS, OFFICE_SCHEMA_VERSIONS } from '@pulpo/contracts/doc-kinds'
import { EDITOR_PROTOCOL_VERSION } from './protocol'

describe('native editor resources', () => {
  it('records the current sources and dependencies', () => {
    expect(EDITOR_INPUT_HASH).toBe(docEditorInputHash())
  })

  it.each(DOC_KINDS)('rebuilds the exact ASCII-only %s page with a pinned script and no network', async (kind) => {
    const { html, page } = await buildDocEditorPage(kind)
    expect(page).toEqual(EDITOR_PAGES[kind])
    expect(page.schemaVersion).toBe(kind === 'markdown' ? DOC_SCHEMA_VERSION : OFFICE_SCHEMA_VERSIONS[kind])
    expect(page.protocolVersion).toBe(EDITOR_PROTOCOL_VERSION)
    expect(Buffer.byteLength(html)).toBe(html.length)
    const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1]
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1]
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("script-src 'sha256-" + createHash('sha256').update(script!).digest('base64') + "';")
    expect(csp).not.toContain('unsafe-eval')
    expect(html.includes('<script src=')).toBe(false)
  }, 60_000)
})

describe('the app bundle', () => {
  it('leaves TipTap, ProseMirror, and the Office engines to the editor pages', () => {
    // The app's JavaScript only needs Yjs; the editors (and the schemas and codecs behind them)
    // run in web views. Of @pulpo/office, only the Yjs-only kinds entry (layouts, root names) may
    // load in Hermes.
    const sources = (directory: string): string[] => readdirSync(directory).flatMap((name) => {
      const path = join(directory, name)
      if (statSync(path).isDirectory()) return sources(path)
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
    })
    const heavyImport = /(?:^\s*(?:import|export)\s+(?!type\s)(?:[^;'"]*?\sfrom\s*)?|\b(?:import|require)\s*\(\s*)['"](@pulpo\/client-core\/(doc-editor|doc-schema)|@pulpo\/office(?!\/kinds['"])[^'"]*|@tiptap\/[^'"]+|prosemirror-[^'"]+|@(?:univerjs|fortune-sheet)\/[^'"]+|(?:pdfjs-dist|docx|exceljs|pptxgenjs|echarts|fflate|fast-xml-parser|@xmldom)[^'"]*)['"]/m
    expect(heavyImport.test('const chart = await import("echarts/core")')).toBe(true)
    expect(heavyImport.test("require('exceljs')")).toBe(true)
    expect(heavyImport.test("import { readZip } from '@pulpo/office/ooxml'")).toBe(true)
    expect(heavyImport.test("export * from '@pulpo/office/spreadsheet'")).toBe(true)
    expect(heavyImport.test("import { OFFICE_LAYOUTS } from '@pulpo/office/kinds'")).toBe(false)
    expect(heavyImport.test("import type { OfficePackage } from '@pulpo/office/ooxml'")).toBe(false)
    const offenders = sources(join(__dirname, '../../../../src')).filter((path) => heavyImport.test(readFileSync(path, 'utf8')))
    expect(offenders).toEqual([])
  })
})

