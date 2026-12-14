import { EXPORT_FORMAT_FILES, exportFileName, nativeExportFormat, type FileExportFormat } from '@pulpo/contracts/doc-kinds'
import type { FileNode } from '@pulpo/contracts'
import { mediaMimeType } from '@pulpo/client-core/files'
import { useNavigation } from '@react-navigation/native'
import type { NativeStackNavigationProp } from '@react-navigation/native-stack'
import * as Sharing from 'expo-sharing'
import { useCallback } from 'react'
import { Alert } from 'react-native'
import { create } from 'zustand'
import type { RootStackParamList } from '../../mockup5/src/navigation'
import { openAttachmentFile } from '../../native/openFile'
import { downloadFile, downloadOfficeExport, fetchDocMarkdown, fetchFileNode, markdownExportFile } from './api'
import { filesErrorMessage } from './display'
import { fileOpenTarget } from './itemActions'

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

/** Opens audio in Pulpo and other uploaded files in their native preview. */
export async function previewUploadedFile(node: FileNode, navigation: NativeStackNavigationProp<RootStackParamList>): Promise<void> {
  const target = fileOpenTarget(node)
  if (target.type === 'office') return navigation.push('FileOfficePreview', { fileId: target.id, name: target.name })
  const file = await withDownload(node.id, () => downloadFile(node))
  const mimeType = mediaMimeType(node.name, node.mimeType)
  if (mimeType?.startsWith('audio/')) navigation.push('AudioPreview', { uri: file.uri, name: node.name, mimeType })
  else await openAttachmentFile(file.uri, node.name, node.mimeType ?? undefined)
}

/** Shares an upload, a server-rendered Office export, or the open note’s Markdown. */
export async function shareFileItem(node: FileNode, markdown?: string, format: FileExportFormat = 'native', sheet?: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing isn’t available on this device.')
  if (node.kind === 'doc' && node.docKind && node.docKind !== 'markdown') {
    const ext = format === 'native' ? nativeExportFormat(node.docKind) : format
    const name = exportFileName(node.name, node.docKind, format)
    const file = await downloadOfficeExport(node.id, name, format, sheet)
    const uti: Record<string, string> = { docx: 'org.openxmlformats.wordprocessingml.document', xlsx: 'org.openxmlformats.spreadsheetml.sheet', pptx: 'org.openxmlformats.presentationml.presentation', pdf: 'com.adobe.pdf', csv: 'public.comma-separated-values-text', md: 'net.daringfireball.markdown', html: 'public.html', txt: 'public.plain-text' }
    await Sharing.shareAsync(file.uri, { mimeType: EXPORT_FORMAT_FILES[ext].mimeType, UTI: uti[ext], dialogTitle: name })
    return
  }
  if (node.kind === 'doc') {
    const text = markdown ?? (await fetchDocMarkdown(node.id)).markdown
    const file = markdownExportFile(node.name, text)
    await Sharing.shareAsync(file.uri, { mimeType: 'text/markdown', UTI: 'net.daringfireball.markdown', dialogTitle: node.name })
    return
  }
  const file = await withDownload(node.id, () => downloadFile(node))
  await Sharing.shareAsync(file.uri, { mimeType: node.mimeType ?? undefined, dialogTitle: node.name })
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
        case 'unavailable': Alert.alert('Can’t open this item', target.reason); return
        case 'file': {
          const file = target.node ?? (await fetchFileNode(target.id)).node
          await previewUploadedFile(file, navigation)
        }
      }
    } catch (error) {
      Alert.alert(`Couldn’t open “${node.name}”`, filesErrorMessage(error, node.name))
    }
  }, [navigation])
}
