// @vitest-environment jsdom
import { act, createElement, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const renders = vi.hoisted(() => ({ count: 0 }))
vi.mock('react-native', () => ({ useWindowDimensions: () => ({ width: 412, fontScale: 1 }) }))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: () => null }))
vi.mock('react-native-keyboard-controller', () => ({ KeyboardAvoidingView: () => null }))
vi.mock('react-native-gesture-handler', () => ({ Gesture: {}, GestureDetector: () => null }))
vi.mock('./materialIcons', () => ({ materialIcon: (name: string) => name }))
vi.mock('./haptics', () => ({ Haptics: {} }))
vi.mock('@expo/ui/jetpack-compose/modifiers', () => Object.fromEntries(['clickable', 'defaultMinSize', 'fillMaxWidth', 'padding', 'semantics', 'size', 'verticalScroll', 'weight', 'width', 'wrapContentWidth'].map(name => [name, () => ({})])))
vi.mock('@expo/ui/jetpack-compose', () => {
  const Container = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  return {
    Host: Container, Box: Container, Column: Container, Row: Container, Text: Container, Icon: () => null, RadioButton: () => null, Spacer: () => null, HorizontalDivider: () => null,
    TextButton: Container, IconButton: Container, FilledIconButton: Container, FilledTonalIconButton: Container,
    DropdownMenu: Object.assign(Container, { Trigger: Container, Items: Container }),
    DropdownMenuItem: Object.assign(Container, { Text: Container, LeadingIcon: Container, TrailingIcon: Container }),
    // Material controls read the palette on every render.
    useMaterialColors: () => { renders.count += 1; return {} },
  }
})
import { MaterialIconButton, MaterialMenu } from './MaterialUI.android'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root, container: HTMLDivElement
beforeEach(() => { renders.count = 0; container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(async () => { await act(async () => root.unmount()); container.remove() })

const onPress = () => undefined
const actions = [{ label: 'Photos', icon: 'photo', onPress }]

it('re-renders neither menus nor icon buttons when a parent re-renders with the same props', async () => {
  let tick!: () => void
  function Toolbar() {
    const [, setCount] = useState(0)
    tick = () => setCount((count) => count + 1)
    return createElement('div', null,
      createElement(MaterialMenu, { label: 'Add attachment', icon: 'plus', actions }),
      createElement(MaterialIconButton, { label: 'Dictate', icon: 'mic', onPress }))
  }
  await act(async () => root.render(createElement(Toolbar)))
  const mounted = renders.count
  expect(mounted).toBeGreaterThan(0)
  // A streamed reply used to re-render the chat screen, and so these controls, ten times a second.
  for (let index = 0; index < 10; index += 1) await act(async () => tick())
  expect(renders.count).toBe(mounted)
})
