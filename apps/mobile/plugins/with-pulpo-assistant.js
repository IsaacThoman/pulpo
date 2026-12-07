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
];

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
  <style name="Theme.PulpoAssistant.Translucent" parent="android:Theme.Translucent.NoTitleBar">
    <item name="android:windowIsTranslucent">true</item>
    <item name="android:windowBackground">@android:color/transparent</item>
    <item name="android:windowNoTitle">true</item>
    <item name="android:windowAnimationStyle">@null</item>
    <item name="android:backgroundDimEnabled">false</item>
  </style>
</resources>
`;

function ensurePermission(androidManifest, permissionName) {
  if (!Array.isArray(androidManifest.manifest['uses-permission'])) {
    androidManifest.manifest['uses-permission'] = [];
  }
  const list = androidManifest.manifest['uses-permission'];
  const exists = list.some((entry) => entry?.$?.['android:name'] === permissionName);
  if (!exists) {
    list.push({ $: { 'android:name': permissionName } });
  }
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
  for (const permission of PLAY_STORE_SAFE_PERMISSIONS) {
    ensurePermission(androidManifest, permission);
  }

  ensureQueryIntents(androidManifest, TARGETED_QUERY_INTENTS);

  const mainApplication = AndroidConfig.Manifest.getMainApplicationOrThrow(androidManifest);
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

  upsertByName(mainApplication.activity, {
    $: {
      'android:name': 'expo.modules.pulpoassistant.PulpoAssistActivity',
      'android:exported': 'true',
      'android:excludeFromRecents': 'true',
      'android:noHistory': 'true',
      'android:launchMode': 'singleTask',
      'android:taskAffinity': '',
      'android:theme': '@style/Theme.PulpoAssistant.Translucent',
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

  return androidManifest;
}

async function writeAssistantResources(platformProjectRoot) {
  const resRoot = path.join(platformProjectRoot, 'app/src/main/res');
  const xmlDir = path.join(resRoot, 'xml');
  const valuesDir = path.join(resRoot, 'values');

  await fs.mkdir(xmlDir, { recursive: true });
  await fs.mkdir(valuesDir, { recursive: true });

  await fs.writeFile(
    path.join(xmlDir, 'pulpo_voice_interaction_service.xml'),
    VOICE_INTERACTION_SERVICE_XML,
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
module.exports.TARGETED_QUERY_INTENTS = TARGETED_QUERY_INTENTS;
module.exports.VOICE_INTERACTION_SERVICE_XML = VOICE_INTERACTION_SERVICE_XML;
module.exports.ASSISTANT_STYLES_XML = ASSISTANT_STYLES_XML;
