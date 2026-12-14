import type { FileNode } from '@pulpo/contracts'
import { mediaMimeType } from '@pulpo/client-core/files'
import { useNavigation } from '@react-navigation/native'
import type { NativeStackNavigationProp } from '@react-navigation/native-stack'
import { File } from 'expo-file-system'
import * as Sharing from 'expo-sharing'
import { useCallback } from 'react'
import { Alert, Platform } from 'react-native'
import { create } from 'zustand'
import type { RootStackParamList } from '../../mockup5/src/navigation'
import { AttachmentPreviewError } from '../../native/attachmentPreview'
import { openAttachmentFile } from '../../native/openFile'
import { shareLocalFile } from '../../native/shareFile'
import { showAlert } from '../../platform/materialActions'
import { downloadFile, fetchDocMarkdown, fetchFileNode, markdownExportFile } from './api'
import { filesErrorMessage } from './display'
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
 * Opens a file already on the device: audio in Pulpo, and on Android text, code and Markdown too;
 * everything else in the system's preview (iOS) or another app (Android).
 */
export async function openLocalFile(
  navigation: NativeStackNavigationProp<RootStackParamList>,
  uri: string,
  name: string,
  mimeType?: string,
): Promise<void> {
  const media = mediaMimeType(name, mimeType)
  if (media?.startsWith('audio/')) navigation.push('AudioPreview', { uri, name, mimeType: media })
  else if (Platform.OS === 'android' && textPreviewKind(name, mimeType, localFileSize(uri))) navigation.push('TextPreview', { uri, name, mimeType })
  else await openAttachmentFile(uri, name, mimeType)
}

/** Opens an uploaded file the way `openLocalFile` does, once it is downloaded. */
export async function previewUploadedFile(node: FileNode, navigation: NativeStackNavigationProp<RootStackParamList>): Promise<void> {
  const file = await withDownload(node.id, () => downloadFile(node))
  await openLocalFile(navigation, file.uri, node.name, node.mimeType ?? undefined)
}

/** Shares an uploaded file's bytes, or a document's Markdown (`markdown` from an open editor wins). */
export async function shareFileItem(node: FileNode, markdown?: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing isn’t available on this device.')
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

/** Opens any Files item the way the web does: folders and documents in their screens, files in a viewer. */
export function useOpenFileItem() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>()
  return useCallback(async (node: FileNode) => {
    const target = fileOpenTarget(node)
    try {
      switch (target.type) {
        case 'folder': navigation.push('FilesFolder', { folderId: target.id, name: target.name }); return
        case 'document': navigation.push('FileDocument', { fileId: target.id, name: target.name }); return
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
      Alert.alert(`Couldn’t open “${node.name}”`, filesErrorMessage(error, node.name))
    }
  }, [navigation])
}
