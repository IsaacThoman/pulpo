import {
  exportFileName,
  type DocKind,
  type FileChangeProposalDiff,
  type FileChangesResponse,
  type FileConversionPreview,
  type FileExportFormat,
  type FileFolderLayout,
  type FileImportPreview,
  type FileImportResult,
  type FileListing,
  type FileNode,
  type FileOriginalVersion,
  type FileUploadReservation,
  type ImportOfficeFile,
  type MoveFileNodes,
  type UpdateFileFolderLayout,
  type UpdateFileNode,
} from '@pulpo/contracts'
import { formatAttachmentSizeLimit } from '@pulpo/client-core'
import { ApiError, apiDownloadUrl, apiRequest, authenticatedFetch, downloadApiFile, fetchApiBlob } from '@/lib/api'
import { uit } from '@/i18n/ui'
import { useAuth } from '@/stores/auth'
import { nodeDocKind } from './file-display'

// Every Files query starts with ['files', userId] so the 'files' realtime scope refreshes them all.
export const filesQueryKey = (userId: string | undefined) => ['files', userId] as const
export const folderQueryKey = (userId: string | undefined, folderId: string | null) =>
  [...filesQueryKey(userId), 'folder', folderId ?? 'root'] as const
export const folderLayoutQueryKey = (userId: string | undefined, folderId: string | null) =>
  [...filesQueryKey(userId), 'layout', folderId ?? 'root'] as const

export function fetchFolderLayout(folderId: string | null): Promise<FileFolderLayout> {
  return apiRequest<FileFolderLayout>(folderId ? `/api/files/layout?folderId=${encodeURIComponent(folderId)}` : '/api/files/layout')
}

export function updateFolderLayout(input: UpdateFileFolderLayout): Promise<FileFolderLayout> {
  return apiRequest<FileFolderLayout>('/api/files/layout', { method: 'PATCH', body: input })
}

export function fetchFolder(folderId: string | null): Promise<FileListing> {
  return apiRequest<FileListing>(folderId ? `/api/files?parentId=${encodeURIComponent(folderId)}` : '/api/files')
}

export function createFolder(parentId: string | null, name: string): Promise<FileNode> {
  return apiRequest<FileNode>('/api/files/folders', { method: 'POST', body: { parentId, name } })
}

export const fileNodeQueryKey = (userId: string | undefined, id: string) => [...filesQueryKey(userId), 'node', id] as const

export function fetchFileNode(id: string): Promise<{ node: FileNode; ancestors: FileNode[] }> {
  return apiRequest<{ node: FileNode; ancestors: FileNode[] }>(`/api/files/${id}`)
}

/**
 * A new live document. Markdown requests leave `docKind` out, as older servers expect; other kinds
 * need a server that lists them in `officeDocKinds`, and a name with the kind's extension.
 */
export function createDoc(parentId: string | null, name: string, options: { docKind?: DocKind; markdown?: string } = {}): Promise<FileNode> {
  const docKind = options.docKind === 'markdown' ? undefined : options.docKind
  return apiRequest<FileNode>('/api/files/docs', { method: 'POST', body: { parentId, name, docKind, markdown: options.markdown } })
}

/** A web page saved as a document; the server fetches it with the providers the agent's web_fetch uses. */
export function importFromUrl(parentId: string | null, url: string): Promise<FileNode> {
  return apiRequest<FileNode>('/api/files/import-url', { method: 'POST', body: { parentId, url } })
}

export { normalizeImportUrl } from '@pulpo/client-core/files'

/** Dry run of making an uploaded Markdown file editable; nothing changes on the server. */
export function fetchConversionPreview(id: string): Promise<FileConversionPreview> {
  return apiRequest<FileConversionPreview>(`/api/files/${id}/conversion`)
}

/** Makes an uploaded Markdown file an editable document. */
export function convertToDoc(id: string): Promise<FileNode> {
  return apiRequest<FileNode>(`/api/files/${id}/convert`, { method: 'POST' })
}

/** Saves bytes under `name` with the browser's download (a native Save dialog in the desktop app). */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

/** An open editor exports its local snapshot, including offline edits; the browser fetches others. */
export async function downloadDocMarkdown(node: Pick<FileNode, 'id' | 'name'>, snapshot?: string): Promise<void> {
  const markdown = snapshot ?? (await apiRequest<{ name: string; markdown: string }>(`/api/files/${node.id}/markdown`)).markdown
  saveBlob(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }), exportFileName(node.name, 'markdown', 'md'))
}

export function fileExportPath(id: string, format: FileExportFormat, sheet?: string): string {
  const query = new URLSearchParams({ format })
  if (sheet) query.set('sheet', sheet)
  return `/api/files/${id}/export?${query}`
}

