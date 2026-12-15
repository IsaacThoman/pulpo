import { useEffect } from 'react'
import { announce } from './accessibilityAnnouncement'
import { dismissSnackbar, useCurrentSnackbar } from './snackbar'

/**
 * Rendered once at the app root. iOS draws no snackbar (SnackbarHost.android.tsx does): each
 * message is announced to VoiceOver and then cleared.
 */
export function SnackbarHost() {
  const snackbar = useCurrentSnackbar()
  useEffect(() => {
    if (!snackbar) return
    announce(snackbar.message)
    dismissSnackbar(snackbar.id)
  }, [snackbar])
  return null
}
