// App entry: the Expo Router app, plus the Android assistant panel's headless JS task.
import 'expo-router/entry'
import { AppRegistry } from 'react-native'
import { ASSISTANT_HEADLESS_TASK } from './modules/pulpo-assistant/src/panel'
import { configureClientPlatform } from './src/api/client'
import { mobileClientPlatform } from './src/api/clientPlatform'

// Global setup shared by the app and headless tasks, which run without the React tree.
configureClientPlatform(mobileClientPlatform())

// Native starts this task when the assistant panel shows; see src/features/assistant/headless.ts.
// It is required lazily so the app's own start-up does not load the assistant controller.
AppRegistry.registerHeadlessTask(ASSISTANT_HEADLESS_TASK, () => async () => {
  const { runAssistantSession } = require('./src/features/assistant/headless') as typeof import('./src/features/assistant/headless')
  await runAssistantSession()
})
