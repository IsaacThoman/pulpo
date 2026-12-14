import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const here = import.meta.dirname
const src = resolve(here, '../../..')

/** The module a specifier names inside the app, or null for packages. */
function resolveLocal(from: string, specifier: string): string | null {
  const base = specifier.startsWith('@/') ? resolve(src, specifier.slice(2)) : specifier.startsWith('.') ? resolve(dirname(from), specifier) : null
  if (!base) return null
  return [base, `${base}.ts`, `${base}.tsx`, resolve(base, 'index.ts')].find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null
}

/** Every value import (not `import type`, not `import()`) of a file. */
function staticImports(path: string): string[] {
  const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: string[] = []
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly) {
      const named = statement.importClause?.namedBindings
      const onlyTypes = named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((element) => element.isTypeOnly) && !statement.importClause?.name
      if (!onlyTypes) out.push((statement.moduleSpecifier as ts.StringLiteral).text)
    }
    if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && !statement.isTypeOnly) out.push((statement.moduleSpecifier as ts.StringLiteral).text)
  }
  return out
}

/** The packages a module pulls in statically, through the spreadsheet feature's own files. */
function eagerPackages(entry: string): Map<string, string> {
  const packages = new Map<string, string>()
  const seen = new Set<string>()
  const visit = (path: string) => {
    if (seen.has(path)) return
    seen.add(path)
    for (const specifier of staticImports(path)) {
      const local = resolveLocal(path, specifier)
      if (local) {
        // Only this feature's modules: the rest of the app never imports Univer or ECharts.
        if (local.startsWith(here)) visit(local)
      } else if (!specifier.startsWith('@/') && !specifier.startsWith('.')) {
        packages.set(specifier, path.slice(src.length + 1))
      }
    }
  }
  visit(entry)
  return packages
}

const HEAVY = /^(?:@univerjs\/|echarts|zrender|@pulpo\/office\/spreadsheet\/(?:formula|xlsx))/

describe('spreadsheet lazy chunks', () => {
  it.each(['SpreadsheetEditor.tsx', 'SpreadsheetPreview.tsx'])('%s loads Univer, ECharts and the codec only on demand', (entry) => {
    const heavy = [...eagerPackages(resolve(here, entry))].filter(([name]) => HEAVY.test(name)).map(([name, from]) => `${name} (from ${from})`)
    expect(heavy).toEqual([])
  })

  it('finds the imports it guards', () => {
    expect([...eagerPackages(resolve(here, 'univer/SheetSurface.tsx')).keys()].some((name) => name.startsWith('@univerjs/'))).toBe(true)
  })
})
