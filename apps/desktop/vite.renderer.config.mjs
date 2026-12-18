import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
// The web app's pdf.js data files (character maps, standard fonts, image decoders), shared by both builds.
import { pdfjsAssets } from '../web/vite-plugins/pdfjs-assets.ts'
// The Office engines' lazy chunks, as the web build names them.
import { officeChunkGroups } from '../web/vite-plugins/office-chunks.ts'

export default defineConfig({
  // The renderer uses an HTTPS origin and BrowserRouter. Forge's default './'
  // resolves assets under the current route after a reload (e.g. /c/assets/).
  base: '/',
  plugins: [react(), tailwindcss(), pdfjsAssets()],
  publicDir: '../web/public',
  resolve: {
    alias: { '@': new URL('../web/src', import.meta.url).pathname },
  },
  // Scan the preview worker up front, matching the web build.
  optimizeDeps: { entries: ['index.html', 'sandbox.html', '../web/src/features/office/spreadsheet/preview/preview.worker.ts'] },
  worker: { format: 'es' },
  build: {
    rolldownOptions: {
      input: {
        // Relative to Forge's renderer root.
        main_window: 'index.html',
        // Isolated runner for code previews; loaded in an opaque-origin iframe.
        sandbox: 'sandbox.html',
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
    port: 5174,
    strictPort: true,
    // Vite's default localhost origins, plus the opaque origin of the preview sandbox.
    cors: { origin: [/^https?:\/\/(?:(?:[^:]+\.)?localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/, 'null'] },
  },
})
