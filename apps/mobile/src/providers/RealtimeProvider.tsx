import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { cacheNamespace } from '../data/database'
import { useSessionStore } from '../store/session'
import { useRealtimeStore } from './realtimeStore'
import { acquireRealtimeConnection } from './realtimeConnectionManager'

export function RealtimeProvider({ children }: { children: React.ReactNode }) {
  const sessionStatus = useSessionStore((state) => state.status)
  const token = useSessionStore((state) => state.token)
  const userId = useSessionStore((state) => state.user?.id)
  const instanceUrl = useSessionStore((state) => state.instanceUrl)
  const queryClient = useQueryClient()
  const namespace = userId ? cacheNamespace(instanceUrl, userId) : null
  const snapshotNamespace = useRef(namespace)

  useEffect(() => {
    if (snapshotNamespace.current === namespace) return
    snapshotNamespace.current = namespace
    useRealtimeStore.getState().resetSnapshots()
  }, [namespace])

  useEffect(() => {
    // Pending accounts cannot open realtime. Approval keeps the same token and
    // user ID, so session status must also drive the socket lifecycle.
    if (sessionStatus !== 'authenticated' || !token || !userId || !namespace) {
      useRealtimeStore.getState().setConnectionPhase('idle')
      useRealtimeStore.getState().setSyncError(null)
      return
    }
    // The socket is shared with the Android assistant's headless task (see realtimeConnectionManager).
    return acquireRealtimeConnection({ instanceUrl, token, userId, namespace, queryClient })
  }, [instanceUrl, namespace, queryClient, sessionStatus, token, userId])

  return children
}
