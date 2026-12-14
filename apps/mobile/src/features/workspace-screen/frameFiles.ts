import { Directory, File, Paths } from 'expo-file-system'

/**
 * Pictures of the workspace's screen on their way to the screen. Each one gets its own file, so an
 * image view never mistakes a new picture for one it already decoded, and is deleted as soon as a
 * newer one is showing; nothing stays once the viewer closes.
 */
const directory = () => new Directory(Paths.cache, 'workspace-screen')
let sequence = 0
/** The folder is made once per viewer, not for every picture. */
let folderMade = false

export function writeFrame(bytes: Uint8Array): string {
  const folder = directory()
  if (!folderMade) {
    folder.create({ idempotent: true, intermediates: true })
    folderMade = true
  }
  sequence += 1
  const file = new File(folder, `frame-${Date.now()}-${sequence}.jpg`)
  try {
    file.write(bytes)
  } catch (error) {
    // The system may have cleared the cache meanwhile; the next picture makes the folder again.
    folderMade = false
    throw error
  }
  return file.uri
}

export function deleteFrame(uri: string): void {
  try {
    const file = new File(uri)
    if (file.exists) file.delete()
  } catch {
    // Cleared with the rest of the folder when the viewer closes.
  }
}

export function clearFrames(): void {
  folderMade = false
  try {
    const folder = directory()
    if (folder.exists) folder.delete()
  } catch {
    // The app cache is the system's to clear as well.
  }
}
