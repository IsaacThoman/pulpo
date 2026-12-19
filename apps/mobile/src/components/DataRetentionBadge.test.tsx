// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  barrelLoaded: 0,
}))

vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T) => styles },
}))
vi.mock('../platform/AppPressable', () => ({
  AppPressable: ({ children }: { children?: React.ReactNode }) => createElement('button', null, children),
}))
vi.mock('../platform/materialActions', () => ({ showAlert: vi.fn() }))
vi.mock('lucide-react-native/icons/circle', () => ({
  default: () => createElement('svg', { 'data-icon': 'circle' }),
}))
vi.mock('lucide-react-native/icons/shield', () => ({
  default: () => createElement('svg', { 'data-icon': 'shield' }),
}))
vi.mock('lucide-react-native/icons/shield-alert', () => ({
  default: () => createElement('svg', { 'data-icon': 'shield-alert' }),
}))
vi.mock('lucide-react-native/icons/shield-check', () => ({
  default: () => createElement('svg', { 'data-icon': 'shield-check' }),
}))
vi.mock('lucide-react-native/icons', () => {
  mocks.barrelLoaded += 1
  return {
    Lock: () => createElement('svg', { 'data-icon': 'lock' }),
  }
})

import { DataRetentionBadge } from './DataRetentionBadge'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root
let container: HTMLDivElement

beforeEach(() => {
  mocks.barrelLoaded = 0
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('DataRetentionBadge', () => {
  it.each(['shield', 'shield-check', 'shield-alert', 'circle'] as const)('renders default icon %s without loading the full lucide icon map', async (icon) => {
    await act(async () => root.render(createElement(DataRetentionBadge, {
      tag: { name: 'Zero retention', description: 'Not stored', icon, color: '#0a7233' },
    })))
    expect(container.querySelector(`[data-icon="${icon}"]`)).not.toBeNull()
    expect(mocks.barrelLoaded).toBe(0)
  })
})
