import { EXPORT_FORMAT_FILES, exportFileName, nativeExportFormat, type FileExportFormat } from '@pulpo/contracts/doc-kinds'
import type { FileNode } from '@pulpo/contracts'
import { mediaMimeType } from '@pulpo/client-core/files'
import { useNavigation } from '@react-navigation/native'
import type { NativeStackNavigationProp } from '@react-navigation/native-stack'
import { File } from 'expo-file-system'
import * as Sharing from 'expo-sharing'
import { useCallback } from 'react'
import { Platform } from 'react-native'
import { create } from 'zustand'
import type { RootStackParamList } from '../../mockup5/src/navigation'
import { AttachmentPreviewError } from '../../native/attachmentPreview'
import { saveFileToDevice, saveImageToPhotos } from '../../native/fileSaving'
import { openAttachmentFile } from '../../native/openFile'
import { shareLocalFile, shareLocalFiles } from '../../native/shareFile'
import { showAlert } from '../../platform/materialActions'
import { showSnackbar } from '../../platform/snackbar'
import { downloadFile, downloadOfficeExport, fetchDocMarkdown, fetchFileNode, markdownExportFile } from './api'
import { filesErrorMessage } from './display'
import { openFileImagePreview, viewableImageType } from './imagePreview'
import { fileOpenTarget } from './itemActions'
import { textPreviewKind } from './textPreview'

/** Uploaded files being fetched to open or share, so their rows can show progress. */
export const useFileDownloads = create<{ active: Record<string, true>; set: (id: string, active: boolean) => void }>((set) => ({
  active: {},
  set: (id, active) => set((state) => {
    const next = { ...state.active }
    if (active) next[id] = true
    else delete next[id]
    return { active: next }
  }),
}))

async function withDownload<T>(id: string, task: () => Promise<T>): Promise<T> {
  useFileDownloads.getState().set(id, true)
  try {
    return await task()
  } finally {
    useFileDownloads.getState().set(id, false)
  }
}

function localFileSize(uri: string): number {
  try {
    return new File(uri).size
  } catch {
    return 0
  }
}

/**
 * Opens a file already on the device: audio in Pulpo, and on Android images, text, code and
 * Markdown too; everything else in the system's preview (iOS) or another app (Android).
 */
export async function openLocalFile(
  navigation: NativeStackNavigationProp<RootStackParamList>,
  uri: string,
  name: string,
  mimeType?: string,
): Promise<void> {
  const media = mediaMimeType(name, mimeType)
  const image = Platform.OS === 'android' ? viewableImageType(name, mimeType) : null
  if (media?.startsWith('audio/')) navigation.push('AudioPreview', { uri, name, mimeType: media })
  else if (image) openFileImagePreview(uri, name, image)
  else if (Platform.OS === 'android' && textPreviewKind(name, mimeType, localFileSize(uri))) navigation.push('TextPreview', { uri, name, mimeType })
  else await openAttachmentFile(uri, name, mimeType)
}

/** Opens an uploaded file the way `openLocalFile` does, once it is downloaded. */
export async function previewUploadedFile(node: FileNode, navigation: NativeStackNavigationProp<RootStackParamList>): Promise<void> {
  const target = fileOpenTarget(node)
  if (target.type === 'office') return navigation.push('FileOfficePreview', { fileId: target.id, name: target.name })
  const file = await withDownload(node.id, () => downloadFile(node))
  await openLocalFile(navigation, file.uri, node.name, node.mimeType ?? undefined)
}

/** Shares an upload, a server-rendered Office export, or the open note’s Markdown. */
export async function shareFileItem(node: FileNode, markdown?: string, format: FileExportFormat = 'native', sheet?: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing isn’t available on this device.')
  if (node.kind === 'doc' && node.docKind && node.docKind !== 'markdown') {
    const ext = format === 'native' ? nativeExportFormat(node.docKind) : format
    const name = exportFileName(node.name, node.docKind, format)
    const file = await downloadOfficeExport(node.id, name, format, sheet)
    const uti: Record<string, string> = { docx: 'org.openxmlformats.wordprocessingml.document', xlsx: 'org.openxmlformats.spreadsheetml.sheet', pptx: 'org.openxmlformats.presentationml.presentation', pdf: 'com.adobe.pdf', csv: 'public.comma-separated-values-text', md: 'net.daringfireball.markdown', html: 'public.html', txt: 'public.plain-text' }
    if (Platform.OS === 'android') await shareLocalFile(file.uri, name, EXPORT_FORMAT_FILES[ext].mimeType)
    else await Sharing.shareAsync(file.uri, { mimeType: EXPORT_FORMAT_FILES[ext].mimeType, UTI: uti[ext], dialogTitle: name })
    return
  }
  if (node.kind === 'doc') {
    const text = markdown ?? (await fetchDocMarkdown(node.id)).markdown
    const file = markdownExportFile(node.name, text)
    if (Platform.OS === 'android') await shareLocalFile(file.uri, node.name, 'text/markdown')
    else await Sharing.shareAsync(file.uri, { mimeType: 'text/markdown', UTI: 'net.daringfireball.markdown', dialogTitle: node.name })
    return
  }
  const file = await withDownload(node.id, () => downloadFile(node))
  await shareLocalFile(file.uri, node.name, node.mimeType ?? undefined)
}

