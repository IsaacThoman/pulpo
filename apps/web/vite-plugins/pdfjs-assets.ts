import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, extname, join, relative, sep } from 'node:path'
import type { Plugin } from 'vite'

/**
 * pdf.js loads data files at run time: character maps for CJK and other encodings (`cmaps`), the
 * 14 standard fonts PDFs may use without embedding (`standard_fonts`), ICC colour profiles
 * (`iccs`), and image decoders (`wasm`, with plain-JavaScript fallbacks for the desktop app, whose
 * content security policy allows no WebAssembly). This plugin serves them in development and
 * copies them into the build under `/pdfjs/<version>/`, versioned so a cached decoder never meets
 * a worker of another release. `PdfViewer` points pdf.js at the same path.
 */
const ASSET_DIRECTORIES = ['cmaps', 'standard_fonts', 'iccs', 'wasm'] as const

/**
 * The QuickJS build only runs scripts embedded in PDFs (pdf.js's scripting sandbox), which Pulpo
 * never enables, so it isn't served.
 */
const SKIPPED = /^quickjs/

const CONTENT_TYPES: Record<string, string> = {
  '.bcmap': 'application/octet-stream',
  '.icc': 'application/vnd.iccprofile',
  '.js': 'text/javascript; charset=utf-8',
  '.pfb': 'application/x-font-type1',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
}

function pdfjsRoot(): { root: string; version: string } {
  const require = createRequire(import.meta.url)
  const manifest = require.resolve('pdfjs-dist/package.json')
  const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }
  return { root: dirname(manifest), version }
}

/** Every asset file, as its path under the package (forward slashes) and its absolute path. */
function assetFiles(root: string): Array<{ path: string; file: string }> {
  const files: Array<{ path: string; file: string }> = []
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory)) {
      const file = join(directory, entry)
      if (statSync(file).isDirectory()) walk(file)
      // Licence texts stay in the package; nothing loads them.
      else if (CONTENT_TYPES[extname(entry)] && !SKIPPED.test(entry)) files.push({ path: relative(root, file).split(sep).join('/'), file })
    }
  }
  for (const directory of ASSET_DIRECTORIES) {
    const path = join(root, directory)
    if (existsSync(path)) walk(path)
  }
  return files
}

export function pdfjsAssets(): Plugin {
  const { root, version } = pdfjsRoot()
  const base = `/pdfjs/${version}/`
  return {
    name: 'pulpo:pdfjs-assets',
    configureServer(server) {
      const files = new Map(assetFiles(root).map(({ path, file }) => [path, file]))
      server.middlewares.use((request, response, next) => {
        const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname)
        if (!pathname.startsWith(base)) return next()
        // Only the files listed above: no paths outside the package, no directory listings.
        const file = files.get(pathname.slice(base.length))
        if (!file) {
          response.statusCode = 404
          response.end()
          return
        }
        response.setHeader('Content-Type', CONTENT_TYPES[extname(file)]!)
        response.setHeader('Cache-Control', 'no-cache')
        response.end(readFileSync(file))
      })
    },
    generateBundle() {
      for (const { path, file } of assetFiles(root)) {
        this.emitFile({ type: 'asset', fileName: `${base.slice(1)}${path}`, source: readFileSync(file) })
      }
    },
  }
}
