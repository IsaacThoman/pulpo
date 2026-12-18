import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import type { DocKind } from '@pulpo/contracts'
import { filesQueryKey } from '@/features/files/api'
import { useFileToasts } from '@/features/files/browser/toasts'
import { filesErrorMessage } from '@/features/files/file-display'
import { createNewDoc } from '@/features/files/new-docs'
import { useNewDocKinds } from '@/features/office/kinds'
import { queryClient } from '@/lib/query-client'
import type { DesktopCommand } from '@/lib/runtime'
import { useAuth } from '@/stores/auth'

const COMMAND_KINDS: Partial<Record<DesktopCommand, DocKind>> = {
  'files-new-document': 'document',
  'files-new-spreadsheet': 'spreadsheet',
  'files-new-presentation': 'presentation',
  'files-new-markdown': 'markdown',
}

/**
 * The desktop File menu's New Document, Spreadsheet, Presentation, and Markdown Note: offered for
 * the kinds the signed-in server hosts while Files is on. Each creates an untitled document in My
 * files and opens it, as the sidebar's New menu does.
 */
export function DesktopNewFileMenu() {
  const filesEnabled = useAuth((state) => state.filesEnabled)
  const userId = useAuth((state) => state.user?.id)
  const kinds = useNewDocKinds()
  const navigate = useNavigate()
  const offered = filesEnabled && userId ? kinds : null

  useEffect(() => {
    const desktop = window.pulpoDesktop
    if (!desktop) return
    void desktop.setNewFileMenu?.(offered ? [...offered] : [])
    if (!offered) return
    const stop = desktop.onCommand((command) => {
      const kind = COMMAND_KINDS[command]
      if (!kind || !offered.includes(kind)) return
      void createNewDoc(null, kind).then(
        async (node) => {
          await queryClient.invalidateQueries({ queryKey: filesQueryKey(userId) })
          navigate(`/files/d/${node.id}`)
        },
        (cause: unknown) => useFileToasts.getState().show({ message: filesErrorMessage(cause), tone: 'error' }),
      )
    })
    return () => {
      stop()
      void desktop.setNewFileMenu?.([])
    }
  }, [offered, userId, navigate])
  return null
}
