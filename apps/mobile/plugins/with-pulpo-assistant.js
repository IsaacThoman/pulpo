const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs/promises');
const path = require('node:path');

const PLAY_STORE_SAFE_PERMISSIONS = [
  'android.permission.READ_CALENDAR',
  'android.permission.WRITE_CALENDAR',
  'android.permission.READ_CONTACTS',
  'com.android.alarm.permission.SET_ALARM',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_FINE_LOCATION',
  // Normal (install-time) permission; lists Pulpo under Do Not Disturb access so users can grant it.
  'android.permission.ACCESS_NOTIFICATION_POLICY',
  // Reschedules saved reminders after a reboot, which clears AlarmManager alarms.
  'android.permission.RECEIVE_BOOT_COMPLETED',
];

/**
 * Permissions behind opt-in capabilities that are off by default. Each is used deliberately and
 * needs its Play Console declaration: CALL_PHONE (`call_start` calls directly instead of opening
 * the dialer), WRITE_SETTINGS (brightness, auto-rotate), PACKAGE_USAGE_STATS (screen time), and
 * only the Health Connect reads `health_read` makes. Special-access permissions are granted in
 * system settings, so they carry tools:ignore="ProtectedPermissions".
 */
const OPT_IN_PERMISSIONS = [
  { name: 'android.permission.CALL_PHONE' },
  { name: 'android.permission.SEND_SMS' },
  { name: 'android.permission.READ_SMS' },
  { name: 'android.permission.READ_CALL_LOG' },
  { name: 'android.permission.WRITE_SETTINGS', protected: true },
  { name: 'android.permission.PACKAGE_USAGE_STATS', protected: true },
  { name: 'android.permission.health.READ_STEPS' },
  { name: 'android.permission.health.READ_SLEEP' },
  { name: 'android.permission.health.READ_HEART_RATE' },
  { name: 'android.permission.health.READ_DISTANCE' },
  { name: 'android.permission.health.READ_ACTIVE_CALORIES_BURNED' },
  { name: 'android.permission.health.READ_EXERCISE' },
  { name: 'android.permission.health.READ_WEIGHT' },
];

/**
 * Health Connect's client library has minSdk 26 while the app supports older Android versions;
 * the device-tools module only calls it on Android 9+, where Health Connect can run.
 */
const OVERRIDDEN_LIBRARIES = ['androidx.health.connect.client'];

