// @vitest-environment jsdom
import { act, createElement, type ChangeEvent, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResponseSnapshot } from '@pulpo/contracts'

const mocks = vi.hoisted(() => ({
  sessionState: {
    status: 'authenticated' as 'authenticated' | 'anonymous' | 'hydrating' | 'pending',
    user: { id: 'user-1', name: 'Isaac' } as { id: string; name: string } | null,
    instanceUrl: 'https://pulpo.baby',
    config: { capabilities: { dictation: true } },
  },
  preferencesState: {
    automaticChatExpiration: '24h' as 'disabled' | '24h' | '7d',
    newChatAutoExpire: false,
    defaultModelId: 'gpt-5' as string | null,
  },
  prototypeModels: [
    { id: 'gpt-5', name: 'GPT-5', agentEnabled: true, enabled: true },
  ],
  apiRequest: vi.fn(),
  cancelResponse: vi.fn(),
  continuePastCostLimit: vi.fn(),
  persistChat: vi.fn(),
  uploadAttachment: vi.fn(),
  phoneToolsAccess: true,
  readAloud: vi.fn(async () => undefined),
  speechStop: vi.fn(),
  speechSnapshot: { key: null as string | null, phase: 'idle' as 'idle' | 'loading' | 'playing' | 'paused' | 'ended' },
  speechListeners: new Set<() => void>(),
  routerReplace: vi.fn(),
  routerBack: vi.fn(),
  subscribeToChat: vi.fn(() => vi.fn()),
  subscribeToResponse: vi.fn(() => vi.fn()),
  uuidCounter: 0,
}))

vi.mock('react-native', () => {
  class FakeAnimatedValue {
    constructor(public value: number) {}
    setValue(next: number) { this.value = next }
    interpolate() { return 0 }
  }
  const makeAnimation = () => ({ start: (cb?: () => void) => cb?.(), stop: () => undefined })
  return {
    Platform: { OS: 'android' },
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Animated: {
      Value: FakeAnimatedValue,
      View: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
      timing: makeAnimation,
      sequence: makeAnimation,
      loop: makeAnimation,
    },
    View: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
    ScrollView: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
    KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
    ActivityIndicator: () => createElement('span', null, 'loading'),
    Text: ({ children }: { children?: ReactNode }) => createElement('span', null, children),
    Pressable: ({
      children,
      onPress,
      disabled,
      accessibilityLabel,
    }: {
      children?: ReactNode
      onPress?: () => void
      disabled?: boolean
      accessibilityLabel?: string
    }) =>
      createElement(
        'button',
        { onClick: onPress, disabled: Boolean(disabled), 'aria-label': accessibilityLabel },
        children,
      ),
    TextInput: ({
      value,
      onChangeText,
      accessibilityLabel,
      placeholder,
    }: {
      value: string
      onChangeText: (text: string) => void
      accessibilityLabel?: string
      placeholder?: string
    }) =>
      createElement('input', {
        value,
        placeholder,
        'aria-label': accessibilityLabel,
        onChange: (event: ChangeEvent<HTMLInputElement>) => onChangeText(event.target.value),
      }),
  }
})

vi.mock('expo-crypto', () => ({
  randomUUID: () => `550e8400-e29b-41d4-a716-44665544000${++mocks.uuidCounter}`,
}))

vi.mock('expo-file-system', () => ({
  File: class {
    exists = true
    size = 4096
  },
}))

vi.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => null,
}))

