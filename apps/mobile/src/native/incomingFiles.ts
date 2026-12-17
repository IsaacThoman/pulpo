import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Crypto from 'expo-crypto'
import { Directory, File, Paths } from 'expo-file-system'
import { Platform } from 'react-native'
import { showAlert } from '../platform/materialActions'
import FileImport from '../../modules/pulpo-file-import'
import { IncomingFileQueue } from '../features/chat/incomingFileQueue'
import { queueIncomingShare } from '../features/chat/incomingShare'
import { cacheNamespace } from '../data/database'
import { useSessionStore } from '../store/session'

export function releaseImportedFile(uri: string) {
  const root = new Directory(Paths.document, 'incoming-files').uri.replace(/\/+$/, '') + '/'
  if (!uri.startsWith(root)) return
  try {
    const file = new File(uri)
    if (file.exists) file.delete()
    // Each import owns exactly one UUID directory.
    const parent = file.parentDirectory
    if (parent.exists && parent.list().length === 0) parent.delete()
  } catch { /* Logout or another cleanup may already have released the copy. */ }
}

function maxImportBytes(): number | null {
  return useSessionStore.getState().config?.limits?.maxAttachmentBytes ?? null
}

/**
 * Android: copies a file picked with the system's document picker into the app's storage on a
 * background thread. Null where the module is missing (an older build).
 */
export const importPickedFile = Platform.OS === 'android' && FileImport
  ? (source: string) => FileImport!.importFile(source, maxImportBytes())
  : null

const STORAGE_KEY = 'pulpo:incoming-files:v1'
export const incomingFiles = new IncomingFileQueue({
  uuid: () => Crypto.randomUUID(),
  load: async () => JSON.parse(await AsyncStorage.getItem(STORAGE_KEY) ?? '[]'),
  save: (items) => AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(items)),
  copy: async (source) => {
    if (!FileImport) throw new Error('File importing requires an updated iOS build of Pulpo.')
    return Platform.OS === 'android'
      ? FileImport.importFile(source, maxImportBytes())
      : FileImport.importFile(source)
  },
  release: (file) => releaseImportedFile(file.uri),
})

function updateIdentity() {
  const session = useSessionStore.getState()
  const namespace = session.status === 'hydrating' ? undefined : session.user && session.status === 'authenticated'
    ? cacheNamespace(session.instanceUrl, session.user.id) : null
  void incomingFiles.setIdentity(namespace).catch(() => undefined)
}
useSessionStore.subscribe(updateIdentity)
updateIdentity()

// Android: what the share sheet and "Open with" hand to the app, including what started it.
// The queue keeps it through startup and sign-in, as it does files opened in Pulpo on iOS.
if (Platform.OS === 'android' && FileImport?.takePendingShares) {
  const module = FileImport
  const receiveShares = () => {
    for (const share of module.takePendingShares!()) {
      void queueIncomingShare(share, incomingFiles).then((failed) => {
        if (failed > 0) showAlert('Couldn’t import', 'Pulpo could not save what was shared. Please try sharing it again.')
      })
    }
  }
  // Subscribe before draining: a share during startup cannot fall into a gap.
  module.addListener('onShare', receiveShares)
  receiveShares()
}
