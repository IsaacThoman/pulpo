import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const {
  ASSISTANT_STYLES_XML,
  PLAY_STORE_SAFE_PERMISSIONS,
  VOICE_INTERACTION_SERVICE_XML,
  applyPulpoAssistantManifest,
  writeAssistantResources,
} = require('./with-pulpo-assistant.js')

const BANNED_PLAY_STORE_PERMISSIONS = [
  'android.permission.QUERY_ALL_PACKAGES',
  'android.permission.SEND_SMS',
  'android.permission.CALL_PHONE',
  'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE',
  'android.permission.BIND_ACCESSIBILITY_SERVICE',
  'android.permission.SCHEDULE_EXACT_ALARM',
]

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
    const stylesXml = await fs.readFile(
      path.join(tmpRoot, 'app/src/main/res/values/pulpo_assistant_styles.xml'),
      'utf8',
    )

    expect(voiceXml).toBe(VOICE_INTERACTION_SERVICE_XML)
    expect(voiceXml).toContain('android:sessionService="expo.modules.pulpoassistant.PulpoVoiceInteractionSessionService"')
    expect(voiceXml).toContain('android:recognitionService="expo.modules.pulpoassistant.PulpoRecognitionService"')
    expect(voiceXml).toContain('android:supportsAssist="true"')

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
    const sub = assistant.onSpeechPartial(() => {})
    expect(() => sub.remove()).not.toThrow()
  })
})
