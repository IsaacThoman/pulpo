import { Linking, Platform } from 'react-native'
import { useQuery } from '@tanstack/react-query'
import { Card, ListRow, SectionTitle } from '../../mockup5/src/components/PrototypeUI'
import { findAndroidUpdate } from './latestRelease'

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1_000

/**
 * Android's Settings root: a newer release to download, for copies installed from the APK, which
 * never update themselves. Nothing on iOS, where the App Store updates the app.
 */
export function AppUpdateSettingsEntry() {
  const update = useQuery({
    queryKey: ['app-update'],
    queryFn: findAndroidUpdate,
    enabled: Platform.OS === 'android',
    staleTime: CHECK_INTERVAL_MS,
    refetchOnWindowFocus: false,
    retry: false,
  }).data
  if (!update) return null
  return <>
    <SectionTitle>App update</SectionTitle>
    <Card><ListRow icon="arrow.down.circle" title="Update available" detail={`Pulpo ${update.version} is ready to download.`} last onPress={() => { void Linking.openURL(update.url).catch(() => undefined) }} /></Card>
  </>
}