/** Android: one share sheet for several uploaded files. */
export async function shareFileItems(nodes: readonly FileNode[]): Promise<void> {
  const files = await Promise.all(nodes.map((node) => withDownload(node.id, () => downloadFile(node))))
  const title = nodes.length === 1 ? nodes[0]!.name : `Share ${nodes.length} files`
  await shareLocalFiles(files.map((file, index) => ({ uri: file.uri, name: nodes[index]!.name, mimeType: nodes[index]!.mimeType ?? undefined })), title)
}

/**
 * Android: keeps copies of uploaded files on the phone, in the gallery or in Downloads (or, before
 * Android 10, where the user picks), and says where with a snackbar. Resolves how many were saved.
 */
export async function saveFileItems(nodes: readonly FileNode[], place: 'gallery' | 'device'): Promise<number> {
  let saved = 0
  let opened: { uri: string; node: FileNode } | null = null
  for (const node of nodes) {
    const file = await withDownload(node.id, () => downloadFile(node))
    const mimeType = node.mimeType ?? undefined
    if (place === 'gallery') {
      await saveImageToPhotos(file.uri, node.name, mimeType)
      saved += 1
      continue
    }
    const copy = await saveFileToDevice(file.uri, node.name, mimeType)
    if (!copy) continue
    saved += 1
    if (copy.place === 'downloads') opened = { uri: copy.uri, node }
  }
  if (!saved) return 0
  const what = saved === 1 ? '' : ` ${saved} files`
  if (place === 'gallery') showSnackbar({ message: `Saved${what} to gallery` })
  else if (!opened) showSnackbar({ message: saved === 1 ? 'File saved' : `Saved ${saved} files` })
  else if (saved > 1) showSnackbar({ message: `Saved${what} to Downloads` })
  else {
    const { uri, node } = opened
    showSnackbar({
      message: 'Saved to Downloads',
      actionLabel: 'Open',
      onAction: () => {
        void openAttachmentFile(uri, node.name, node.mimeType ?? undefined)
          .catch((error) => showAlert('Can’t open file', error instanceof Error ? error.message : undefined))
      },
    })
  }
  return saved
}

/** Opens any Files item the way the web does: folders and documents in their screens, files in a viewer. */
export function useOpenFileItem() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>()
  return useCallback(async (node: FileNode) => {
    const target = fileOpenTarget(node)
    try {
      switch (target.type) {
        case 'folder': navigation.push('FilesFolder', { folderId: target.id, name: target.name }); return
        case 'document': navigation.push('FileDocument', { fileId: target.id, name: target.name }); return
        case 'office': navigation.push('FileOfficePreview', { fileId: target.id, name: target.name }); return
        case 'markdown': navigation.push('FileMarkdown', { fileId: target.id, name: target.name }); return
        case 'quiz': navigation.push('FileQuiz', { fileId: target.id, name: target.name }); return
        // Back to the one chat screen, which opens the chat (pushing would stack a second one).
        case 'chat': navigation.popTo('Chat', { chatId: target.id }); return
        case 'unavailable': showAlert('Can’t open this item', target.reason); return
        case 'file': {
          const file = target.node ?? (await fetchFileNode(target.id)).node
          await previewUploadedFile(file, navigation)
        }
      }
    } catch (error) {
      if (Platform.OS === 'android' && error instanceof AttachmentPreviewError) {
        const message = error.code === 'ERR_ATTACHMENT_PREVIEW_UNSUPPORTED'
          ? `No other app on this device can open “${node.name}”. You can share it instead.`
          : `“${node.name}” couldn’t be opened. You can share it instead.`
        showAlert('Can’t open file', message, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Share', onPress: () => { void shareFileItem(node).catch((cause) => showAlert('Couldn’t share', filesErrorMessage(cause, node.name))) } },
        ])
        return
      }
      showAlert(`Couldn’t open “${node.name}”`, filesErrorMessage(error, node.name))
    }
  }, [navigation])
}
