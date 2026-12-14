import * as Clipboard from 'expo-clipboard'
import { Linking, Platform, Share } from 'react-native'
import { openInCustomTab, openInHandlingApp } from '../native/customTab'
import { Haptics } from '../platform/haptics'
import { showActions } from '../platform/materialActions'
import { showSnackbar } from '../platform/snackbar'
import { linkCopyAction, linkMenuTitle, linkOpenAction, type MarkdownLinkTarget } from './markdownLinks'

type OpenableTarget = Exclude<MarkdownLinkTarget, { kind: 'unsupported' }>

/** Android 13 confirms every copy with its own clipboard overlay; earlier versions show nothing. */
const SYSTEM_COPY_CONFIRMATION_API = 33

/** Copies text and, where the system does not, says so in a snackbar. Resolves whether the copy succeeded. */
export async function copyWithConfirmation(text: string, confirmation: string): Promise<boolean> {
  try {
    await Clipboard.setStringAsync(text)
  } catch {
    showSnackbar({ message: 'Couldn’t copy' })
    return false
  }
  if (Platform.OS === 'android' && Number(Platform.Version) < SYSTEM_COPY_CONFIRMATION_API) showSnackbar({ message: confirmation })
  return true
}

/**
 * Opens a contact or map link in the app that handles it, and a web page in the app that handles
 * its site (YouTube, Maps) or else in a Custom Tab over the app, in the app's colors.
 */
export function openMarkdownLink(target: OpenableTarget) {
  const openElsewhere = () => Linking.openURL(target.url).catch(() => {
    showSnackbar({ message: target.kind === 'web' ? 'Couldn’t open link' : 'No app can open this link' })
  })
  if (target.kind === 'app') {
    void openElsewhere()
    return
  }
  void (async () => {
    if (await openInHandlingApp(target.url).catch(() => false)) return
    // Without a browser that supports Custom Tabs, the page opens in the default browser instead.
    await openInCustomTab(target.url).catch(openElsewhere)
  })()
}

/** The menu a long press on a link opens: open it, copy it, or share a web link. */
export function showMarkdownLinkMenu(target: OpenableTarget, open: () => void) {
  void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Long_Press)
  const copy = linkCopyAction(target)
  const openAction = linkOpenAction(target)
  showActions(linkMenuTitle(target), [
    { label: openAction.label, icon: openAction.icon, onPress: open },
    { label: copy.label, icon: 'doc.on.doc', onPress: () => { void copyWithConfirmation(copy.text, copy.confirmation) } },
    ...(target.kind === 'web' ? [{ label: 'Share link', icon: 'square.and.arrow.up', onPress: () => { void Share.share({ message: target.url }) } }] : []),
  ])
}
