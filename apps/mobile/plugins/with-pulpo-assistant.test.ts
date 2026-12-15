import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  ASSISTANT_STYLES_XML,
  DEBUG_NETWORK_SECURITY_CONFIG_XML,
  NETWORK_SECURITY_CONFIG_XML,
  OPT_IN_PERMISSIONS,
  OVERRIDDEN_LIBRARIES,
  PLAY_STORE_SAFE_PERMISSIONS,
  VOICE_INTERACTION_SERVICE_XML,
  applyPulpoAssistantManifest,
  writeAssistantResources,
} = require('./with-pulpo-assistant.js')

// CALL_PHONE, SMS/call-log reads, notification listener, and accessibility screen control are opt-in packs (off by default).
const BANNED_PLAY_STORE_PERMISSIONS = [
  'android.permission.QUERY_ALL_PACKAGES',
  'android.permission.RECEIVE_SMS',
  'android.permission.WRITE_CALL_LOG',
  'android.permission.PROCESS_OUTGOING_CALLS',
  'android.permission.ACCESS_BACKGROUND_LOCATION',
  'android.permission.SCHEDULE_EXACT_ALARM',
]

const DEVICE_TOOLS_LIBRARY_MANIFEST = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  '../modules/pulpo-device-tools/android/src/main/AndroidManifest.xml',
)

type ManifestEntry = { $: Record<string, string> }

function createBaseManifest() {
  return {
    manifest: {
      $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
      'uses-permission': [
        { $: { 'android:name': 'android.permission.INTERNET' } },
      ],
      application: [
        {
          $: { 'android:name': '.MainApplication' },
          activity: [
            { $: { 'android:name': '.MainActivity', 'android:exported': 'true' } },
          ],
          service: [],
          receiver: [],
        },
      ],
    },
  }
}

