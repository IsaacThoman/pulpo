import { defineConfig } from 'vite'

export default defineConfig(({ command }) => ({
  build: { sourcemap: command === 'serve' },
}))
