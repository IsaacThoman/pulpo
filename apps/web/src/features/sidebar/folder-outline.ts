import type { SidebarFolder, SidebarState } from '@pulpo/contracts'

const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

/** Move destinations in display order. A selected folder blocks its entire subtree. */
export function folderOutline(state: SidebarState, filesEnabled: boolean, movingIds?: readonly string[]) {
  const moving = new Set(movingIds)
  const children = new Map<string, SidebarFolder[]>()
  let archive: SidebarFolder | undefined
  for (const folder of state.folders) {
    if (folder.id === state.archiveFolderId) archive = folder
    if (folder.parentId === null) continue
    const siblings = children.get(folder.parentId)
    if (siblings) siblings.push(folder)
    else children.set(folder.parentId, [folder])
  }

  const outline: Array<{ folder: SidebarFolder; depth: number; blocked: boolean }> = []
  function walk(siblings: SidebarFolder[] | undefined, depth: number, parentBlocked: boolean) {
    if (!siblings) return
    siblings.sort((a, b) => names.compare(a.name, b.name))
    for (const folder of siblings) {
      const blocked = parentBlocked || moving.has(folder.id)
      outline.push({ folder, depth, blocked })
      walk(children.get(folder.id), depth + 1, blocked)
    }
  }
  walk(children.get(state.chatsFolderId), 0, moving.has(state.chatsFolderId))
  // Without Files, nothing shows what is in Archive, so nothing is moved there.
  if (filesEnabled && archive) walk([archive], 0, false)
  return outline
}
