// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  platform: { OS: 'android' as 'android' | 'ios' },
  dimensionListeners: new Set<() => void>(),
  addEventListenerCalls: 0,
  removeCalls: 0,
  renderedProps: [] as Array<Record<string, unknown>>,
  theme: {
    isDark: false,
    background: '#ffffff',
    elevated: '#f5f5f5',
    elevated2: '#eeeeee',
    glass: '#f5f5f5',
    text: '#111111',
    secondary: '#555555',
    tertiary: '#888888',
    separator: '#dddddd',
    accent: '#0066cc',
    accentText: '#ffffff',
    blue: '#0066cc',
    green: '#0a7233',
    orange: '#a24b00',
    red: '#cc0000',
    disabledBackground: '#e0e0e0',
    disabledText: '#999999',
    fill: '#f0f0f0',
    fillStrong: '#e4e4e4',
    shadow: '#000000',
  },
}))

vi.mock('react-native', () => ({
  Platform: mocks.platform,
  Dimensions: {
    get: () => ({ width: 400, height: 800, scale: 2, fontScale: 1 }),
    addEventListener: (_event: string, listener: () => void) => {
      mocks.addEventListenerCalls += 1
      mocks.dimensionListeners.add(listener)
      return {
        remove: () => {
          mocks.removeCalls += 1
          mocks.dimensionListeners.delete(listener)
        },
      }
    },
  },
  Linking: { openURL: vi.fn() },
  StyleSheet: {
    create: <T,>(styles: T) => styles,
    flatten: (input: unknown) => input,
  },
}))

vi.mock('react-native-enriched-markdown', () => ({
  EnrichedMarkdownText: (props: Record<string, unknown>) => {
    mocks.renderedProps.push(props)
    return createElement('div', { 'data-markdown': String(props.markdown) })
  },
}))

vi.mock('../features/chat/shareLinks', () => ({ openShareLinkInApp: () => false }))
vi.mock('../features/files/links', () => ({ openFilesLinkInApp: () => false }))
vi.mock('../mockup5/src/store/prototypeStore', () => ({
  usePrototypeStore: (selector: (state: { preferences: { textSize: 'normal' } }) => unknown) => selector({ preferences: { textSize: 'normal' } }),
}))
vi.mock('../store/session', () => ({
  useSessionStore: (selector: (state: { instanceUrl: string }) => unknown) => selector({ instanceUrl: 'https://pulpo.test' }),
}))
vi.mock('../platform/materialTheme', () => ({ usePlatformThemeVersion: () => 0 }))
vi.mock('../platform/selectionColors', () => ({ materialSelectionColors: () => undefined }))
vi.mock('../theme', () => ({ useAppTheme: () => mocks.theme }))
vi.mock('./markdownActions', () => ({ openMarkdownLink: vi.fn(), showMarkdownLinkMenu: vi.fn() }))

import { SafeMarkdown } from './SafeMarkdown'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root
let container: HTMLDivElement

beforeEach(() => {
  mocks.platform.OS = 'android'
  mocks.addEventListenerCalls = 0
  mocks.removeCalls = 0
  mocks.dimensionListeners.clear()
  mocks.renderedProps.length = 0
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('SafeMarkdown performance guards', () => {
  it('omits onLayout on plain-text Android messages and attaches it only when math delimiters are present', async () => {
    await act(async () => root.render(
      <div>
        <SafeMarkdown>Hello plain markdown message.</SafeMarkdown>
        <SafeMarkdown>{'Inline math $E = mc^2$'}</SafeMarkdown>
        <SafeMarkdown>{'LaTeX \\(x + y\\)'}</SafeMarkdown>
      </div>,
    ))

    expect(mocks.renderedProps).toHaveLength(3)
    expect(mocks.renderedProps[0]!.onLayout).toBeUndefined()
    expect(typeof mocks.renderedProps[1]!.onLayout).toBe('function')
    expect(typeof mocks.renderedProps[2]!.onLayout).toBe('function')
  })

  it('shares a single Dimensions change listener across many instances and reuses cached markdownStyle', async () => {
    await act(async () => root.render(
      <div>
        {Array.from({ length: 10 }, (_, index) => (
          <SafeMarkdown key={index}>{`Message ${index}`}</SafeMarkdown>
        ))}
      </div>,
    ))

    expect(mocks.addEventListenerCalls).toBe(1)
    expect(mocks.dimensionListeners.size).toBe(1)
    expect(mocks.renderedProps).toHaveLength(10)
    const firstStyle = mocks.renderedProps[0]!.markdownStyle
    for (const props of mocks.renderedProps) {
      expect(props.markdownStyle).toBe(firstStyle)
    }

    await act(async () => root.render(null))
    expect(mocks.removeCalls).toBe(1)
    expect(mocks.dimensionListeners.size).toBe(0)
  })
})
