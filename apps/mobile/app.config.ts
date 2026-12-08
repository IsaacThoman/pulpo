import type { ExpoConfig } from 'expo/config'

// mockup-5 owns its native-stack transitions while Expo Router remains the app entry point.
process.env.EXPO_ROUTER_DISABLE_RN_NAVIGATION_CHECK ??= '1'

const defaultInstanceUrl = process.env.EXPO_PUBLIC_DEFAULT_INSTANCE_URL ?? 'https://pulpo.baby'
const appVersion = process.env.PULPO_APP_VERSION ?? '1.0.0'
const iosBuildNumber = process.env.PULPO_IOS_BUILD_NUMBER ?? '1'

function httpsHostname(value: string): string | null {
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`)
    return url.protocol === 'https:' && (!url.port || url.port === '443') ? url.hostname.toLowerCase() : null
  } catch {
    return null
  }
}

const passkeyDomains = [...new Set([
  'pulpo.baby',
  httpsHostname(defaultInstanceUrl),
  ...(process.env.PULPO_IOS_PASSKEY_DOMAINS ?? '').split(',').map((value) => httpsHostname(value.trim())),
].filter((value): value is string => Boolean(value)))]

const config: ExpoConfig = {
  name: 'Pulpo',
  platforms: ['ios', 'android'],
  slug: 'pulpo',
  owner: 'isaacthoman',
  version: appVersion,
  orientation: 'default',
  scheme: 'pulpo',
  icon: './assets/pulpo-app-icon.png',
  userInterfaceStyle: 'automatic',
  experiments: { typedRoutes: true },
  ios: {
    bundleIdentifier: 'com.isaacthoman.pulpo',
    buildNumber: iosBuildNumber,
    supportsTablet: true,
    requireFullScreen: false,
    appleTeamId: 'PX72AL9366',
    icon: './assets/Pulpo.icon',
    associatedDomains: ['applinks:pulpo.baby', ...passkeyDomains.map((domain) => `webcredentials:${domain}`)],
    infoPlist: {
      CFBundleDisplayName: 'Pulpo',
      CFBundleDocumentTypes: [{
        CFBundleTypeName: 'Files and images',
        CFBundleTypeRole: 'Viewer',
        LSHandlerRank: 'Alternate',
        LSItemContentTypes: ['public.data', 'public.content', 'public.image'],
      }],
      LSSupportsOpeningDocumentsInPlace: false,
      ITSAppUsesNonExemptEncryption: false,
      NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
      NSCameraUsageDescription: 'Allow Pulpo to take photos to attach to your chats.',
      NSPhotoLibraryUsageDescription: 'Allow Pulpo to attach photos to your chats.',
      NSPhotoLibraryAddUsageDescription: 'Allow Pulpo to save images from your chats to Photos.',
      NSCalendarsUsageDescription: 'Allow Pulpo to read and manage your calendar events when you ask.',
      NSCalendarsFullAccessUsageDescription: 'Allow Pulpo to read and manage your calendar events when you ask.',
      NSRemindersUsageDescription: 'Allow Pulpo to read and manage your reminders when you ask.',
      NSRemindersFullAccessUsageDescription: 'Allow Pulpo to read and manage your reminders when you ask.',
      NSContactsUsageDescription: 'Allow Pulpo to look up contacts when you ask to call or message someone.',
      NSLocationWhenInUseUsageDescription: 'Allow Pulpo to check your current location when you ask.',
      UISupportedInterfaceOrientations: ['UIInterfaceOrientationPortrait'],
      'UISupportedInterfaceOrientations~ipad': [
        'UIInterfaceOrientationPortrait',
        'UIInterfaceOrientationPortraitUpsideDown',
        'UIInterfaceOrientationLandscapeLeft',
        'UIInterfaceOrientationLandscapeRight',
      ],
    },
    privacyManifests: {
      NSPrivacyAccessedAPITypes: [
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp', NSPrivacyAccessedAPITypeReasons: ['C617.1'] },
        { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace', NSPrivacyAccessedAPITypeReasons: ['E174.1'] },
      ],
      NSPrivacyCollectedDataTypes: [
        {
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeName',
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
        },
        {
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeEmailAddress',
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
        },
        {
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeUserID',
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
        },
        {
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypeOtherUserContent',
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
        },
        {
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypePhotosorVideos',
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
        },
        {
          NSPrivacyCollectedDataType: 'NSPrivacyCollectedDataTypePurchaseHistory',
          NSPrivacyCollectedDataTypeLinked: true,
          NSPrivacyCollectedDataTypeTracking: false,
          NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
        },
      ],
      NSPrivacyTracking: false,
    },
  },
  android: {
    package: 'com.isaacthoman.pulpo',
    versionCode: Number(process.env.PULPO_ANDROID_VERSION_CODE ?? '1'),
    predictiveBackGestureEnabled: true,
    softwareKeyboardLayoutMode: 'resize',
    adaptiveIcon: { foregroundImage: './assets/pulpo-smiley.png', backgroundColor: '#F1F6EF' },
    intentFilters: [{ action: 'VIEW', autoVerify: true, category: ['BROWSABLE', 'DEFAULT'], data: [{ scheme: 'https', host: 'pulpo.baby', pathPrefix: '/share/' }] }],
  },
  plugins: [
    './plugins/with-pulpo-icons',
    './plugins/with-pulpo-scenes',
    './plugins/with-pulpo-shortcuts',
    './plugins/with-pulpo-android',
    './plugins/with-pulpo-assistant',
    './plugins/with-pulpo-markdown-cache',
    'expo-router',
    'expo-secure-store',
    ['expo-audio', {
      microphonePermission: 'Allow Pulpo to use the microphone for dictation.',
      recordAudioAndroid: true,
      enableBackgroundRecording: false,
      // Reading aloud keeps going after switching apps, with lock-screen controls.
      enableBackgroundPlayback: true,
    }],
    'expo-sqlite',
    [
      'expo-build-properties',
      { ios: { deploymentTarget: '18.0', useFrameworks: 'dynamic', buildReactNativeFromSource: true }, android: { compileSdkVersion: 37, targetSdkVersion: 37, buildToolsVersion: '37.0.0' } },
    ],
    ['react-native-enriched-markdown', { enableMath: true }],
    [
      'expo-image-picker',
      {
        photosPermission: 'Allow Pulpo to attach photos to your chats.',
        cameraPermission: 'Allow Pulpo to take photos to attach to your chats.',
        microphonePermission: 'Allow Pulpo to use the microphone for dictation.',
      },
    ],
    [
      'expo-splash-screen',
      {
        backgroundColor: '#FFFFFF',
        image: './assets/pulpo-splash.png',
        imageWidth: 112,
        resizeMode: 'contain',
        dark: { backgroundColor: '#000000', image: './assets/pulpo-splash.png' },
      },
    ],
  ],
  extra: {
    defaultInstanceUrl,
    passkeyDomains,
    androidPasskeyDomains: (process.env.PULPO_ANDROID_PASSKEY_DOMAINS ?? '').split(',').map((value) => httpsHostname(value.trim())).filter(Boolean),
  },
}

export default config
