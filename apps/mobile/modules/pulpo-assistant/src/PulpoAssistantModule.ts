import type { NativeModule } from 'expo'
import type { AssistantPanelIntentEvent } from './panel'

export interface AssistContext {
  text?: string
  packageName?: string
  title?: string
  screenshotPath?: string
  capturedAt: number
}

export interface SpeechPartialEvent {
  text: string
}

export interface SpeechResultEvent {
  text: string
  isFinal: boolean
}

export interface SpeechErrorEvent {
  code: number
  message: string
}

export interface AssistInvokedEvent {
  source: string
  timestamp: number
}

export type PulpoAssistantEvents = {
  onSpeechPartial(event: SpeechPartialEvent): void
  onSpeechResult(event: SpeechResultEvent): void
  onSpeechError(event: SpeechErrorEvent): void
  onSpeechEnd(event: Record<string, never>): void
  onAssistInvoked(event: AssistInvokedEvent): void
  /** A user intent from the native assistant panel; see `panel.ts`. */
  onPanelIntent(event: AssistantPanelIntentEvent): void
}

export type PulpoAssistantEventName = keyof PulpoAssistantEvents

declare class PulpoAssistantNativeModule extends NativeModule<PulpoAssistantEvents> {
  isDefaultAssistant(): Promise<boolean>
  openDefaultAssistantSettings(): Promise<void>
  getPendingAssistContext(): Promise<AssistContext | null>
  clearPendingAssistContext(): Promise<void>
  startNativeSpeechRecognition(locale?: string): Promise<boolean>
  stopNativeSpeechRecognition(): Promise<void>
  dismissAssistantOverlay(): Promise<void>
  /** Temporarily hides/restores the active native assistant panel without ending the session. */
  setPanelObscured(obscured: boolean): Promise<boolean>
  /** Hides the native panel if one is showing, ending its session. Absent from older binaries. */
  endPanelSession?(): Promise<boolean>
  /** Renders a JSON-encoded `AssistantPanelState` in every attached native panel. */
  setPanelState(json: string): void
  /** Marks the JS controller ready; native flushes queued `onPanelIntent` events. */
  attachPanelController(): void
  /** Native queues intents again until the next attach. */
  detachPanelController(): void
  /** Hides the native panel and opens `url` (a `pulpo://` deep link) in the main app. */
  openAppUrl(url: string): Promise<void>
}

export interface AssistantEventSubscription {
  remove(): void
}

const NOOP_SUBSCRIPTION: AssistantEventSubscription = {
  remove() {},
}

let cachedNativeModule: PulpoAssistantNativeModule | null | undefined

function getNativeModule(): PulpoAssistantNativeModule | null {
  if (cachedNativeModule !== undefined) {
    return cachedNativeModule
  }
  try {
    const expo = require('expo') as {
      requireOptionalNativeModule?: <T>(name: string) => T | null
    }
    cachedNativeModule = expo.requireOptionalNativeModule?.<PulpoAssistantNativeModule>('PulpoAssistant') ?? null
  } catch {
    cachedNativeModule = null
  }
  return cachedNativeModule
}

export function isPulpoAssistantAvailable(): boolean {
  return getNativeModule() !== null
}

export async function isDefaultAssistant(): Promise<boolean> {
  const nativeModule = getNativeModule()
  if (!nativeModule) return false
  return nativeModule.isDefaultAssistant()
}

export async function openDefaultAssistantSettings(): Promise<void> {
  const nativeModule = getNativeModule()
  if (!nativeModule) return
  return nativeModule.openDefaultAssistantSettings()
}

export async function getPendingAssistContext(): Promise<AssistContext | null> {
  const nativeModule = getNativeModule()
  if (!nativeModule) return null
  return nativeModule.getPendingAssistContext()
}

export async function clearPendingAssistContext(): Promise<void> {
  const nativeModule = getNativeModule()
  if (!nativeModule) return
  return nativeModule.clearPendingAssistContext()
}

export async function startNativeSpeechRecognition(locale?: string): Promise<boolean> {
  const nativeModule = getNativeModule()
  if (!nativeModule) return false
  return nativeModule.startNativeSpeechRecognition(locale)
}

