import { defineConfig } from 'vitest/config'

// Real LibreOffice conversions take a few seconds each and run one file at a time, so the
// suites that start soffice are not split across workers that would compete for the CPU.
export default defineConfig({
  test: {
    fileParallelism: false,
    testTimeout: 30_000,
  },
})