const TARGETED_QUERY_INTENTS = [
  {
    action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
    data: [{ $: { 'android:scheme': 'geo' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
    data: [{ $: { 'android:scheme': 'google.navigation' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.intent.action.DIAL' } }],
    data: [{ $: { 'android:scheme': 'tel' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.intent.action.SENDTO' } }],
    data: [{ $: { 'android:scheme': 'smsto' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.intent.action.SENDTO' } }],
    data: [{ $: { 'android:scheme': 'mailto' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
    data: [{ $: { 'android:scheme': 'https' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.intent.action.SET_ALARM' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.intent.action.SET_TIMER' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.media.action.IMAGE_CAPTURE' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.speech.RecognitionService' } }],
  },
  ...[
    'android.intent.category.APP_CALENDAR',
    'android.intent.category.APP_MUSIC',
    'android.intent.category.APP_EMAIL',
    'android.intent.category.APP_CALCULATOR',
    'android.intent.category.APP_CONTACTS',
    'android.intent.category.APP_MAPS',
    'android.intent.category.APP_MESSAGING',
    'android.intent.category.APP_BROWSER',
  ].map((category) => ({
    action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
    category: [{ $: { 'android:name': category } }],
  })),
];

const ASSIST_ACTIVITY_CONFIG_CHANGES = [
  'orientation',
  'screenSize',
  'smallestScreenSize',
  'screenLayout',
  'keyboard',
  'keyboardHidden',
  'navigation',
  'uiMode',
  'density',
  'fontScale',
  'layoutDirection',
  'locale',
].join('|');

const VOICE_INTERACTION_SERVICE_XML = `<?xml version="1.0" encoding="utf-8"?>
<voice-interaction-service
  xmlns:android="http://schemas.android.com/apk/res/android"
  android:sessionService="expo.modules.pulpoassistant.PulpoVoiceInteractionSessionService"
  android:recognitionService="expo.modules.pulpoassistant.PulpoRecognitionService"
  android:supportsAssist="true"
  android:supportsLaunchVoiceAssistFromKeyguard="true"
  android:supportsLocalInteraction="true" />
`;

const ASSISTANT_STYLES_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <!-- PulpoAssistActivity: transparent, edge-to-edge window; the Compose panel draws its own scrim and sheet. -->
  <style name="Theme.PulpoAssistant.Translucent" parent="android:Theme.Translucent.NoTitleBar">
    <item name="android:windowIsTranslucent">true</item>
    <item name="android:windowBackground">@android:color/transparent</item>
    <item name="android:windowNoTitle">true</item>
    <item name="android:windowAnimationStyle">@null</item>
    <item name="android:backgroundDimEnabled">false</item>
    <item name="android:windowDrawsSystemBarBackgrounds">true</item>
    <item name="android:statusBarColor">@android:color/transparent</item>
    <item name="android:navigationBarColor">@android:color/transparent</item>
  </style>
</resources>
`;

// Release builds block cleartext HTTP by default and opt in only for local-network hostnames
// (used by on-device Home Assistant setups like http://homeassistant.local:8123).
const NETWORK_SECURITY_CONFIG_XML = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="true">local</domain>
    <domain includeSubdomains="true">lan</domain>
    <domain includeSubdomains="true">home.arpa</domain>
    <domain includeSubdomains="true">localdomain</domain>
    <domain includeSubdomains="false">localhost</domain>
    <domain includeSubdomains="false">127.0.0.1</domain>
    <domain includeSubdomains="false">10.0.2.2</domain>
  </domain-config>
</network-security-config>
`;

// Debug builds override the resource so Metro dev servers on arbitrary LAN IPs remain reachable.
const DEBUG_NETWORK_SECURITY_CONFIG_XML = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="true" />
</network-security-config>
`;

function ensurePermission(androidManifest, permissionName, extraAttributes = {}) {
  if (!Array.isArray(androidManifest.manifest['uses-permission'])) {
    androidManifest.manifest['uses-permission'] = [];
  }
  const list = androidManifest.manifest['uses-permission'];
  const existing = list.find((entry) => entry?.$?.['android:name'] === permissionName);
  if (existing) {
    Object.assign(existing.$, extraAttributes);
  } else {
    list.push({ $: { 'android:name': permissionName, ...extraAttributes } });
  }
}

function ensureToolsNamespace(androidManifest) {
  androidManifest.manifest.$ = androidManifest.manifest.$ ?? {};
  androidManifest.manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
}

function ensureOverriddenLibraries(androidManifest, libraries) {
  if (!Array.isArray(androidManifest.manifest['uses-sdk']) || androidManifest.manifest['uses-sdk'].length === 0) {
    androidManifest.manifest['uses-sdk'] = [{ $: {} }];
  }
  const usesSdk = androidManifest.manifest['uses-sdk'][0];
  usesSdk.$ = usesSdk.$ ?? {};
  const current = (usesSdk.$['tools:overrideLibrary'] ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  for (const library of libraries) {
    if (!current.includes(library)) current.push(library);
  }
  usesSdk.$['tools:overrideLibrary'] = current.join(',');
}

function queryIntentKey(intent) {
  const actions = (intent.action ?? []).map((a) => a?.$?.['android:name'] ?? '').sort().join(',');
  const categories = (intent.category ?? []).map((c) => c?.$?.['android:name'] ?? '').sort().join(',');
  const data = (intent.data ?? []).map((d) => d?.$?.['android:scheme'] ?? '').sort().join(',');
  return `${actions}|${categories}|${data}`;
}

function ensureQueryIntents(androidManifest, intents) {
  if (!Array.isArray(androidManifest.manifest.queries) || androidManifest.manifest.queries.length === 0) {
    androidManifest.manifest.queries = [{ intent: [] }];
  }
  const queriesBlock = androidManifest.manifest.queries[0];
  if (!Array.isArray(queriesBlock.intent)) {
    queriesBlock.intent = [];
  }
  const existingKeys = new Set(queriesBlock.intent.map(queryIntentKey));
  for (const intent of intents) {
    const key = queryIntentKey(intent);
    if (!existingKeys.has(key)) {
      queriesBlock.intent.push(structuredClone(intent));
      existingKeys.add(key);
    }
  }
}

function upsertByName(list, entry) {
  const name = entry.$['android:name'];
  const index = list.findIndex((item) => item?.$?.['android:name'] === name);
  if (index >= 0) {
    list[index] = entry;
  } else {
    list.push(entry);
  }
}

function applyPulpoAssistantManifest(androidManifest) {
  ensureToolsNamespace(androidManifest);
  for (const permission of PLAY_STORE_SAFE_PERMISSIONS) {
    ensurePermission(androidManifest, permission);
  }
  for (const permission of OPT_IN_PERMISSIONS) {
    ensurePermission(
      androidManifest,
      permission.name,
      permission.protected ? { 'tools:ignore': 'ProtectedPermissions' } : {},
    );
  }
  ensureOverriddenLibraries(androidManifest, OVERRIDDEN_LIBRARIES);

  ensureQueryIntents(androidManifest, TARGETED_QUERY_INTENTS);

  const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
  mainApplication.$ = mainApplication.$ ?? {};
  mainApplication.$['android:networkSecurityConfig'] = '@xml/pulpo_network_security_config';
  if (!Array.isArray(mainApplication.service)) mainApplication.service = [];
  if (!Array.isArray(mainApplication.activity)) mainApplication.activity = [];
  if (!Array.isArray(mainApplication.receiver)) mainApplication.receiver = [];

  upsertByName(mainApplication.service, {
    $: {
      'android:name': 'expo.modules.pulpoassistant.PulpoVoiceInteractionService',
      'android:exported': 'true',
      'android:label': 'Pulpo',
      'android:permission': 'android.permission.BIND_VOICE_INTERACTION',
    },
    'meta-data': [
      {
        $: {
          'android:name': 'android.voice_interaction',
          'android:resource': '@xml/pulpo_voice_interaction_service',
        },
      },
    ],
    'intent-filter': [
      {
        action: [
          { $: { 'android:name': 'android.service.voice.VoiceInteractionService' } },
        ],
      },
    ],
  });

  upsertByName(mainApplication.service, {
    $: {
      'android:name': 'expo.modules.pulpoassistant.PulpoVoiceInteractionSessionService',
      'android:exported': 'false',
      'android:permission': 'android.permission.BIND_VOICE_INTERACTION',
    },
  });

  upsertByName(mainApplication.service, {
    $: {
      'android:name': 'expo.modules.pulpoassistant.PulpoRecognitionService',
      'android:exported': 'true',
      'android:label': 'Pulpo Speech Recognition',
    },
    'intent-filter': [
      {
        action: [
          { $: { 'android:name': 'android.speech.RecognitionService' } },
        ],
      },
    ],
  });

  upsertByName(mainApplication.service, {
    $: {
      'android:name': 'expo.modules.pulpoassistant.PulpoAssistantTileService',
      'android:exported': 'true',
      'android:label': 'Ask Pulpo',
      // A monochrome glyph; without one, Quick Settings tints the whole adaptive app icon into a blob.
      'android:icon': '@drawable/pulpo_assistant_ic_mic',
      'android:permission': 'android.permission.BIND_QUICK_SETTINGS_TILE',
    },
    'intent-filter': [
      {
        action: [
          { $: { 'android:name': 'android.service.quicksettings.action.QS_TILE' } },
        ],
      },
    ],
  });

  // Hosts the native Compose assistant panel when Pulpo isn't the default assistant (and for the
  // Quick Settings tile). It must survive config changes and the keyboard, so no noHistory; it
  // handles those changes itself instead of being recreated mid-conversation.
  upsertByName(mainApplication.activity, {
    $: {
      'android:name': 'expo.modules.pulpoassistant.PulpoAssistActivity',
      'android:exported': 'true',
      'android:excludeFromRecents': 'true',
      'android:launchMode': 'singleTask',
      'android:taskAffinity': '',
      'android:theme': '@style/Theme.PulpoAssistant.Translucent',
      'android:configChanges': ASSIST_ACTIVITY_CONFIG_CHANGES,
      'android:windowSoftInputMode': 'adjustResize|stateUnchanged',
    },
    'intent-filter': [
      {
        action: [
          { $: { 'android:name': 'android.intent.action.ASSIST' } },
        ],
        category: [
          { $: { 'android:name': 'android.intent.category.DEFAULT' } },
        ],
      },
      {
        action: [
          { $: { 'android:name': 'android.intent.action.VOICE_ASSIST' } },
        ],
        category: [
          { $: { 'android:name': 'android.intent.category.DEFAULT' } },
        ],
      },
    ],
  });

  upsertByName(mainApplication.receiver, {
    $: {
      'android:name': 'expo.modules.pulpodevicetools.PulpoReminderReceiver',
      'android:exported': 'false',
    },
  });

  // Separate from the alarm receiver so other apps can't post reminder notifications through it.
  upsertByName(mainApplication.receiver, {
    $: {
      'android:name': 'expo.modules.pulpodevicetools.PulpoReminderBootReceiver',
      'android:exported': 'true',
    },
    'intent-filter': [
      {
        action: [
          { $: { 'android:name': 'android.intent.action.BOOT_COMPLETED' } },
          { $: { 'android:name': 'android.intent.action.MY_PACKAGE_REPLACED' } },
        ],
      },
    ],
  });

  return androidManifest;
}

async function writeAssistantResources(platformProjectRoot) {
  const resRoot = path.join(platformProjectRoot, 'app/src/main/res');
  const xmlDir = path.join(resRoot, 'xml');
  const valuesDir = path.join(resRoot, 'values');
  const debugXmlDir = path.join(platformProjectRoot, 'app/src/debug/res/xml');

  await fs.mkdir(xmlDir, { recursive: true });
  await fs.mkdir(valuesDir, { recursive: true });
  await fs.mkdir(debugXmlDir, { recursive: true });

  await fs.writeFile(
    path.join(xmlDir, 'pulpo_voice_interaction_service.xml'),
    VOICE_INTERACTION_SERVICE_XML,
    'utf8',
  );
  await fs.writeFile(
    path.join(xmlDir, 'pulpo_network_security_config.xml'),
    NETWORK_SECURITY_CONFIG_XML,
    'utf8',
  );
  await fs.writeFile(
    path.join(debugXmlDir, 'pulpo_network_security_config.xml'),
    DEBUG_NETWORK_SECURITY_CONFIG_XML,
    'utf8',
  );
  await fs.writeFile(
    path.join(valuesDir, 'pulpo_assistant_styles.xml'),
    ASSISTANT_STYLES_XML,
    'utf8',
  );
}

module.exports = function withPulpoAssistant(config) {
  config = withAndroidManifest(config, (mod) => {
    mod.modResults = applyPulpoAssistantManifest(mod.modResults);
    return mod;
  });

  config = withDangerousMod(config, [
    'android',
    async (mod) => {
      await writeAssistantResources(mod.modRequest.platformProjectRoot);
      return mod;
    },
  ]);

  return config;
};

module.exports.applyPulpoAssistantManifest = applyPulpoAssistantManifest;
module.exports.writeAssistantResources = writeAssistantResources;
module.exports.PLAY_STORE_SAFE_PERMISSIONS = PLAY_STORE_SAFE_PERMISSIONS;
module.exports.OPT_IN_PERMISSIONS = OPT_IN_PERMISSIONS;
module.exports.OVERRIDDEN_LIBRARIES = OVERRIDDEN_LIBRARIES;
module.exports.TARGETED_QUERY_INTENTS = TARGETED_QUERY_INTENTS;
module.exports.VOICE_INTERACTION_SERVICE_XML = VOICE_INTERACTION_SERVICE_XML;
module.exports.ASSISTANT_STYLES_XML = ASSISTANT_STYLES_XML;
module.exports.NETWORK_SECURITY_CONFIG_XML = NETWORK_SECURITY_CONFIG_XML;
module.exports.DEBUG_NETWORK_SECURITY_CONFIG_XML = DEBUG_NETWORK_SECURITY_CONFIG_XML;
module.exports.ASSIST_ACTIVITY_CONFIG_CHANGES = ASSIST_ACTIVITY_CONFIG_CHANGES;