vi.mock('lucide-react-native', () => {
  const icon = (name: string) => () => createElement('span', { 'data-icon': name })
  return {
    AlarmClock: icon('AlarmClock'),
    AppWindow: icon('AppWindow'),
    ArrowUp: icon('ArrowUp'),
    Bell: icon('Bell'),
    Bookmark: icon('Bookmark'),
    Calendar: icon('Calendar'),
    Check: icon('Check'),
    Clipboard: icon('Clipboard'),
    Clock: icon('Clock'),
    Compass: icon('Compass'),
    Contact: icon('Contact'),
    ExternalLink: icon('ExternalLink'),
    FileDiff: icon('FileDiff'),
    FilePenLine: icon('FilePenLine'),
    FilePlus: icon('FilePlus'),
    FileText: icon('FileText'),
    FolderDown: icon('FolderDown'),
    FolderInput: icon('FolderInput'),
    FolderOpen: icon('FolderOpen'),
    FolderPlus: icon('FolderPlus'),
    FolderSearch: icon('FolderSearch'),
    FolderUp: icon('FolderUp'),
    Globe: icon('Globe'),
    Image: icon('Image'),
    Keyboard: icon('Keyboard'),
    List: icon('List'),
    MapPin: icon('MapPin'),
    MessageSquare: icon('MessageSquare'),
    Mic: icon('Mic'),
    MicOff: icon('MicOff'),
    MonitorSmartphone: icon('MonitorSmartphone'),
    Mouse: icon('Mouse'),
    MousePointerClick: icon('MousePointerClick'),
    Move: icon('Move'),
    Navigation: icon('Navigation'),
    Paperclip: icon('Paperclip'),
    Phone: icon('Phone'),
    RotateCcw: icon('RotateCcw'),
    Search: icon('Search'),
    Settings: icon('Settings'),
    Smartphone: icon('Smartphone'),
    Sparkles: icon('Sparkles'),
    Square: icon('Square'),
    Terminal: icon('Terminal'),
    TextCursorInput: icon('TextCursorInput'),
    Timer: icon('Timer'),
    Trash2: icon('Trash2'),
    Users: icon('Users'),
    Volume2: icon('Volume2'),
    Wrench: icon('Wrench'),
    X: icon('X'),
    Zap: icon('Zap'),
  }
})

vi.mock('expo-haptics', () => ({
  selectionAsync: vi.fn(async () => undefined),
  impactAsync: vi.fn(async () => undefined),
  ImpactFeedbackStyle: { Light: 'light' },
}))

vi.mock('expo-router', () => ({
  router: {
    replace: mocks.routerReplace,
    back: mocks.routerBack,
    canGoBack: () => false,
  },
}))

vi.mock('../../api/client', () => ({
  apiRequest: mocks.apiRequest,
  mobileApi: { models: vi.fn(async () => ({ agentAvailable: true, data: [] })) },
}))

vi.mock('../../data/database', () => ({
  cacheNamespace: (url: string, userId: string) => `${url}|${userId}`,
  getValue: vi.fn(async () => null),
  setValue: vi.fn(async () => undefined),
}))

vi.mock('../../theme', () => ({
  useAppTheme: () => ({
    isDark: true,
    background: '#000',
    elevated: '#1c1c1e',
    elevated2: '#252527',
    glass: '#1c1c1e',
    text: '#f7f7f8',
    secondary: '#a1a1a8',
    tertiary: '#696970',
    separator: '#333',
    accent: '#fff',
    accentText: '#09090a',
    blue: '#65A7FF',
    green: '#32D769',
    orange: '#FF9F3F',
    red: '#FF5C5C',
    disabledBackground: '#48484a',
    disabledText: '#f7f7f8',
    fill: '#222',
    fillStrong: '#2c2c2e',
    shadow: '#000',
  }),
}))

vi.mock('../../store/session', () => ({
  useSessionStore: (selector: (s: typeof mocks.sessionState) => unknown) => selector(mocks.sessionState),
}))

vi.mock('../../store/preferences', () => ({
  usePreferencesStore: (selector: (s: typeof mocks.preferencesState) => unknown) => selector(mocks.preferencesState),
}))

vi.mock('../../mockup5/src/store/prototypeStore', () => ({
  usePrototypeStore: (selector: (s: { models: typeof mocks.prototypeModels; phoneToolsAccess: boolean }) => unknown) =>
    selector({ models: mocks.prototypeModels, phoneToolsAccess: mocks.phoneToolsAccess }),
}))

vi.mock('../chat/api', () => ({
  cancelResponse: mocks.cancelResponse,
  continuePastCostLimit: mocks.continuePastCostLimit,
  persistChat: mocks.persistChat,
  uploadAttachment: mocks.uploadAttachment,
}))

vi.mock('../chat/useDictation', () => ({
  useDictation: () => ({
    phase: 'idle',
    busy: false,
    isBusy: () => false,
    start: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
  }),
}))

