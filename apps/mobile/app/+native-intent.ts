import { Alert, Platform } from 'react-native'
import { incomingFiles } from '../src/native/incomingFiles'
import { redirectContentIntent, redirectFileIntent } from '../src/native/fileIntent'
import { redirectShareLink } from '../src/features/chat/shareLinks'

export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  // A shared chat opens over the app on Android, so leaving it returns to where the user was.
  if (Platform.OS === 'android') return redirectShareLink(redirectContentIntent(path))
  if (Platform.OS !== 'ios') return path
  return redirectFileIntent(path, (uri) => {
    void incomingFiles.enqueue(uri).catch(() => {
      Alert.alert('Couldn’t import file', 'Pulpo could not save the incoming file. Please try opening it again.')
    })
  })
}
