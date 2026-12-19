import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('.', import.meta.url))
const targets = ['chrome', 'firefox', 'safari']
const contracts = fileURLToPath(new URL('../../packages/contracts/src/search.ts', import.meta.url))

for (const target of targets) {
  const outdir = new URL(`dist/${target}/`, import.meta.url)
  await mkdir(outdir, { recursive: true })
  const sourceManifest = target === 'firefox' ? 'manifest.firefox.json' : 'manifest.json'
  const manifest = JSON.parse(await readFile(new URL(sourceManifest, import.meta.url), 'utf8'))
  if (target === 'safari') {
    delete manifest.minimum_chrome_version
    delete manifest.omnibox
    delete manifest.chrome_settings_overrides
    delete manifest.options_ui.open_in_tab
    manifest.browser_specific_settings = { safari: { strict_min_version: '26.0' } }
  }
  await build({
    absWorkingDir: root,
    entryPoints: ['src/background.ts', 'src/popup.ts', 'src/redirect.ts'],
    bundle: true,
    minify: true,
    alias: { '@pulpo/contracts/search': contracts },
    outdir: fileURLToPath(outdir),
    target: ['chrome123', 'firefox140', 'safari26'],
  })
  const favicon = await readFile(new URL('../search/public/favicon.ico', import.meta.url))
  const count = favicon.readUInt16LE(4)
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16
    if (favicon[entry] !== 48 || favicon[entry + 1] !== 48) continue
    const offset = favicon.readUInt32LE(entry + 12)
    const length = favicon.readUInt32LE(entry + 8)
    await writeFile(new URL('icon.png', outdir), favicon.subarray(offset, offset + length))
  }
  for (const asset of ['popup.html', 'popup.css', 'redirect.html']) {
    await copyFile(new URL('src/' + asset, import.meta.url), new URL(asset, outdir))
  }
  await writeFile(new URL('manifest.json', outdir), JSON.stringify(manifest, null, 2) + '\n')
}
