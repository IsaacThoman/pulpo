import * as WebBrowser from 'expo-web-browser'

// Metro selects customTab.android.ts on Android, which draws the tab in the app's colors.
export async function openInCustomTab(url: string): Promise<void> {
  await WebBrowser.openBrowserAsync(url)
}
