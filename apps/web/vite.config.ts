import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { officeChunkGroups } from './vite-plugins/office-chunks.ts'
import { pdfjsAssets } from './vite-plugins/pdfjs-assets.ts'

const apiTarget = process.env.PULPO_DEV_API_TARGET || 'http://127.0.0.1:3000'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsAssets()],
  resolve: {
    alias: {
      '@': new URL('./src', import.meta.url).pathname,
    },
  },
  // Scan the preview worker up front. Discovering its codec and formula dependencies
  // on first upload otherwise invalidates the chunks of open editors in development.
  optimizeDeps: { entries: ['index.html', 'sandbox.html', 'src/features/office/spreadsheet/preview/preview.worker.ts'] },
  worker: { format: 'es' },
  build: {
    rolldownOptions: {
      input: {
        main: new URL('./index.html', import.meta.url).pathname,
        // Isolated runner for code previews; loaded in an opaque-origin iframe.
        sandbox: new URL('./sandbox.html', import.meta.url).pathname,
      },
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor-react',
              test: /[\\/]node_modules[\\/](?:react|react-dom|react-router|react-router-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: 'vendor-radix',
              test: /[\\/]node_modules[\\/]@radix-ui[\\/]/,
              priority: 20,
            },
            {
              name: 'vendor-data',
              test: /[\\/]node_modules[\\/](?:@tanstack|dexie|socket\.io-client|engine\.io-client|zustand)[\\/]/,
              priority: 15,
            },
            ...officeChunkGroups,
          ],
        },
      },
    },
  },
  server: {
    // Vite's default localhost origins, plus the opaque origin of the preview sandbox.
    cors: { origin: [/^https?:\/\/(?:(?:[^:]+\.)?localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/, 'null'] },
    proxy: {
      '/api/auth/search/authorize': { target: apiTarget, changeOrigin: false },
      '/api': apiTarget,
      '/v1': apiTarget,
      '/health': apiTarget,
      '/socket.io': {
        target: apiTarget.replace(/^http/, 'ws'),
        ws: true,
      },
    },
  },
})
