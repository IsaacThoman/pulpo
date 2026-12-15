import { getContentUriAsync } from 'expo-file-system/legacy'

/**
 * A local file as a content URI another app can be granted read access to. Android refuses to
 * hand file:// paths to other apps, and remote addresses would carry the session to them.
 */
export async function androidContentUri(uri: string): Promise<string> {
  if (uri.startsWith('content://')) return uri
  if (!uri.startsWith('file://')) throw new Error('Download the attachment before opening it.')
  return getContentUriAsync(uri)
}