vi.mock('../speech/playback', () => ({
  readAloud: mocks.readAloud,
  speechPlayback: {
    subscribe: (listener: () => void) => {
      mocks.speechListeners.add(listener)
      return () => mocks.speechListeners.delete(listener)
    },
    getSnapshot: () => mocks.speechSnapshot,
    stop: mocks.speechStop,
  },
}))

vi.mock('../../providers/realtimeStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../providers/realtimeStore')>()
  return {
    ...actual,
    subscribeToChat: mocks.subscribeToChat,
    subscribeToResponse: mocks.subscribeToResponse,
  }
})

import { useRealtimeStore } from '../../providers/realtimeStore'
import { activePhoneSessionIds, clearPhoneSessions, usePhoneToolsStore } from '../phone-tools'
import {
  setPulpoAssistantBridgeForTesting,
  type AssistContext,
  type PulpoAssistantBridge,
  type SpeechPartialEvent,
  type SpeechResultEvent,
} from './nativeBridge'
import { AssistantOverlayScreen } from './AssistantOverlayScreen'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let container: HTMLDivElement
let root: Root
let partialListeners: Array<(e: SpeechPartialEvent) => void>
let resultListeners: Array<(e: SpeechResultEvent) => void>
let endListeners: Array<() => void>
let pendingContext: AssistContext | null

function createAssistantBridge(): PulpoAssistantBridge {
  return {
    isAvailable: () => true,
    isDefaultAssistant: vi.fn(async () => true),
    openDefaultAssistantSettings: vi.fn(async () => undefined),
    getPendingAssistContext: vi.fn(async () => pendingContext),
    clearPendingAssistContext: vi.fn(async () => { pendingContext = null }),
    startNativeSpeechRecognition: vi.fn(async () => true),
    stopNativeSpeechRecognition: vi.fn(async () => undefined),
    dismissAssistantOverlay: vi.fn(async () => undefined),
    addSpeechPartialListener: (fn) => {
      partialListeners.push(fn)
      return { remove: () => { partialListeners = partialListeners.filter((item) => item !== fn) } }
    },
    addSpeechResultListener: (fn) => {
      resultListeners.push(fn)
      return { remove: () => { resultListeners = resultListeners.filter((item) => item !== fn) } }
    },
    addSpeechErrorListener: () => ({ remove: vi.fn() }),
    addSpeechEndListener: (fn) => {
      endListeners.push(fn)
      return { remove: () => { endListeners = endListeners.filter((item) => item !== fn) } }
    },
  }
}

beforeEach(async () => {
  mocks.uuidCounter = 0
  mocks.apiRequest.mockReset()
  mocks.cancelResponse.mockReset()
  mocks.continuePastCostLimit.mockReset()
  mocks.persistChat.mockReset()
  mocks.uploadAttachment.mockReset()
  mocks.phoneToolsAccess = true
  mocks.prototypeModels = [
    { id: 'gpt-5', name: 'GPT-5', agentEnabled: true, enabled: true },
  ]
  mocks.readAloud.mockClear()
  mocks.speechStop.mockClear()
  mocks.routerReplace.mockClear()
  mocks.subscribeToChat.mockClear()
  mocks.subscribeToResponse.mockClear()
  mocks.sessionState = {
    status: 'authenticated',
    user: { id: 'user-1', name: 'Isaac' },
    instanceUrl: 'https://pulpo.baby',
    config: { capabilities: { dictation: true } },
  }
  mocks.preferencesState = {
    automaticChatExpiration: '24h',
    newChatAutoExpire: false,
    defaultModelId: 'gpt-5',
  }
  partialListeners = []
  resultListeners = []
  endListeners = []
  pendingContext = null

  clearPhoneSessions()
  useRealtimeStore.getState().resetSnapshots()
  usePhoneToolsStore.getState().reset()
  await usePhoneToolsStore.getState().hydrate('https://pulpo.baby|user-1')
  await usePhoneToolsStore.getState().enableCoreAssistant('android')
  await usePhoneToolsStore.getState().setAssistantAutoListen(false)

  setPulpoAssistantBridgeForTesting(createAssistantBridge())

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  clearPhoneSessions()
  setPulpoAssistantBridgeForTesting(null)
})

