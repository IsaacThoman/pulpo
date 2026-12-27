// Build contracts and client-core, then run npm run bench:markdown -w @pulpo/web -- <base-revision>.
// The optional revision replaces only the two renderer files, keeping dependencies and inputs fixed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { build } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const baseline = process.argv[2]
async function bundle(revision) {
  const result = await build({
    root, configFile: false, logLevel: 'error',
    resolve: { alias: { '@': root + 'src' } },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      write: false,
      lib: { entry: root + 'tests/markdown-streaming.tsx', name: 'MarkdownBenchmark', formats: ['iife'] },
    },
    plugins: [{
      name: 'measure-markdown',
      enforce: 'pre',
      resolveId(source, importer) {
        if (source === 'react-markdown' && importer?.endsWith('/Markdown.tsx')) return '\0count-parses'
      },
      load(id) {
        if (id === '\0count-parses') return `
          import Markdown from 'react-markdown'
          export default function CountedMarkdown(props) {
            window.parseCount++
            return Markdown(props)
          }
        `
        if (revision && /\/chat\/(Markdown\.tsx|markdown-blocks\.ts)$/.test(id)) {
          return execFileSync('git', ['show', '--end-of-options', `${revision}:apps/web/${id.slice(root.length)}`], { cwd: root, encoding: 'utf8' })
        }
      },
    }],
  })
  const output = Array.isArray(result) ? result[0] : result
  return output.output.find(file => file.type === 'chunk' && file.isEntry).code
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
try {
  console.log('Chromium', browser.version())
  const builds = []
  for (const revision of baseline ? [baseline, null] : [null]) {
    const page = await browser.newPage()
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }))
    await page.goto('http://fixture.invalid')
    await page.addScriptTag({ content: await bundle(revision) })
    builds.push({ page, cdp: await page.context().newCDPSession(page) })
  }
  for (const rate of [1, 4]) {
    for (const [count, references] of [[12, false], [3, true], [12, true], [48, true], [100, true]]) {
      const results = []
      for (const { page, cdp } of builds) {
        await cdp.send('Emulation.setCPUThrottlingRate', { rate })
        results.push(await page.evaluate(args => window.benchmark(...args), [count, references]))
      }
      const after = results.at(-1)
      const label = `${rate}x CPU, ${count} ${references ? 'references' : 'inline links'}, ${after.ticks} ticks`
      if (baseline) {
        for (const [i, html] of results[0].html.entries()) {
          assert(html === after.html[i], `${label} HTML changed at step ${i + 1}`)
        }
      }
      const timings = results.map(r => `${r.ms.toFixed(1)} ms / ${r.calls} parses`).join(' -> ')
      console.log(label, timings, baseline ? `${(results[0].ms / after.ms).toFixed(1)}x, identical HTML` : '')
    }
  }
} finally {
  await browser.close()
}
