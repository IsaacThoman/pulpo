import type { QueryClient } from '@tanstack/react-query'
import { registerPickerRecovery } from '../../native/pickerRecovery'
import type { PulpoSocket } from '../../providers/realtimeStore'
import { registerAccountCleanup } from '../../store/accountCleanup'
import { useSessionStore } from '../../store/session'
import { clearMarkdownExports } from './api'
import { filesCapability } from './availability'
import { bindMobileDocSocket, closeDocSessions } from './doc/accountSessions'
import { filesErrorMessage } from './display'
import { useFilesToasts } from './toasts'
import { clearUploads, enqueueUploads, pickedPhotoUploads, resumeUploads } from './uploads'

// Signing out closes the account's documents, forgets its queued uploads, and removes exports.
registerAccountCleanup(async (namespace) => {
  await closeDocSessions(namespace)
  await clearUploads(namespace)
  clearMarkdownExports()
})

/**
 * Files on the account's realtime socket: documents sync over it, and uploads that waited for a
 * connection (or for an administrator to turn Files back on) resume whenever it (re)connects.
 * On Android, photos taken or picked for Files while Android ended Pulpo are uploaded too.
 */
export function bindMobileFilesSocket(namespace: string, socket: PulpoSocket, queryClient: QueryClient): () => void {
  const unbindDocs = bindMobileDocSocket(namespace, socket)
  const unregisterPickerRecovery = registerPickerRecovery({
    accepts: (target) => target.kind === 'files' && target.namespace === namespace,
    deliver: (target, assets) => {
      if (target.kind !== 'files') return
      const uploads = pickedPhotoUploads(assets)
      void enqueueUploads(namespace, target.folderId, uploads, queryClient).then(
        () => useFilesToasts.getState().show({ message: uploads.length === 1 ? `Uploading “${uploads[0]!.name}”…` : `Uploading ${uploads.length} files…` }),
        (error) => useFilesToasts.getState().show({ message: `Couldn’t add files: ${filesErrorMessage(error)}`, tone: 'error' }),
      )
    },
  })
  const resume = () => { void resumeUploads(namespace, queryClient).catch(() => undefined) }
  socket.on('connect', resume)
  let enabled = filesCapability(useSessionStore.getState().config).enabled
  const unsubscribe = useSessionStore.subscribe((state) => {
    const next = filesCapability(state.config).enabled
    if (next && !enabled && socket.connected) resume()
    enabled = next
  })
  return () => {
    socket.off('connect', resume)
    unsubscribe()
    unregisterPickerRecovery()
    unbindDocs()
  }
}
