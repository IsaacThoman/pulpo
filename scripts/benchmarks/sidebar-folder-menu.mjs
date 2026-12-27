// From the repo root, build contracts and client-core and install Playwright Chromium
// (or set CHROMIUM_PATH to the headless shell). Then run:
// node scripts/benchmarks/sidebar-folder-menu.mjs [48ac5cdb9]
// Pass the pre-optimization commit to run its Sidebar and API with the same fixture.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { chromium } from 'playwright'
import { build } from 'vite'

const baseline = process.argv[2]
const sidebar = 'apps/web/src/components/layout/Sidebar.tsx'
const api = 'apps/web/src/features/sidebar/api.ts'
const sources = new Map([sidebar, api].map(file => [
  path.resolve(file), baseline && execFileSync('git', ['show', baseline + ':' + file], { encoding: 'utf8' }),
]))

// Bundle the real private submenu in production mode, without starting an app or API server.
const { output } = await build({
  configFile: false,
  logLevel: 'error',
  resolve: { alias: { '@': path.resolve('apps/web/src') } },
  build: { write: false, rolldownOptions: { input: path.resolve(sidebar) } },
  plugins: [{
    name: 'sidebar-menu-benchmark',
    enforce: 'pre',
    transform(code, id) {
      if (!sources.has(id)) return
      const source = sources.get(id) || code
      if (id === path.resolve(api)) return source
      return source + `
        import { createElement } from 'react'
        import { createRoot } from 'react-dom/client'
        import { flushSync } from 'react-dom'
        window.fixture = { folderOutline, isWithin, MoveToFolderSub, DropdownMenu, DropdownMenuContent,
          DropdownMenuTrigger, useAuth, createRoot, createElement, flushSync }
      `
    },
  }],
})
const scripts = new Map(output.map(chunk => ['/' + chunk.fileName, chunk.code]))
const entry = output.find(chunk => chunk.isEntry)
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH })
try {
  console.log(baseline ?? 'working tree', browser.version())
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error))
  await page.route('**/*', route => {
    const file = new URL(route.request().url()).pathname
    if (file === '/') return route.fulfill({ contentType: 'text/html', body: `<script type="module" src="/${entry.fileName}"></script>` })
    if (scripts.has(file)) return route.fulfill({ contentType: 'text/javascript', body: scripts.get(file) })
    return route.abort()
  })
  await page.goto('http://fixture.test/')
  const cdp = await page.context().newCDPSession(page)
  for (const rate of [1, 4]) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate })
    for (const count of rate === 1 ? [50, 500, 2000, 5000] : [500, 2000]) {
      for (const mode of ['files-on/chat', 'files-off/chat', 'files-on/folder', 'files-on/multi']) {
        if (count === 5000 && mode === 'files-on/multi') continue
        const result = await page.evaluate(({ count, mode, baseline }) => {
          const { folderOutline, isWithin, MoveToFolderSub, DropdownMenu, DropdownMenuContent,
            DropdownMenuTrigger, useAuth, createRoot, createElement: h, flushSync } = window.fixture
          const folders = [{ id: 'root', name: 'Chats', parentId: null }, { id: 'arch', name: 'Archive', parentId: null, systemRole: 'archive' }]
          for (let i = 0; i < count; i++) {
            folders.push({ id: 'f' + i, name: 'Project ' + (i * 797 % count), parentId: i % 20 ? 'f' + (i - i % 20) : 'root' })
          }
          const sidebar = { folders, chatsFolderId: 'root', archiveFolderId: 'arch', pinnedItems: [] }
          const filesEnabled = mode !== 'files-off/chat'
          useAuth.setState({ filesEnabled })
          const movingIds = mode.endsWith('/multi') ? ['f0', 'chat', 'f20'] : mode.endsWith('/folder') ? ['f0'] : undefined
          const blocked = movingIds && (id => movingIds.some(ancestor => isWithin(sidebar, id, ancestor)))
          const expected = count + Number(filesEnabled)
          const disabled = movingIds?.length === 3 ? 40 : movingIds ? 20 : 0
          const data = [], parent = [], submenu = []
          for (let i = 0; i < 7; i++) {
            const start = performance.now()
            const rows = baseline
              ? folderOutline(sidebar).filter(({ folder }) => filesEnabled || !isWithin(sidebar, folder.id, sidebar.archiveFolderId))
              : folderOutline(sidebar, filesEnabled, movingIds)
            const flags = baseline ? rows.map(({ folder }) => Boolean(blocked?.(folder.id))) : rows.map(row => row.blocked)
            data.push(performance.now() - start)
            if (rows.length !== expected || flags.filter(Boolean).length !== disabled) throw Error('Incorrect outline')
            if (count === 5000) continue

            // Time the open parent and then the click separately, forcing layout at each
            // boundary. This includes React and Radix but excludes paint and app CSS.
            const host = document.body.appendChild(document.createElement('div'))
            const root = createRoot(host)
            const props = { sidebar, ...(baseline ? { blocked } : { movingIds }) }
            const before = performance.now()
            flushSync(() => root.render(h(DropdownMenu, { defaultOpen: true },
              h(DropdownMenuTrigger, null, 'Options'), h(DropdownMenuContent, null, h(MoveToFolderSub, props)))))
            const trigger = document.querySelector('[data-slot="dropdown-menu-sub-trigger"]')
            if (!trigger?.offsetHeight) throw Error('Missing trigger')
            const opened = performance.now()
            parent.push(opened - before)
            flushSync(() => trigger.click())
            const menu = document.querySelector('[data-slot="dropdown-menu-sub-content"]')
            if (!menu?.offsetHeight) throw Error('Missing destinations')
            submenu.push(performance.now() - opened)
            if (menu.querySelectorAll('[role="menuitem"]').length !== expected + 1 + Number(filesEnabled)
              || menu.querySelectorAll('[aria-disabled="true"]').length !== disabled) throw Error('Incorrect menu')
            root.unmount()
            host.remove()
          }
          // Two warmups, then the median of five runs.
          const median = samples => samples.slice(2).sort((a, b) => a - b)[2]?.toFixed(1)
          return { dataMs: median(data), parentMs: median(parent), submenuMs: median(submenu) }
        }, { count, mode, baseline })
        console.log(rate, count, mode, result)
      }
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Menu rendering failed')
} finally {
  await browser.close()
}
