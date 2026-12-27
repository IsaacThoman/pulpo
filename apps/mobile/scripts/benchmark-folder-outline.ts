// From the repo root after building contracts and client-core:
// node_modules/.bin/esbuild apps/mobile/scripts/benchmark-folder-outline.ts --bundle --platform=node --outfile=/tmp/outline.cjs
// node /tmp/outline.cjs
import type { SidebarState } from '@pulpo/contracts'
import { folderOutline } from '../src/features/sidebar/tree'

function fixture(count: number, nested: boolean): SidebarState {
  const folders: SidebarState['folders'] = [
    { id: 'root', name: 'Chats', parentId: null, systemRole: 'chats' },
    { id: 'archive', name: 'Archive', parentId: null, systemRole: 'archive' },
  ]
  for (let i = 0; i < count; i++) {
    // Each nested group has a top-level folder followed by up to 19 children.
    const parentId = nested && i % 20 ? `f${i - i % 20}` : 'root'
    folders.push({ id: `f${i}`, name: `Project ${i * 797 % count}`, parentId, systemRole: null })
  }
  return { folders, chatsFolderId: 'root', archiveFolderId: 'archive', pinnedItems: [] }
}

function measure(sidebar: SidebarState): number {
  const batch = (runs: number) => {
    const start = performance.now()
    for (let i = 0; i < runs; i++) {
      const outline = folderOutline(sidebar, true)
      if (outline.length !== sidebar.folders.length - 1) throw new Error('Incomplete outline')
    }
    return performance.now() - start
  }

  // Warm up and amortize coarse clocks over multiple calls for small inputs.
  let runs = 1
  while (batch(runs) < 32) runs *= 2
  batch(runs)
  const samples = Array.from({ length: 7 }, () => batch(runs) / runs)
  return samples.sort((a, b) => a - b)[3]!
}

for (const count of [50, 500, 2000, 5000]) {
  for (const nested of [true, false]) {
    const median = measure(fixture(count, nested))
    console.log(count, nested ? 'nested' : 'flat', `${median.toFixed(3)} ms/call`)
  }
}
