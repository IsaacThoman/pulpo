import { Appearance } from 'react-native'
import PulpoAndroidFiles from '../../modules/pulpo-android-files'
import { platformTheme } from '../platform/materialTheme'

/**
 * Opens a web page in a Custom Tab over the app, in its task, with the page title and a share
 * action. Its toolbar and navigation bar take the app's surface color in the app's light or dark
 * scheme. Rejects when no browser supports Custom Tabs, for the caller to open the page elsewhere.
 */
export async function openInCustomTab(url: string): Promise<void> {
  if (!PulpoAndroidFiles) throw new Error('Custom Tabs are unavailable.')
  // The app's own theme setting sets the color scheme Appearance reports.
  const dark = Appearance.getColorScheme() !== 'light'
  await PulpoAndroidFiles.openCustomTab(url, platformTheme(dark).background.slice(0, 7), dark)
}

/**
 * Opens a web link in the installed app that handles its site, such as YouTube or Maps, as a tap
 * on it in another app would. Resolves false when none does (or before Android 11), for the caller
 * to open the page in a Custom Tab; Pulpo's own links are never handed to it.
 */
export async function openInHandlingApp(url: string): Promise<boolean> {
  return PulpoAndroidFiles ? PulpoAndroidFiles.openInHandlingApp(url) : false
}
