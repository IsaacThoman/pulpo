export function redirectFileIntent(path: string, enqueue: (uri: string) => void): string {
  try {
    if (new URL(path).protocol !== 'file:') return path
    enqueue(path)
    return '/'
  } catch {
    return path
  }
}

/**
 * Android imports a file opened in Pulpo natively (see incomingFiles), so its `content://` address
 * is no route: the router only has to stay on the app root.
 */
export function redirectContentIntent(path: string): string {
  return path.startsWith('content://') ? '/' : path
}
