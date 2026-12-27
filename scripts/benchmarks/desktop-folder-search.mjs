// From the repository root after npm run build -w @pulpo/contracts:
// node scripts/benchmarks/desktop-folder-search.mjs 48ac5cdb9
// The optional revision supplies only folder.ts. Both variants use the checkout's dependencies.
// Allow ~1.7 GiB of temporary disk space and ~2 GiB of RAM for the original implementation.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'

const files = 192
const filename = (i) => `api-${String(i).padStart(3, '0')}.log`

function writeLogs(folder) {
  mkdirSync(folder)
  const line = '2026-12-14T11:23:00.001Z INFO api [request_id=51cc1bcf] GET /api/conversations 200 elapsed=15ms user=12345\n'
  const block = Array.from({ length: 1024 }, (_, i) =>
    line.replace('51cc1bcf', (0x51cc1bcf + i).toString(16)).replace('15ms', `${10 + i % 90}ms`)).join('')
  const body = block.repeat(Math.floor(9 * 1024 ** 2 / block.length))
  for (let i = 0; i < files; i++) {
    const hit = `2026-12-14T11:23:12.124Z ERROR api [shard=${i}] upstream timeout while connecting to database\n`
    writeFileSync(path.join(folder, filename(i)), body + hit + line)
  }
}

async function collect() {
  for (let i = 0; i < 3; i++) {
    await setImmediate()
    global.gc()
  }
}

async function measure(bundle, folder, kind) {
  const { FolderService } = createRequire(import.meta.url)(bundle)
  const service = new FolderService({ changes: { pendingFiles: async () => new Map() }, platform: process.platform })
  const origin = 'https://example.invalid'
  const session = { folder, sessionId: 'bench', access: 'read', account: { origin, userId: 'bench' }, origin }
  const params = { path: '', pattern: 'upstream timeout', fixed: kind === 'fixed', limit: 200 }
  await service.search(session, { ...params, path: filename(0) })
  await collect()
  const before = process.memoryUsage()
  const start = performance.now()
  const answer = await service.search(session, params)
  const ms = performance.now() - start
  const peakMiB = process.resourceUsage().maxRSS / 1024
  await collect()
  const retainedMiB = (process.memoryUsage().rss - before.rss) / 1024 ** 2
  // Keep the result live through collection, but serialize outside the measurement.
  assert.equal(answer.truncated, false)
  assert.equal(answer.matches.length, files)
  const sha256 = createHash('sha256').update(JSON.stringify(answer)).digest('hex')
  console.log(JSON.stringify({ peakMiB, retainedMiB, ms, sha256 }))
}

async function benchmark(directory, revision) {
  const { buildSync } = await import('esbuild')
  const source = 'apps/desktop/src/computer/folder.ts'
  const variants = revision ? ['base', 'current'] : ['current']
  const bundle = (variant) => path.join(directory, `${variant}.cjs`)
  for (const variant of variants) {
    const contents = variant === 'base'
      ? execFileSync('git', ['show', `${revision}:${source}`], { encoding: 'utf8' })
      : readFileSync(source, 'utf8')
    buildSync({
      stdin: { contents, loader: 'ts', resolveDir: path.resolve(path.dirname(source)) },
      platform: 'node', bundle: true, format: 'cjs', outfile: bundle(variant),
    })
  }
  const folder = path.join(directory, 'logs')
  writeLogs(folder)
  let digest
  for (const kind of ['fixed', 'regex']) {
    const samples = []
    for (let i = 0; i < 3; i++) {
      for (const variant of variants) {
        const args = ['--expose-gc', import.meta.filename, '--sample', bundle(variant), folder, kind]
        const result = JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }))
        digest ??= result.sha256
        assert.equal(result.sha256, digest)
        samples.push({ variant, ...result })
      }
    }
    for (const variant of variants) {
      const runs = samples.filter((sample) => sample.variant === variant)
      const median = (key) => runs.map((run) => run[key]).sort((a, b) => a - b)[1]
      console.log(JSON.stringify({ kind, variant, medianPeakMiB: median('peakMiB'), medianRetainedMiB: median('retainedMiB'), medianMs: median('ms'), sha256: digest }))
    }
  }
}

if (process.argv[2] === '--sample') {
  await measure(...process.argv.slice(3))
} else {
  const directory = mkdtempSync(path.join(tmpdir(), 'pulpo-folder-search-'))
  try {
    await benchmark(directory, process.argv[2])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}
