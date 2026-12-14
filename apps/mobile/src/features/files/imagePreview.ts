import { create } from 'zustand'
import type { AttachmentImagePreviewItem } from '../../components/AttachmentImageViewer'

/** Image types Android's image view decodes, which the in-app viewer can show. */
const VIEWABLE_IMAGE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
}

/** The image type of a file the in-app viewer can show, or null for anything else. */
export function viewableImageType(name: string, mimeType?: string | null): string | null {
  const given = (mimeType ?? '').toLowerCase()
  if (Object.values(VIEWABLE_IMAGE_TYPES).includes(given)) return given
  if (given && given !== 'application/octet-stream' && !given.startsWith('image/')) return null
  const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''
  return VIEWABLE_IMAGE_TYPES[extension] ?? null
}

/** An image file from Files or a chat's file changes, open in the in-app viewer (Android). */
export const useFileImagePreview = create<{ item: AttachmentImagePreviewItem | null }>(() => ({ item: null }))

export function openFileImagePreview(uri: string, name: string, mimeType: string): void {
  useFileImagePreview.setState({ item: { id: uri, name, uri, mimeType } })
}

export function closeFileImagePreview(): void {
  useFileImagePreview.setState({ item: null })
}