/**
 * Downloads a live document in `format`, converted by the server from its current state. `native`
 * is the kind's own file (.docx, .xlsx, .pptx, .md).
 */
export async function downloadDocExport(node: Pick<FileNode, 'id' | 'name'>, kind: DocKind, format: FileExportFormat, options: { sheet?: string } = {}): Promise<void> {
  const blob = await fetchApiBlob(fileExportPath(node.id, format, options.sheet))
  saveBlob(blob, exportFileName(node.name, kind, format))
}

/**
 * Downloads any live document in its own format: Markdown as text (which every server can send),
 * Office documents as their .docx, .xlsx, or .pptx file.
 */
export function downloadDoc(node: Pick<FileNode, 'id' | 'name'> & { docKind?: DocKind | null }): Promise<void> {
  const kind = nodeDocKind(node)
  return kind === 'markdown' ? downloadDocMarkdown(node) : downloadDocExport(node, kind, 'native')
}

// An original is immutable. Editing a slide invalidates Files, but cannot change its upload.
export const fileOriginalQueryKey = (userId: string | undefined, id: string) => ['file-original', userId, id] as const

/** The upload a live Office document was imported from, while the server keeps it; null when there is none. */
export async function fetchOriginalVersion(id: string): Promise<FileOriginalVersion | null> {
  try {
    return await apiRequest<FileOriginalVersion | null>(`/api/files/${id}/original`)
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return null
    throw cause
  }
}

/** Downloads the upload a live Office document was imported from, under its own name. */
export async function downloadOriginalVersion(id: string, original: Pick<FileOriginalVersion, 'name'>): Promise<void> {
  saveBlob(await fetchApiBlob(`/api/files/${id}/original/content`), original.name)
}

/** Puts the upload a live Office document was imported from back beside it, as an ordinary file. */
export function restoreOriginalVersion(id: string): Promise<FileNode> {
  return apiRequest<FileNode>(`/api/files/${id}/original/restore`, { method: 'POST' })
}

/** Dry run of Edit on an uploaded Office file: what it becomes and what the import changes. */
export function fetchImportPreview(id: string, signal?: AbortSignal): Promise<FileImportPreview> {
  return apiRequest<FileImportPreview>(`/api/files/${id}/import-preview`, signal ? { signal } : undefined)
}

/** Turns an uploaded Office file into a live document in place (same id), keeping the upload as a version. */
export function importOfficeFile(id: string, input: ImportOfficeFile = {}): Promise<FileImportResult> {
  return apiRequest<FileImportResult>(`/api/files/${id}/import`, { method: 'POST', body: input })
}

export function updateFileNode(id: string, input: UpdateFileNode): Promise<FileNode> {
  return apiRequest<FileNode>(`/api/files/${id}`, { method: 'PATCH', body: input })
}

export function trashFileNode(id: string): Promise<void> {
  return apiRequest<void>(`/api/files/${id}/trash`, { method: 'POST' })
}

export function restoreFileNode(id: string): Promise<FileNode> {
  return apiRequest<FileNode>(`/api/files/${id}/restore`, { method: 'POST' })
}

export function deleteFileNode(id: string): Promise<void> {
  return apiRequest<void>(`/api/files/${id}`, { method: 'DELETE' })
}

// Batch operations change every listed item or none of them.
export async function moveFileNodes(items: MoveFileNodes['items']): Promise<FileNode[]> {
  return (await apiRequest<{ nodes: FileNode[] }>('/api/files/batch/move', { method: 'POST', body: { items } })).nodes
}

export async function copyFileNodes(ids: string[], parentId: string | null): Promise<FileNode[]> {
  return (await apiRequest<{ nodes: FileNode[] }>('/api/files/batch/copy', { method: 'POST', body: { ids, parentId } })).nodes
}

/** Returns the ids that became trash entries; a folder's selected contents travel with it. */
export async function trashFileNodes(ids: string[]): Promise<string[]> {
  return (await apiRequest<{ ids: string[] }>('/api/files/batch/trash', { method: 'POST', body: { ids } })).ids
}

export async function restoreFileNodes(ids: string[]): Promise<FileNode[]> {
  return (await apiRequest<{ nodes: FileNode[] }>('/api/files/batch/restore', { method: 'POST', body: { ids } })).nodes
}

export function deleteFileNodes(ids: string[]): Promise<void> {
  return apiRequest<void>('/api/files/batch/delete', { method: 'POST', body: { ids } })
}

