import * as Application from 'expo-application'
import Constants from 'expo-constants'
import { Linking, Platform } from 'react-native'
import { Card, ListRow, SectionTitle } from '../../mockup5/src/components/PrototypeUI'
import { usePrototypeStore } from '../../mockup5/src/store/prototypeStore'
import { openInCustomTab } from '../../native/customTab'
import { showSnackbar } from '../../platform/snackbar'
import { useSessionStore } from '../../store/session'
import { appStoreHostAllowed, PRIVACY_POLICY_URL } from '../app-store/availability'
import { appVersionLabel, HELP_URL } from './aboutInfo'

// Without a browser that supports Custom Tabs, the page opens in the default browser instead.
function openPage(url: string) {
  void openInCustomTab(url).catch(() => Linking.openURL(url).catch(() => showSnackbar({ message: 'Couldn’t open link' })))
}

/**
 * Android's Settings root: the versions to quote in a bug report, help, and on hosted Pulpo its
 * privacy policy (a self-hosted instance has its own). Nothing on iOS, which shows the app's
 * version in the system Settings app.
 */
export function AboutSettingsSection() {
  const serverVersion = usePrototypeStore((state) => state.instance.version)
  const hosted = useSessionStore((state) => appStoreHostAllowed(state.instanceUrl))
  if (Platform.OS !== 'android') return null
  const appVersion = appVersionLabel(Application.nativeApplicationVersion ?? Constants.expoConfig?.version, Application.nativeBuildVersion)
  return <>
    <SectionTitle>About</SectionTitle>
    <Card>
      <ListRow icon="info.circle" title="App version" value={appVersion} />
      {serverVersion ? <ListRow icon="server.rack" title="Pulpo instance version" value={serverVersion} /> : null}
      <ListRow icon="book.fill" title="Help" detail="Guides and answers on help.pulpo.baby" last={!hosted} onPress={() => openPage(HELP_URL)} />
      {hosted ? <ListRow icon="lock.shield" title="Privacy policy" last onPress={() => openPage(PRIVACY_POLICY_URL)} /> : null}
    </Card>
  </>
}
