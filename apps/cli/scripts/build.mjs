import { chmod, readFile, rm, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const version = process.env.PULPO_CLI_VERSION || packageJson.version
const distDir = new URL('../dist', import.meta.url).pathname
const indexPath = new URL('../dist/index.js', import.meta.url)

await rm(distDir, { recursive: true, force: true })
await build({
  entryPoints: { index: new URL('../src/bin.ts', import.meta.url).pathname },
  outdir: distDir,
  bundle: true,
  minify: true,
  splitting: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  external: ['commander', 'socket.io-client'],
  // Bundled CommonJS dependencies (tar-stream) require Node builtins at runtime.
  banner: { js: "import { createRequire as __pulpoCreateRequire } from 'node:module';const require = __pulpoCreateRequire(import.meta.url);" },
  define: { __PULPO_CLI_VERSION__: JSON.stringify(version) },
})
const entrySource = await readFile(indexPath, 'utf8')
await writeFile(indexPath, `#!/usr/bin/env node\n${entrySource}`)
await chmod(indexPath, 0o755)