/** Reserve → PUT bytes → confirm. A failed upload releases its reservation so the name and quota free up. */
export async function uploadFile(parentId: string | null, file: File): Promise<FileNode> {
  const maxBytes = useAuth.getState().maxAttachmentBytes
  if (file.size > maxBytes) throw new Error(uit`${file.name} is larger than the ${formatAttachmentSizeLimit(maxBytes)} upload limit`)
  const mimeType = file.type || 'application/octet-stream'
  const reservation = await apiRequest<FileUploadReservation>('/api/files/uploads', {
    method: 'POST',
    body: { parentId, name: file.name, mimeType, sizeBytes: file.size },
  })
  try {
    const upload = await authenticatedFetch(reservation.uploadUrl, {
      method: 'PUT',
      body: file,
      headers: reservation.uploadHeaders,
      credentials: reservation.uploadUrl.startsWith('/api/') ? 'include' : 'omit',
    })
    if (!upload.ok) throw new ApiError(upload.status, 'file_upload_failed', uit`Upload failed (${upload.status})`)
    return await apiRequest<FileNode>(`/api/files/${reservation.node.id}/confirm`, { method: 'POST' })
  } catch (error) {
    void deleteFileNode(reservation.node.id).catch(() => undefined)
    throw error
  }
}

export async function fileUrl(node: FileNode, signal?: AbortSignal): Promise<string> {
  return (await apiRequest<{ url: string }>(`/api/files/${node.id}/download`, { signal })).url
}

/**
 * A URL an audio or video element can stream with range requests on its own: signed, so it needs
 * neither the session cookie nor the desktop app's bearer header, and typed as playable media.
 */
export async function fileStreamUrl(node: FileNode): Promise<string> {
  return apiDownloadUrl((await apiRequest<{ url: string }>(`/api/files/${node.id}/stream-url`)).url)
}

/** Local-driver URLs are API routes that need the session; object-store URLs are presigned. */
export const isApiUrl = (url: string) => url.startsWith('/api/')

export async function downloadFile(node: FileNode): Promise<void> {
  const url = await fileUrl(node)
  if (isApiUrl(url)) return downloadApiFile(url, node.name)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = node.name
  anchor.rel = 'noopener'
  anchor.click()
}

export async function fetchFileBlob(node: FileNode, signal?: AbortSignal): Promise<Blob> {
  const url = await fileUrl(node, signal)
  if (isApiUrl(url)) return fetchApiBlob(url, { signal })
  const response = await fetch(url, { signal })
  if (!response.ok) throw new ApiError(response.status, 'file_download_failed', uit`Download failed (${response.status})`)
  return response.blob()
}

/** Every reply's list of Files changes; under the Files prefix so Files updates refresh them. */
export const allFileChangesQueryKey = (userId: string | undefined) => [...filesQueryKey(userId), 'changes'] as const
export const fileChangesQueryKey = (userId: string | undefined, responseId: string) =>
  [...allFileChangesQueryKey(userId), responseId] as const

export function fetchFileChanges(responseId: string): Promise<FileChangesResponse> {
  return apiRequest<FileChangesResponse>(`/api/responses/${responseId}/file-changes`)
}

/**
 * Acts on all of a reply's changes: `undo`/`redo` its Write-mode changes, `accept`/`reject` its
 * pending suggestions. Undo and redo fail with `file_changes_conflict` when items changed since.
 */
export function updateFileChanges(responseId: string, action: 'undo' | 'redo' | 'accept' | 'reject'): Promise<FileChangesResponse> {
  return apiRequest<FileChangesResponse>(`/api/responses/${responseId}/file-changes/${action}`, { method: 'POST' })
}

/** Accepts or rejects one suggested change (for a document, all of its suggestions from that reply). */
export function resolveFileChange(changeId: string, action: 'accept' | 'reject'): Promise<FileChangesResponse> {
  return apiRequest<FileChangesResponse>(`/api/file-changes/${changeId}/${action}`, { method: 'POST' })
}

export const fileChangeDiffQueryKey = (userId: string | undefined, changeId: string) =>
  [...allFileChangesQueryKey(userId), 'diff', changeId] as const

/** Fetches a bounded, paginated structured diff for a spreadsheet or presentation proposal. */
export function fetchFileChangeDiff(
  changeId: string,
  options: { offset?: number; limit?: number } = {},
): Promise<FileChangeProposalDiff> {
  const query = new URLSearchParams()
  if (options.offset) query.set('offset', String(options.offset))
  if (options.limit) query.set('limit', String(options.limit))
  const suffix = query.toString() ? `?${query}` : ''
  return apiRequest<FileChangeProposalDiff>(`/api/file-changes/${changeId}/diff${suffix}`)
}

/** Accepts or rejects an item an agent suggested creating; rejecting deletes it (`node` is then null). */
export async function resolveFileSuggestion(id: string, action: 'accept' | 'reject'): Promise<FileNode | null> {
  return (await apiRequest<{ node: FileNode | null }>(`/api/files/${id}/suggestion/${action}`, { method: 'POST' })).node
}