describe('with-pulpo-assistant config plugin', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('adds only Play Store–compliant permissions and excludes all banned permissions', () => {
    const manifest = applyPulpoAssistantManifest(createBaseManifest())
    const declared = manifest.manifest['uses-permission'].map(
      (entry: { $: { 'android:name': string } }) => entry.$['android:name'],
    )

    for (const permission of PLAY_STORE_SAFE_PERMISSIONS) {
      expect(declared).toContain(permission)
    }

    for (const banned of BANNED_PLAY_STORE_PERMISSIONS) {
      expect(declared).not.toContain(banned)
    }

    const serialized = JSON.stringify(manifest)
    for (const banned of BANNED_PLAY_STORE_PERMISSIONS) {
      expect(serialized).not.toContain(banned)
    }
  })

  it('adds the opt-in permissions, marking special-access ones as deliberately protected', () => {
    const manifest = applyPulpoAssistantManifest(createBaseManifest())
    const entries = manifest.manifest['uses-permission'] as ManifestEntry[]
    const byName = new Map(entries.map((entry) => [entry.$['android:name'], entry]))

    for (const permission of OPT_IN_PERMISSIONS as Array<{ name: string; protected?: boolean }>) {
      const entry = byName.get(permission.name)
      expect(entry).toBeDefined()
      expect(entry?.$['tools:ignore']).toBe(permission.protected ? 'ProtectedPermissions' : undefined)
    }
    expect(byName.has('android.permission.CALL_PHONE')).toBe(true)
    expect(byName.has('android.permission.SEND_SMS')).toBe(true)
    expect(byName.has('android.permission.READ_SMS')).toBe(true)
    expect(byName.has('android.permission.READ_CALL_LOG')).toBe(true)
    expect(byName.get('android.permission.WRITE_SETTINGS')?.$['tools:ignore']).toBe('ProtectedPermissions')
    expect(byName.get('android.permission.PACKAGE_USAGE_STATS')?.$['tools:ignore']).toBe('ProtectedPermissions')

    // Health Connect: only reads, never writes or background/history access.
    const health = [...byName.keys()].filter((name) => name.startsWith('android.permission.health.'))
    expect(health.length).toBeGreaterThan(0)
    for (const name of health) {
      expect(name).toMatch(/^android\.permission\.health\.READ_[A-Z_]+$/)
      expect(name).not.toMatch(/BACKGROUND|HISTORY/)
    }

    expect(manifest.manifest.$['xmlns:tools']).toBe('http://schemas.android.com/tools')
  })

  it('overrides the Health Connect minSdk without dropping other overridden libraries', () => {
    const base = createBaseManifest() as ReturnType<typeof createBaseManifest> & {
      manifest: { 'uses-sdk'?: ManifestEntry[] }
    }
    base.manifest['uses-sdk'] = [{ $: { 'tools:overrideLibrary': 'com.example.lib' } }]
    const manifest = applyPulpoAssistantManifest(base)
    const libraries = manifest.manifest['uses-sdk'][0].$['tools:overrideLibrary'].split(',')
    expect(libraries).toContain('com.example.lib')
    for (const library of OVERRIDDEN_LIBRARIES) {
      expect(libraries).toContain(library)
    }

    const again = applyPulpoAssistantManifest(structuredClone(manifest))
    expect(again.manifest['uses-sdk'][0].$['tools:overrideLibrary']).toBe(
      manifest.manifest['uses-sdk'][0].$['tools:overrideLibrary'],
    )
  })

  it('declares the device-tools components and targeted <queries> in the module manifest', async () => {
    const xml = await fs.readFile(DEVICE_TOOLS_LIBRARY_MANIFEST, 'utf8')

    // Components only: uses-permissions stay in this plugin, and no broad package visibility.
    expect(xml).not.toContain('<uses-permission')
    expect(xml).not.toContain('QUERY_ALL_PACKAGES')

    expect(xml).toMatch(
      /<service[^>]*android:name="expo\.modules\.pulpodevicetools\.PulpoNotificationListener"[^>]*android:permission="android\.permission\.BIND_NOTIFICATION_LISTENER_SERVICE"/,
    )
    expect(xml).toContain('android.service.notification.NotificationListenerService')
    expect(xml).toMatch(
      /<service[^>]*android:name="expo\.modules\.pulpodevicetools\.PulpoAccessibilityService"[^>]*android:permission="android\.permission\.BIND_ACCESSIBILITY_SERVICE"/,
    )
    expect(xml).toContain('android.accessibilityservice.AccessibilityService')
    expect(xml).toContain('@xml/pulpo_accessibility_service_config')

    expect(xml).toContain('androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE')
    expect(xml).toMatch(
      /<activity-alias[^>]*android:permission="android\.permission\.START_VIEW_PERMISSION_USAGE"[^>]*android:targetActivity="expo\.modules\.pulpodevicetools\.PulpoHealthPermissionsRationaleActivity"/,
    )
    expect(xml).toContain('android.intent.action.VIEW_PERMISSION_USAGE')
    expect(xml).toContain('android.intent.category.HEALTH_PERMISSIONS')

    for (const pkg of [
      'com.whatsapp',
      'org.telegram.messenger',
      'org.thoughtcrime.securesms',
      'com.facebook.orca',
      'com.spotify.music',
      'com.google.android.apps.youtube.music',
      'com.google.android.apps.healthdata',
    ]) {
      expect(xml).toContain(`<package android:name="${pkg}" />`)
    }
    expect(xml).toContain('android.media.action.MEDIA_PLAY_FROM_SEARCH')
  })

  it('adds targeted <queries> intents without QUERY_ALL_PACKAGES', () => {
    const manifest = applyPulpoAssistantManifest(createBaseManifest())
    const intents = manifest.manifest.queries[0].intent as Array<{
      action?: Array<{ $: { 'android:name': string } }>
      category?: Array<{ $: { 'android:name': string } }>
      data?: Array<{ $: { 'android:scheme': string } }>
    }>

    const hasScheme = (action: string, scheme: string) =>
      intents.some(
        (item) =>
          item.action?.[0]?.$?.['android:name'] === action &&
          item.data?.[0]?.$?.['android:scheme'] === scheme,
      )

    const hasAction = (action: string) =>
      intents.some((item) => item.action?.[0]?.$?.['android:name'] === action)

    const hasAppCategory = (category: string) =>
      intents.some(
        (item) =>
          item.action?.[0]?.$?.['android:name'] === 'android.intent.action.MAIN' &&
          item.category?.[0]?.$?.['android:name'] === category,
      )

    expect(hasScheme('android.intent.action.VIEW', 'geo')).toBe(true)
    expect(hasScheme('android.intent.action.DIAL', 'tel')).toBe(true)
    expect(hasScheme('android.intent.action.SENDTO', 'smsto')).toBe(true)
    expect(hasScheme('android.intent.action.SENDTO', 'mailto')).toBe(true)
    expect(hasScheme('android.intent.action.VIEW', 'https')).toBe(true)

    expect(hasAction('android.intent.action.SET_ALARM')).toBe(true)
    expect(hasAction('android.intent.action.SET_TIMER')).toBe(true)
    expect(hasAction('android.media.action.IMAGE_CAPTURE')).toBe(true)

    for (const category of [
      'android.intent.category.APP_CALENDAR',
      'android.intent.category.APP_MUSIC',
      'android.intent.category.APP_EMAIL',
      'android.intent.category.APP_CALCULATOR',
      'android.intent.category.APP_CONTACTS',
      'android.intent.category.APP_MAPS',
      'android.intent.category.APP_MESSAGING',
    ]) {
      expect(hasAppCategory(category)).toBe(true)
    }
  })

  it('registers all assistant services, assist activity, quick settings tile, and reminder receiver', () => {
    const manifest = applyPulpoAssistantManifest(createBaseManifest())
    const app = manifest.manifest.application[0]
    expect(app.$['android:networkSecurityConfig']).toBe('@xml/pulpo_network_security_config')

    const serviceNames = app.service.map((s: { $: { 'android:name': string } }) => s.$['android:name'])
    expect(serviceNames).toContain('expo.modules.pulpoassistant.PulpoVoiceInteractionService')
    expect(serviceNames).toContain('expo.modules.pulpoassistant.PulpoVoiceInteractionSessionService')
    expect(serviceNames).toContain('expo.modules.pulpoassistant.PulpoRecognitionService')
    expect(serviceNames).toContain('expo.modules.pulpoassistant.PulpoAssistantTileService')

    const voiceService = app.service.find(
      (s: { $: { 'android:name': string } }) =>
        s.$['android:name'] === 'expo.modules.pulpoassistant.PulpoVoiceInteractionService',
    )
    expect(voiceService.$['android:permission']).toBe('android.permission.BIND_VOICE_INTERACTION')
    expect(voiceService['meta-data'][0].$['android:resource']).toBe('@xml/pulpo_voice_interaction_service')

    const tileService = app.service.find(
      (s: { $: { 'android:name': string } }) =>
        s.$['android:name'] === 'expo.modules.pulpoassistant.PulpoAssistantTileService',
    )
    expect(tileService.$['android:permission']).toBe('android.permission.BIND_QUICK_SETTINGS_TILE')
    expect(tileService.$['android:icon']).toBe('@drawable/pulpo_assistant_ic_mic')
    expect(tileService['intent-filter'][0].action[0].$['android:name']).toBe(
      'android.service.quicksettings.action.QS_TILE',
    )

    const assistActivity = app.activity.find(
      (a: { $: { 'android:name': string } }) =>
        a.$['android:name'] === 'expo.modules.pulpoassistant.PulpoAssistActivity',
    )
    expect(assistActivity).toBeDefined()
    expect(assistActivity.$['android:excludeFromRecents']).toBe('true')
    expect(assistActivity.$['android:theme']).toBe('@style/Theme.PulpoAssistant.Translucent')
    // The activity hosts the Compose panel itself now: it must survive rotation / IME / theme
    // changes and stay alive while the user types, so it handles config changes and has no noHistory.
    expect(assistActivity.$['android:noHistory']).toBeUndefined()
    expect(assistActivity.$['android:launchMode']).toBe('singleTask')
    expect(assistActivity.$['android:taskAffinity']).toBe('')
    expect(assistActivity.$['android:windowSoftInputMode']).toContain('adjustResize')
    for (const change of ['orientation', 'screenSize', 'keyboardHidden', 'uiMode']) {
      expect(assistActivity.$['android:configChanges'].split('|')).toContain(change)
    }
    const assistActions = assistActivity['intent-filter'].flatMap(
      (f: { action: Array<{ $: { 'android:name': string } }> }) =>
        f.action.map((a) => a.$['android:name']),
    )
    expect(assistActions).toContain('android.intent.action.ASSIST')
    expect(assistActions).toContain('android.intent.action.VOICE_ASSIST')

    const reminderReceiver = app.receiver.find(
      (r: { $: { 'android:name': string } }) =>
        r.$['android:name'] === 'expo.modules.pulpodevicetools.PulpoReminderReceiver',
    )
    expect(reminderReceiver).toBeDefined()
    expect(reminderReceiver.$['android:exported']).toBe('false')
  })

  it('is idempotent when applied multiple times', () => {
    const once = applyPulpoAssistantManifest(createBaseManifest())
    const twice = applyPulpoAssistantManifest(structuredClone(once))

    expect(twice.manifest['uses-permission']).toHaveLength(once.manifest['uses-permission'].length)
    expect(twice.manifest.queries[0].intent).toHaveLength(once.manifest.queries[0].intent.length)
    expect(twice.manifest.application[0].service).toHaveLength(once.manifest.application[0].service.length)
    expect(twice.manifest.application[0].activity).toHaveLength(once.manifest.application[0].activity.length)
    expect(twice.manifest.application[0].receiver).toHaveLength(once.manifest.application[0].receiver.length)
  })

  it('writes valid voice interaction XML and translucent assistant theme XML during prebuild', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pulpo-assistant-plugin-'))
    tempDirs.push(tmpRoot)

    await writeAssistantResources(tmpRoot)

    const voiceXml = await fs.readFile(
      path.join(tmpRoot, 'app/src/main/res/xml/pulpo_voice_interaction_service.xml'),
      'utf8',
    )
    const networkSecurityXml = await fs.readFile(
      path.join(tmpRoot, 'app/src/main/res/xml/pulpo_network_security_config.xml'),
      'utf8',
    )
    const debugNetworkSecurityXml = await fs.readFile(
      path.join(tmpRoot, 'app/src/debug/res/xml/pulpo_network_security_config.xml'),
      'utf8',
    )
    const stylesXml = await fs.readFile(
      path.join(tmpRoot, 'app/src/main/res/values/pulpo_assistant_styles.xml'),
      'utf8',
    )

    expect(voiceXml).toBe(VOICE_INTERACTION_SERVICE_XML)
    expect(voiceXml).toContain('android:sessionService="expo.modules.pulpoassistant.PulpoVoiceInteractionSessionService"')
    expect(voiceXml).toContain('android:recognitionService="expo.modules.pulpoassistant.PulpoRecognitionService"')
    expect(voiceXml).toContain('android:supportsAssist="true"')

    expect(networkSecurityXml).toBe(NETWORK_SECURITY_CONFIG_XML)
    expect(networkSecurityXml).toContain('<base-config cleartextTrafficPermitted="false" />')
    expect(networkSecurityXml).toContain('<domain includeSubdomains="true">local</domain>')
    expect(debugNetworkSecurityXml).toBe(DEBUG_NETWORK_SECURITY_CONFIG_XML)
    expect(debugNetworkSecurityXml).toContain('<base-config cleartextTrafficPermitted="true" />')

    expect(stylesXml).toBe(ASSISTANT_STYLES_XML)
    expect(stylesXml).toContain('name="Theme.PulpoAssistant.Translucent"')
    expect(stylesXml).toContain('name="android:windowIsTranslucent">true')
    expect(stylesXml).toContain('name="android:windowBackground">@android:color/transparent')
    expect(stylesXml).toContain('name="android:navigationBarColor">@android:color/transparent')
  })

  it('gracefully falls back when PulpoDeviceTools and PulpoAssistant modules are imported in vitest', async () => {
    const deviceTools = await import('../modules/pulpo-device-tools')
    const assistant = await import('../modules/pulpo-assistant')

    expect(deviceTools.isDeviceToolsAvailable()).toBe(false)
    const toolResult = await deviceTools.executeTool('device_status', {})
    expect(toolResult.ok).toBe(false)
    if (!toolResult.ok) {
      expect(toolResult.code).toBe('unsupported')
    }
    const statuses = await deviceTools.getCapabilityStatuses()
    expect(statuses.calendar.supported).toBe(false)
    expect(await deviceTools.isDeviceLocked()).toBe(false)

    expect(assistant.isPulpoAssistantAvailable()).toBe(false)
    expect(await assistant.isDefaultAssistant()).toBe(false)
    expect(await assistant.getPendingAssistContext()).toBeNull()
    expect(await assistant.startNativeSpeechRecognition()).toBe(false)
    expect(await assistant.setPanelObscured(true)).toBe(false)
    const sub = assistant.onSpeechPartial(() => {})
    expect(() => sub.remove()).not.toThrow()
  })
})
