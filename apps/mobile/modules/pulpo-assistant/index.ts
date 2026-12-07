export {
  default,
  addAssistantListener,
  clearPendingAssistContext,
  dismissAssistantOverlay,
  getPendingAssistContext,
  isDefaultAssistant,
  isPulpoAssistantAvailable,
  onAssistInvoked,
  onSpeechEnd,
  onSpeechError,
  onSpeechPartial,
  onSpeechResult,
  openDefaultAssistantSettings,
  startNativeSpeechRecognition,
  stopNativeSpeechRecognition,
} from './src/PulpoAssistantModule'

export type {
  AssistContext,
  AssistInvokedEvent,
  AssistantEventSubscription,
  PulpoAssistantApi,
  PulpoAssistantEventName,
  PulpoAssistantEvents,
  SpeechErrorEvent,
  SpeechPartialEvent,
  SpeechResultEvent,
} from './src/PulpoAssistantModule'