describe('AssistantOverlayScreen', () => {
  it('handles signed-out state gracefully', async () => {
    mocks.sessionState = { ...mocks.sessionState, status: 'anonymous', user: null }
    await act(async () => root.render(<AssistantOverlayScreen platformOverride="android" />))
    expect(container.textContent).toContain('Open Pulpo to sign in')
  })

  it('shows active phone plugins chip and keeps pending screen context opt-in until toggled', async () => {
    pendingContext = {
      title: 'Chrome — Flight confirmation',
      packageName: 'com.android.chrome',
      text: 'Flight AA123 departs 9:40 AM',
      capturedAt: Date.now(),
    }

    mocks.apiRequest.mockImplementation(async (_path: string, opts: { body: { chat: { clientId: string; temporary: boolean }; response: { clientId: string; input: string } } }) => ({
      chat: { id: opts.body.chat.clientId, temporary: opts.body.chat.temporary },
      response: {
        responseId: opts.body.response.clientId,
        status: 'in_progress',
        sequence: 1,
        output: [],
        usage: null,
        error: null,
        updatedAt: new Date().toISOString(),
      },
    }))

    await act(async () => root.render(<AssistantOverlayScreen platformOverride="android" />))

    expect(container.textContent).toContain('Calendar · Clock · Contacts')
    expect(container.textContent).toContain('Ask about this screen')
    expect(container.textContent).toContain('Chrome — Flight confirmation')

    // Send without toggling screen context -> screen text MUST NOT be uploaded
    const input = container.querySelector<HTMLInputElement>('[aria-label="Ask Pulpo"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, 'What time is it?')
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const sendBtn = container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!
    await act(async () => sendBtn.click())

    const firstBody = mocks.apiRequest.mock.calls[0]![1].body
    expect(firstBody.chat.temporary).toBe(true)
    expect(firstBody.response.input).toBe('What time is it?')
    expect(firstBody.response.input).not.toContain('Flight AA123')
    expect(activePhoneSessionIds()).toHaveLength(1)

    // Toggle "Ask about this screen" ON and send follow-up -> screen text IS included
    const screenToggle = container.querySelector<HTMLButtonElement>('[aria-label="Ask about this screen"]')!
    await act(async () => screenToggle.click())
    await act(async () => {
      setter.call(input, 'Add this flight to my calendar')
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.click())

    const secondBody = mocks.apiRequest.mock.calls[1]![1].body
    expect(secondBody.input).toContain('Flight AA123 departs 9:40 AM')
    expect(secondBody.input).toContain('Add this flight to my calendar')
  })

  it('streams native speech partial transcripts, auto-submits on end, renders tool pills + confirmation card + reply, auto-speaks, and supports Save chat & Open in Pulpo', async () => {
    await usePhoneToolsStore.getState().setAssistantAutoListen(true)
    await usePhoneToolsStore.getState().setAssistantAutoSpeak(true)

    let createdResponseId = ''
    let createdChatId = ''
    mocks.apiRequest.mockImplementation(async (_path: string, opts: { body: { chat: { clientId: string; temporary: boolean }; response: { clientId: string } } }) => {
      createdChatId = opts.body.chat.clientId
      createdResponseId = opts.body.response.clientId
      const snapshot: ResponseSnapshot = {
        responseId: createdResponseId,
        status: 'in_progress',
        sequence: 1,
        output: [
          { type: 'pulpo_tool', id: 'tool-1', tool: 'calendar_create_event', status: 'running' },
          {
            id: 'conf-1',
            type: 'pulpo_phone_confirmation',
            status: 'awaiting_decision',
            tool: 'calendar_create_event',
            capability: 'calendar',
            title: 'Create calendar event',
            summary: 'Team standup tomorrow at 9 AM',
            requested_at: '2026-12-07T01:00:00.000Z',
            expires_at: '2026-12-07T01:02:00.000Z',
          },
        ],
        usage: null,
        error: null,
        updatedAt: new Date().toISOString(),
      }
      return { chat: { id: createdChatId, temporary: opts.body.chat.temporary }, response: snapshot }
    })
    mocks.persistChat.mockResolvedValue({ id: 'saved', temporary: false })

    const onOpenInApp = vi.fn()
    await act(async () =>
      root.render(<AssistantOverlayScreen source="voice" onOpenInApp={onOpenInApp} platformOverride="android" />),
    )

    // Simulate live speech partial + end
    await act(async () => {
      partialListeners.forEach((fn) => fn({ text: 'Schedule team standup tomorrow at 9' }))
    })
    const input = container.querySelector<HTMLInputElement>('[aria-label="Ask Pulpo"]')!
    expect(input.value).toBe('Schedule team standup tomorrow at 9')

    await act(async () => {
      endListeners.forEach((fn) => fn())
    })

    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/chats/start', expect.anything())
    expect(container.textContent).toContain('Creating calendar event…')
    expect(container.textContent).toContain('Create calendar event')
    expect(container.textContent).toContain('Team standup tomorrow at 9 AM')

    // Complete streaming response -> triggers auto-speak
    await act(async () => {
      useRealtimeStore.getState().receiveSnapshot({
        responseId: createdResponseId,
        status: 'completed',
        sequence: 2,
        output: [
          { type: 'message', content: [{ type: 'output_text', text: 'Done — added Team standup for 9 AM.' }] },
        ],
        usage: null,
        error: null,
        updatedAt: new Date().toISOString(),
      })
    })

    expect(container.textContent).toContain('Done — added Team standup for 9 AM.')
    expect(mocks.readAloud).toHaveBeenCalledWith(
      `assistant:${createdResponseId}`,
      'Done — added Team standup for 9 AM.',
    )

    // Save temporary chat
    const saveBtn = container.querySelector<HTMLButtonElement>('[aria-label="Save chat"]')!
    await act(async () => saveBtn.click())
    expect(mocks.persistChat).toHaveBeenCalledWith(createdChatId)
    expect(container.textContent).toContain('Saved')

    // Open in Pulpo
    const openBtn = container.querySelector<HTMLButtonElement>('[aria-label="Open in Pulpo"]')!
    await act(async () => openBtn.click())
    expect(onOpenInApp).toHaveBeenCalledWith(createdChatId)
  })

  it('uploads captured screenshots before clearing context and omits phone tools when disabled by the server', async () => {
    mocks.phoneToolsAccess = false
    pendingContext = {
      title: 'Photos',
      packageName: 'com.google.android.apps.photos',
      screenshotPath: '/cache/pulpo-assist-screen.jpg',
      capturedAt: Date.now(),
    }
    mocks.uploadAttachment.mockResolvedValue({
      id: 'att-screen-1',
      originalName: 'screen.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 4096,
      status: 'ready',
    })
    mocks.apiRequest.mockImplementation(async (_path: string, opts: { body: { chat: { clientId: string; temporary: boolean }; response: { clientId: string } } }) => ({
      chat: { id: opts.body.chat.clientId, temporary: opts.body.chat.temporary },
      response: {
        responseId: opts.body.response.clientId,
        status: 'in_progress',
        sequence: 1,
        output: [],
        usage: null,
        error: null,
        updatedAt: new Date().toISOString(),
      },
    }))

    await act(async () => root.render(<AssistantOverlayScreen platformOverride="android" />))

    const screenToggle = container.querySelector<HTMLButtonElement>('[aria-label="Ask about this screen"]')!
    await act(async () => screenToggle.click())

    const input = container.querySelector<HTMLInputElement>('[aria-label="Ask Pulpo"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, 'What is in this image?')
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.click())

    expect(mocks.uploadAttachment).toHaveBeenCalledTimes(1)
    const startBody = mocks.apiRequest.mock.calls[0]![1].body
    expect(startBody.response.attachmentIds).toEqual(['att-screen-1'])
    expect(startBody.response.phone).toBeUndefined()
  })

  it('prefers an agent-capable model when the default chat model disables tools, and omits phone tools when no agent model exists', async () => {
    mocks.preferencesState = {
      ...mocks.preferencesState,
      defaultModelId: 'plain-model',
    }
    mocks.prototypeModels = [
      { id: 'plain-model', name: 'Plain', agentEnabled: false, enabled: true },
      { id: 'gpt-5', name: 'GPT-5', agentEnabled: true, enabled: true },
    ]
    mocks.apiRequest.mockImplementation(async (_path: string, opts: { body: { chat: { clientId: string; temporary: boolean }; response: { clientId: string } } }) => ({
      chat: { id: opts.body.chat.clientId, temporary: opts.body.chat.temporary },
      response: {
        responseId: opts.body.response.clientId,
        status: 'in_progress',
        sequence: 1,
        output: [],
        usage: null,
        error: null,
        updatedAt: new Date().toISOString(),
      },
    }))

    await act(async () => root.render(<AssistantOverlayScreen platformOverride="android" />))

    const input = container.querySelector<HTMLInputElement>('[aria-label="Ask Pulpo"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, 'Set a timer for 2 minutes')
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.click())

    const firstStartBody = mocks.apiRequest.mock.calls[0]![1].body
    expect(firstStartBody.chat.modelId).toBe('gpt-5')
    expect(firstStartBody.response.modelId).toBe('gpt-5')
    expect(firstStartBody.response.phone).toBeDefined()

    // Now render with only a non-agent model available -> must omit phone selection
    await act(async () => root.unmount())
    mocks.apiRequest.mockClear()
    mocks.prototypeModels = [
      { id: 'plain-model', name: 'Plain', agentEnabled: false, enabled: true },
    ]
    root = createRoot(container)
    await act(async () => root.render(<AssistantOverlayScreen platformOverride="android" />))

    const input2 = container.querySelector<HTMLInputElement>('[aria-label="Ask Pulpo"]')!
    await act(async () => {
      setter.call(input2, 'Hello there')
      input2.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.click())

    const secondStartBody = mocks.apiRequest.mock.calls[0]![1].body
    expect(secondStartBody.chat.modelId).toBe('plain-model')
    expect(secondStartBody.response.phone).toBeUndefined()
  })

  it('renders cost-limit pauses and lets the user continue past the limit', async () => {
    let createdResponseId = ''
    mocks.apiRequest.mockImplementation(async (_path: string, opts: { body: { chat: { clientId: string; temporary: boolean }; response: { clientId: string } } }) => {
      createdResponseId = opts.body.response.clientId
      return {
        chat: { id: opts.body.chat.clientId, temporary: opts.body.chat.temporary },
        response: {
          responseId: createdResponseId,
          status: 'in_progress',
          sequence: 1,
          output: [],
          usage: null,
          error: null,
          updatedAt: new Date().toISOString(),
        },
      }
    })
    mocks.continuePastCostLimit.mockImplementation(async (id: string) => ({
      responseId: id,
      status: 'in_progress',
      sequence: 3,
      output: [
        {
          id: 'cost-limit-1',
          type: 'pulpo_cost_limit',
          status: 'continued',
          threshold_micros: 100_000,
          limit_micros: 100_000,
          cost_micros: 120_000,
          paused_at: new Date().toISOString(),
        },
      ],
      usage: null,
      error: null,
      updatedAt: new Date().toISOString(),
    }))

    await act(async () => root.render(<AssistantOverlayScreen platformOverride="android" />))

    const input = container.querySelector<HTMLInputElement>('[aria-label="Ask Pulpo"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, 'Check my week and organize events')
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.click())

    await act(async () => {
      useRealtimeStore.getState().receiveSnapshot({
        responseId: createdResponseId,
        status: 'in_progress',
        sequence: 2,
        output: [
          {
            id: 'cost-limit-1',
            type: 'pulpo_cost_limit',
            status: 'awaiting_confirmation',
            threshold_micros: 100_000,
            limit_micros: 100_000,
            cost_micros: 120_000,
            paused_at: new Date().toISOString(),
          },
        ],
        usage: null,
        error: null,
        updatedAt: new Date().toISOString(),
      })
    })

    expect(container.textContent).toContain('Paused at $0.10 cost limit')
    const continueBtn = container.querySelector<HTMLButtonElement>('[aria-label="Continue past cost limit"]')!
    await act(async () => continueBtn.click())

    expect(mocks.continuePastCostLimit).toHaveBeenCalledWith(createdResponseId)
    expect(container.textContent).not.toContain('Paused at $0.10 cost limit')
  })
})
