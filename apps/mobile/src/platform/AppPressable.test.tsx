// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PressableProps } from 'react-native'

const rendered = vi.hoisted(() => ({ props: null as Record<string, unknown> | null, layers: [] as Record<string, unknown>[] }))
vi.mock('react-native', async () => {
  const { createElement } = await import('react')
  const flatten = (style: unknown): Record<string, unknown> | undefined => {
    const parts = [style].flat(Infinity as 1).filter(Boolean) as Record<string, unknown>[]
    return parts.length ? Object.assign({}, ...parts) : undefined
  }
  return {
    Pressable: (props: Record<string, unknown> & { children: (state: { pressed: boolean }) => ReactNode }) => {
      rendered.props = props
      return createElement('div', null, typeof props.children === 'function' ? props.children({ pressed: true }) : props.children)
    },
    View: ({ style }: { style: unknown }) => { rendered.layers.push(flatten(style)!); return null },
    StyleSheet: { absoluteFill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }, create: (styles: unknown) => styles, flatten },
  }
})
vi.mock('../theme', () => ({ useAppTheme: () => ({ text: '#1C1B1F' }) }))
import { AppPressable } from './AppPressable.android'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root, container: HTMLDivElement
beforeEach(() => { rendered.props = null; rendered.layers = []; container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(async () => { await act(async () => root.unmount()); container.remove() })
const render = (props: PressableProps) => act(async () => { rendered.layers = []; root.render(<AppPressable {...props} />) })
const flat = (style: unknown) => Object.assign({}, ...[style].flat(Infinity as 1).filter(Boolean) as object[]) as Record<string, unknown>

describe('Android pressable', () => {
  it('ripples in the foreground with the onSurface pressed state layer', async () => {
    await render({ children: 'Open' })
    expect(rendered.props!.android_ripple).toEqual({ foreground: true, color: '#1C1B1F', alpha: 0.12 })
    expect(container.textContent).toBe('Open')
  })

  it('keeps iOS pressed styles off while children still see the press', async () => {
    const style = vi.fn(({ pressed }: { pressed: boolean }) => [{ padding: 4 }, pressed && { opacity: 0.6 }])
    await render({ style, children: ({ pressed }) => pressed ? 'down' : 'up' })
    expect(style).toHaveBeenCalledWith({ pressed: false, hovered: false })
    expect(flat(rendered.props!.style)).toEqual({ padding: 4 })
    expect(container.textContent).toBe('down')
  })

  it('lets a caller reshape the ripple, keeping its own colour undimmed', async () => {
    await render({ android_ripple: { borderless: true, radius: 20 } })
    expect(rendered.props!.android_ripple).toEqual({ foreground: true, color: '#1C1B1F', alpha: 0.12, borderless: true, radius: 20 })
    await render({ android_ripple: { color: '#FF0000' } })
    expect(rendered.props!.android_ripple).toEqual({ foreground: true, color: '#FF0000' })
  })

  it('is a plain Pressable when the ripple is turned off', async () => {
    const style = () => ({ opacity: 0.6 })
    await render({ android_ripple: null, style, children: 'Plain' })
    expect(rendered.props!.android_ripple).toBeNull()
    expect(rendered.props!.style).toBe(style)
    expect(rendered.props!.children).toBe('Plain')
  })

  it('clips the ripple to a rounded shape unless the target is borderless or sets overflow', async () => {
    await render({ style: { borderRadius: 12 } })
    expect(flat(rendered.props!.style)).toEqual({ borderRadius: 12, overflow: 'hidden' })
    await render({ style: { borderRadius: 12, overflow: 'visible' } })
    expect(flat(rendered.props!.style)).toEqual({ borderRadius: 12, overflow: 'visible' })
    await render({ style: { borderRadius: 12 }, android_ripple: { borderless: true } })
    expect(flat(rendered.props!.style)).toEqual({ borderRadius: 12 })
    await render({ style: { padding: 8 } })
    expect(flat(rendered.props!.style)).toEqual({ padding: 8 })
  })

  it('shows a state layer under keyboard focus and a lighter one under a pointer', async () => {
    const onFocus = vi.fn(), onBlur = vi.fn()
    await render({ style: { borderTopLeftRadius: 8 }, onFocus, onBlur })
    expect(rendered.layers).toEqual([])
    await act(async () => { rendered.layers = []; (rendered.props!.onHoverIn as () => void)() })
    expect(rendered.layers.at(-1)).toMatchObject({ position: 'absolute', borderTopLeftRadius: 8, backgroundColor: '#1C1B1F', opacity: 0.08 })
    await act(async () => { rendered.layers = []; (rendered.props!.onFocus as (event: unknown) => void)('focus') })
    expect(rendered.layers.at(-1)).toMatchObject({ opacity: 0.1 })
    expect(onFocus).toHaveBeenCalledWith('focus')
    await act(async () => { rendered.layers = []; (rendered.props!.onBlur as (event: unknown) => void)('blur'); (rendered.props!.onHoverOut as () => void)() })
    expect(rendered.layers).toEqual([])
    expect(onBlur).toHaveBeenCalledWith('blur')
  })

  it('shows no state layer on a disabled target', async () => {
    await render({ disabled: true })
    await act(async () => { rendered.layers = []; (rendered.props!.onFocus as (event: unknown) => void)('focus') })
    expect(rendered.layers).toEqual([])
  })
})
