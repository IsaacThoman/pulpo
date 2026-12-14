import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/** Bundles an entry for the browser and lists the npm packages it pulls in. */
async function bundle(entry: string): Promise<{ packages: string[]; bytes: number }> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    bundle: true,
    write: false,
    metafile: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    logLevel: 'silent',
  })
  const packages = new Set<string>()
  for (const input of Object.keys(result.metafile.inputs)) {
    const match = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(input)
    if (match) packages.add(match[1]!)
    else if (/(^|\/)contracts\/(dist|src)\//.test(input)) packages.add(`@pulpo/contracts/${input.split('/').at(-1)}`)
  }
  return { packages: [...packages].sort(), bytes: result.outputFiles[0]!.contents.byteLength }
}

describe('the spreadsheet entry', () => {
  it('stays free of the formula engine, zip, and XML so editors and WebViews load it cheaply', async () => {
    const { packages, bytes } = await bundle('./index.ts')
    expect(packages).toEqual(['@pulpo/contracts/doc-kinds.js', 'lib0', 'yjs'])
    expect(bytes).toBeLessThan(250_000)
  }, 30_000)

  it('keeps the xlsx codec free of the formula engine (cached values are passed in)', async () => {
    const { packages } = await bundle('./xlsx/index.ts')
    expect(packages.filter((name) => name.startsWith('@univerjs/') || name === 'rxjs')).toEqual([])
    expect(packages).toContain('fflate')
  }, 30_000)
})
