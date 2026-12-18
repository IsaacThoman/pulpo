#!/usr/bin/env node
/**
 * Visual fidelity check for the docx codec (manual, not run in CI).
 *
 * For each .docx: import it, export it again, and render the original and the export to PDF
 * with headless LibreOffice (a private profile), then to PNG pages with `pdftoppm`. With
 * `--word`, Microsoft Word also saves both as PDF (through AppleScript, in Word's sandbox
 * container) and those are rendered too. Writes an `index.html` with the pages side by side
 * and page counts, so differences are easy to spot.
 *
 *   npm run build -w @pulpo/office
 *   node packages/office/scripts/docx-visual-compare.mjs --out /tmp/docx-visual [--word] [--pages 4] file.docx dir/ ...
 *
 * Needs `soffice` and `pdftoppm` (poppler) on the PATH (or SOFFICE / PDFTOPPM set).
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const codec = await import(join(here, '..', 'dist', 'document', 'docx', 'index.js'))

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  if (index < 0) return fallback
  const [, value] = args.splice(index, 2)
  return value
}
const flag = (name) => {
  const index = args.indexOf(name)
  if (index < 0) return false
  args.splice(index, 1)
  return true
}
const out = option('--out', null)
const pages = Number(option('--pages', '4'))
const dpi = Number(option('--dpi', '50'))
const useWord = flag('--word')
if (!out || !args.length) {
  console.error('usage: docx-visual-compare.mjs --out <dir> [--word] [--pages N] [--dpi D] <file.docx|dir> ...')
  process.exit(2)
}
const soffice = process.env.SOFFICE ?? (existsSync('/opt/homebrew/bin/soffice') ? '/opt/homebrew/bin/soffice' : 'soffice')
const pdftoppm = process.env.PDFTOPPM ?? 'pdftoppm'

const inputs = args.flatMap((path) => statSync(path).isDirectory()
  ? readdirSync(path).filter((name) => /\.docx$/i.test(name)).map((name) => join(path, name))
  : [path]).map((path) => resolve(path))

const outDir = resolve(out)
const docsDir = join(outDir, 'docx')
const pdfDir = join(outDir, 'pdf')
const pngDir = join(outDir, 'png')
for (const dir of [docsDir, pdfDir, pngDir]) mkdirSync(dir, { recursive: true })

const rows = []
for (const input of inputs) {
  const name = basename(input, extname(input))
  const original = join(docsDir, `${name}.original.docx`)
  const exported = join(docsDir, `${name}.exported.docx`)
  copyFileSync(input, original)
  const row = { name, issues: [], renders: {} }
  try {
    const parsed = codec.parseDocx(new Uint8Array(readFileSync(input)))
    const assets = new Map(parsed.assets.map((asset) => [asset.sha256, asset.bytes]))
    const { bytes } = await codec.exportDocx(parsed.model, { readAsset: (sha) => assets.get(sha) ?? null })
    writeFileSync(exported, bytes)
    row.issues = [...parsed.warnings, ...parsed.unsupported].map((issue) => `${issue.code}: ${issue.message}`)
    row.summary = parsed.summary
  } catch (error) {
    row.error = String(error?.stack ?? error)
  }
  rows.push(row)
}

// LibreOffice: one call for all files (private profile, so it never touches a running instance).
const profile = join(outDir, 'lo-profile')
const files = readdirSync(docsDir).filter((file) => file.endsWith('.docx')).map((file) => join(docsDir, file))
execFileSync(soffice, [`-env:UserInstallation=file://${profile}`, '--headless', '--convert-to', 'pdf', '--outdir', join(pdfDir, 'libreoffice'), ...files], { stdio: 'ignore', timeout: 600_000 })

if (useWord) {
  // Word is sandboxed: it reads and writes only inside its container.
  const container = join(homedir(), 'Library', 'Containers', 'com.microsoft.Word', 'Data', 'pulpo-docx-visual')
  mkdirSync(container, { recursive: true })
  mkdirSync(join(pdfDir, 'word'), { recursive: true })
  const wasRunning = (() => {
    try {
      return execFileSync('osascript', ['-e', 'application "Microsoft Word" is running']).toString().trim() === 'true'
    } catch {
      return false
    }
  })()
  for (const file of files) {
    const local = join(container, basename(file))
    const pdf = local.replace(/\.docx$/, '.pdf')
    copyFileSync(file, local)
    const script = `
      tell application "Microsoft Word"
        set display alerts to alerts none
        open (POSIX file "${local}")
        delay 2
        set d to active document
        save as d file name "${pdf}" file format format PDF
        close d saving no
      end tell`
    try {
      execFileSync('osascript', ['-e', script], { stdio: 'ignore', timeout: 180_000 })
      if (existsSync(pdf)) copyFileSync(pdf, join(pdfDir, 'word', basename(pdf)))
    } catch (error) {
      console.error(`Word could not convert ${basename(file)}: ${error.message}`)
    }
  }
  if (!wasRunning) {
    try {
      execFileSync('osascript', ['-e', 'tell application "Microsoft Word" to quit saving no'], { stdio: 'ignore' })
    } catch {
      // already gone
    }
  }
  rmSync(container, { recursive: true, force: true })
}

const renderers = ['libreoffice', ...(useWord ? ['word'] : [])]
const pageCount = (pdf) => {
  try {
    return execFileSync('pdfinfo', [pdf]).toString().match(/Pages:\s+(\d+)/)?.[1] ?? '?'
  } catch {
    return '?'
  }
}
for (const row of rows) {
  for (const renderer of renderers) {
    for (const variant of ['original', 'exported']) {
      const pdf = join(pdfDir, renderer, `${row.name}.${variant}.pdf`)
      if (!existsSync(pdf)) continue
      const prefix = join(pngDir, `${row.name}.${variant}.${renderer}`)
      execFileSync(pdftoppm, ['-r', String(dpi), '-l', String(pages), '-png', pdf, prefix])
      const images = readdirSync(pngDir).filter((file) => file.startsWith(basename(prefix) + '-')).sort()
      row.renders[`${renderer}:${variant}`] = { pages: pageCount(pdf), images }
    }
  }
}

const escape = (text) => String(text).replace(/[&<>"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[character])
const html = `<!doctype html><meta charset="utf-8"><title>docx visual comparison</title>
<style>body{font:14px system-ui;margin:24px;background:#f4f4f4}section{background:#fff;margin:0 0 24px;padding:16px;border-radius:8px}
.row{display:flex;gap:8px;align-items:flex-start;overflow-x:auto}.row img{border:1px solid #ccc;background:#fff}h3{margin:12px 0 4px;font-size:13px}
.issues{color:#8a5a00;font-size:12px}.error{color:#b00020;white-space:pre-wrap}</style>
<h1>docx visual comparison</h1>
${rows.map((row) => `<section><h2>${escape(row.name)}</h2><div>${escape(row.summary ?? '')}</div>
${row.error ? `<div class="error">${escape(row.error)}</div>` : ''}
${row.issues.length ? `<div class="issues">${row.issues.map(escape).join('<br>')}</div>` : ''}
${Object.entries(row.renders).map(([key, render]) => `<h3>${escape(key)} (${render.pages} pages)</h3><div class="row">${render.images.map((image) => `<img src="png/${escape(image)}">`).join('')}</div>`).join('')}
</section>`).join('')}`
writeFileSync(join(outDir, 'index.html'), html)
console.log(`Wrote ${join(outDir, 'index.html')}`)
for (const row of rows) {
  const counts = Object.entries(row.renders).map(([key, render]) => `${key}=${render.pages}`).join(' ')
  console.log(`${row.name}: ${row.error ? 'ERROR' : counts}`)
}
