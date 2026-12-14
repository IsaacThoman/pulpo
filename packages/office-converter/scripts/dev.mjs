#!/usr/bin/env node
// Runs the converter from source against a local LibreOffice (on macOS the Homebrew cask's
// /opt/homebrew/bin/soffice), listening on 127.0.0.1 only. Point the API and worker at it with
// OFFICE_CONVERTER_URL=http://127.0.0.1:8790 (and the same OFFICE_CONVERTER_TOKEN, if you set one).
//
//   npm run office-converter:dev
//   PORT=49546 OFFICE_CONVERTER_SOFFICE=/path/to/soffice npm run office-converter:dev
//
// Unlike the container, a native run cannot stop LibreOffice from reading local files a document
// links to (see infra/office-converter/README.md), so only convert files you trust here.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
  cwd: packageRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    HOST: process.env.HOST || '127.0.0.1',
    PORT: process.env.PORT || '8790',
    OFFICE_CONVERTER_TIMEOUT_SECONDS: process.env.OFFICE_CONVERTER_TIMEOUT_SECONDS || '120',
  },
})
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
child.on('exit', (code, signal) => process.exit(signal ? 1 : code ?? 0))
