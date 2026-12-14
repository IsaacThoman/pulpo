import { Platform } from 'react-native'
import { ApiError, isNetworkError } from '../../api/client'
import { showAlert } from '../../platform/materialActions'
import { showSnackbar } from '../../platform/snackbar'

/** Why Pulpo couldn't be reached, in words for the person using the app rather than the exception's. */
export function connectionFailureMessage(title: string, error: unknown): string {
  if (error instanceof ApiError && error.code === 'request_timeout') return `${title}. Pulpo didn’t respond in time.`
  if (error instanceof ApiError) return `${title}. Pulpo ran into a problem.`
  return `${title}. Check your connection.`
}

/**
 * Reports a chat action that failed. On Android, not reaching Pulpo is a passing problem: a snackbar
 * says so and offers Retry where the action can be repeated. Other failures, which need reading,
 * and every failure on iOS, keep the dialog with the server's explanation.
 */
export function reportChatFailure(title: string, error: unknown, retry?: () => void): void {
  if (Platform.OS === 'android' && isNetworkError(error)) {
    showSnackbar({ message: connectionFailureMessage(title, error), ...(retry ? { actionLabel: 'Retry', onAction: retry } : null) })
    return
  }
  showAlert(title, error instanceof Error ? error.message : undefined)
}
