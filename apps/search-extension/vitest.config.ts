import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@pulpo/contracts/search': fileURLToPath(new URL('../../packages/contracts/src/search.ts', import.meta.url)),
    },
  },
})
