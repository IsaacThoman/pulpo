import { ApiError, isNetworkError } from '../../../api/client';
import { SESSION_EXPIRED_ERROR, SESSION_LOAD_ERROR, SESSION_STORAGE_ERROR } from '../../../store/sessionErrors';

/** What the sign-in screen says about the stored session or the server before the user does anything. */
export type AuthNotice = { message: string; canRetry: boolean };

/** The server as the user knows it: its host, without the scheme. */
export function serverName(instanceUrl: string): string {
  try {
    return new URL(instanceUrl).host;
  } catch {
    return instanceUrl;
  }
}

function unreachableMessage(instanceUrl: string): string {
  return `Can’t reach ${serverName(instanceUrl)}. Check your connection and try again.`;
}

export function sessionNotice({ error, configLoaded, instanceUrl }: { error: string | null; configLoaded: boolean; instanceUrl: string }): AuthNotice | null {
  if (!error) return null;
  if (error === SESSION_EXPIRED_ERROR) return { message: error, canRetry: false };
  if (error === SESSION_STORAGE_ERROR || error === SESSION_LOAD_ERROR) return { message: 'Your session couldn’t be restored. Sign in again.', canRetry: false };
  // Any other error is left over from a request; it only matters while the instance is still unknown.
  return configLoaded ? null : { message: unreachableMessage(instanceUrl), canRetry: true };
}

/** A failed request in words: the server's own message, or that it could not be reached at all. */
export function authErrorMessage(error: unknown, instanceUrl: string, fallback: string): string {
  if (isNetworkError(error) && !(error instanceof ApiError)) return unreachableMessage(instanceUrl);
  return error instanceof Error ? error.message : fallback;
}