export async function stopNativeSpeechRecognition(): Promise<void> {
  const nativeModule = getNativeModule()
  if (!nativeModule) return
  return nativeModule.stopNativeSpeechRecognition()
}

export async function dismissAssistantOverlay(): Promise<void> {
  const nativeModule = getNativeModule()
  if (!nativeModule) return
  return nativeModule.dismissAssistantOverlay()
}

/** Ends the native panel's session if a panel is showing; resolves whether one was. */
export async function endPanelSession(): Promise<boolean> {
  const nativeModule = getNativeModule()
  if (!nativeModule?.endPanelSession) return false
  return nativeModule.endPanelSession()
}

export async function setPanelObscured(obscured: boolean): Promise<boolean> {
  const nativeModule = getNativeModule()
  if (!nativeModule?.setPanelObscured) return false
  return nativeModule.setPanelObscured(obscured)
}

export function setPanelState(json: string): void {
  getNativeModule()?.setPanelState(json)
}

export function attachPanelController(): void {
  getNativeModule()?.attachPanelController()
}

export function detachPanelController(): void {
  getNativeModule()?.detachPanelController()
}

export async function openAppUrl(url: string): Promise<void> {
  const nativeModule = getNativeModule()
  if (!nativeModule) return
  return nativeModule.openAppUrl(url)
}

export function onPanelIntent(listener: (event: AssistantPanelIntentEvent) => void): AssistantEventSubscription {
  return addAssistantListener('onPanelIntent', listener)
}

export function addAssistantListener<K extends PulpoAssistantEventName>(
  eventName: K,
  listener: PulpoAssistantEvents[K],
): AssistantEventSubscription {
  const nativeModule = getNativeModule()
  if (!nativeModule) return NOOP_SUBSCRIPTION
  return nativeModule.addListener(eventName, listener)
}

export function onSpeechPartial(listener: (event: SpeechPartialEvent) => void): AssistantEventSubscription {
  return addAssistantListener('onSpeechPartial', listener)
}

export function onSpeechResult(listener: (event: SpeechResultEvent) => void): AssistantEventSubscription {
  return addAssistantListener('onSpeechResult', listener)
}

export function onSpeechError(listener: (event: SpeechErrorEvent) => void): AssistantEventSubscription {
  return addAssistantListener('onSpeechError', listener)
}

export function onSpeechEnd(listener: (event: Record<string, never>) => void): AssistantEventSubscription {
  return addAssistantListener('onSpeechEnd', listener)
}

export function onAssistInvoked(listener: (event: AssistInvokedEvent) => void): AssistantEventSubscription {
  return addAssistantListener('onAssistInvoked', listener)
}

export interface PulpoAssistantApi {
  readonly isAvailable: boolean
  isDefaultAssistant: typeof isDefaultAssistant
  openDefaultAssistantSettings: typeof openDefaultAssistantSettings
  getPendingAssistContext: typeof getPendingAssistContext
  clearPendingAssistContext: typeof clearPendingAssistContext
  startNativeSpeechRecognition: typeof startNativeSpeechRecognition
  stopNativeSpeechRecognition: typeof stopNativeSpeechRecognition
  dismissAssistantOverlay: typeof dismissAssistantOverlay
  setPanelObscured: typeof setPanelObscured
  addListener: typeof addAssistantListener
  onSpeechPartial: typeof onSpeechPartial
  onSpeechResult: typeof onSpeechResult
  onSpeechError: typeof onSpeechError
  onSpeechEnd: typeof onSpeechEnd
  onAssistInvoked: typeof onAssistInvoked
}

const PulpoAssistant: PulpoAssistantApi = {
  get isAvailable() {
    return isPulpoAssistantAvailable()
  },
  isDefaultAssistant,
  openDefaultAssistantSettings,
  getPendingAssistContext,
  clearPendingAssistContext,
  startNativeSpeechRecognition,
  stopNativeSpeechRecognition,
  dismissAssistantOverlay,
  setPanelObscured,
  addListener: addAssistantListener,
  onSpeechPartial,
  onSpeechResult,
  onSpeechError,
  onSpeechEnd,
  onAssistInvoked,
}

export default PulpoAssistant
