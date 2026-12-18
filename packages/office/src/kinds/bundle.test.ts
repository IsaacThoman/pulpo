import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/** Bundles an entry for the browser and lists the npm packages it pulls in. */
async function bundledPackages(entry: string): Promise<string[]> {
  const result = await build({
    entryPoints: [fileURLToPath(new URL(entry, import.meta.url))],
    bundle: true,
    write: false,
    metafile: true,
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
  return [...packages].sort()
}

describe('the kinds entry', () => {
  it('stays light enough for the mobile app and every editor page', async () => {
    // Only Yjs and the zod-free contracts module: no TipTap, zip, XML, or spreadsheet engine.
    expect(await bundledPackages('./index.ts')).toEqual(['@pulpo/contracts/doc-kinds.js', 'lib0', 'yjs'])
  }, 30_000)
})
