import * as Clipboard from 'expo-clipboard'
import { Platform } from 'react-native'
import PulpoFileClipboard from '../../modules/pulpo-file-clipboard'

/**
 * Copies a secret, such as recovery codes or an authenticator setup key. On Android it is marked
 * sensitive, so the system's copy preview hides it and keyboards keep it out of their clipboard
 * history. A binary without that support copies it as plain text.
 */
export async function copySensitiveText(text: string): Promise<void> {
  if (Platform.OS === 'android' && PulpoFileClipboard?.copySensitiveText) await PulpoFileClipboard.copySensitiveText(text)
  else await Clipboard.setStringAsync(text)
}
