// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ platform: { OS: 'android' }, mounts: 0 }))
vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  Platform: mocks.platform,
  View: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
}))
vi.mock('../../components/SafeMarkdown', async () => {
  const { createElement: h, useState } = await import('react')
  return {
    SafeMarkdown: ({ children, streaming, trailingMargin, tightenLeadingHeading, containerStyle }: { children: string; streaming?: boolean; trailingMargin?: boolean; tightenLeadingHeading?: boolean; containerStyle?: { opacity?: number } }) => {
      const [mount] = useState(() => ++mocks.mounts)
      return h('p', { 'data-mount': mount, 'data-streaming': String(Boolean(streaming)), 'data-trailing': String(Boolean(trailingMargin)), 'data-tight': String(Boolean(tightenLeadingHeading)), 'data-hidden': String(containerStyle?.opacity === 0) }, children)
    },
  }
})
vi.mock('../../components/CodeBlockCard', () => ({
  CodeBlockCard: ({ code, streaming }: { code: string; streaming?: boolean }) => createElement('pre', { 'data-streaming': String(Boolean(streaming)) }, code),
}))
vi.mock('../calculator/CalculatorCard', () => ({ CalculatorCard: () => null }))
vi.mock('./QuizCard', () => ({ QuizBuildingCard: () => null, QuizCard: () => null }))
const { AssistantMarkdown } = await import('./AssistantMarkdown')

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root
let container: HTMLDivElement
beforeEach(() => {
  mocks.platform.OS = 'android'
  mocks.mounts = 0
  container = document.createElement('div')
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
})

const paragraphs = () => Array.from(container.querySelectorAll('p'))

describe('assistant markdown', () => {
  it('shows a streaming reply on Android as blocks that only the last one of changes', async () => {
    await act(async () => root.render(<AssistantMarkdown streaming tightenLeadingHeading>{'# Title\n\nFirst'}</AssistantMarkdown>))
    const before = paragraphs()
    expect(before.map((paragraph) => paragraph.textContent)).toEqual(['# Title\n\n', 'First'])
    expect(before.map((paragraph) => paragraph.dataset.trailing)).toEqual(['true', 'false'])
    expect(before.map((paragraph) => paragraph.dataset.streaming)).toEqual(['false', 'true'])
    expect(before.map((paragraph) => paragraph.dataset.tight)).toEqual(['true', 'false'])
    await act(async () => root.render(<AssistantMarkdown streaming tightenLeadingHeading>{'# Title\n\nFirst paragraph\n\nSecond'}</AssistantMarkdown>))
    const after = paragraphs()
    expect(after.map((paragraph) => paragraph.textContent)).toEqual(['# Title\n\n', 'First paragraph\n\n', 'Second'])
    expect(after.slice(0, 2).map((paragraph) => paragraph.dataset.mount)).toEqual(before.map((paragraph) => paragraph.dataset.mount))
  })

  it('keeps the finished blocks up until the merged view has had time to draw', async () => {
    vi.useFakeTimers()
    try {
      const text = 'Intro\n\nMore'
      await act(async () => root.render(<AssistantMarkdown streaming>{text}</AssistantMarkdown>))
      const blockMounts = paragraphs().map((paragraph) => paragraph.dataset.mount)
      await act(async () => root.render(<AssistantMarkdown>{text}</AssistantMarkdown>))
      const handoff = paragraphs()
      expect(handoff.map((paragraph) => paragraph.textContent)).toEqual(['Intro\n\n', 'More', text])
      expect(handoff.slice(0, 2).map((paragraph) => paragraph.dataset.mount)).toEqual(blockMounts)
      expect(handoff.map((paragraph) => paragraph.dataset.hidden)).toEqual(['false', 'false', 'true'])
      const merged = handoff[2]!.dataset.mount
      await act(async () => { vi.advanceTimersByTime(300) })
      expect(paragraphs()).toHaveLength(1)
      expect(paragraphs()[0]!.textContent).toBe(text)
      expect(paragraphs()[0]!.dataset.mount).toBe(merged)
      expect(paragraphs()[0]!.dataset.hidden).toBe('false')
      expect(paragraphs()[0]!.dataset.trailing).toBe('false')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps one view for a reply that never split into blocks', async () => {
    await act(async () => root.render(<AssistantMarkdown streaming>{'Only'}</AssistantMarkdown>))
    const first = paragraphs()[0]!.dataset.mount
    await act(async () => root.render(<AssistantMarkdown streaming>{'Only line'}</AssistantMarkdown>))
    await act(async () => root.render(<AssistantMarkdown>{'Only line'}</AssistantMarkdown>))
    expect(paragraphs()).toHaveLength(1)
    expect(paragraphs()[0]!.dataset.mount).toBe(first)
  })

  it('keeps the first view when a streaming reply first splits', async () => {
    await act(async () => root.render(<AssistantMarkdown streaming>{'Intro'}</AssistantMarkdown>))
    const first = paragraphs()[0]!.dataset.mount
    await act(async () => root.render(<AssistantMarkdown streaming>{'Intro\n\nMore'}</AssistantMarkdown>))
    expect(paragraphs()[0]!.dataset.mount).toBe(first)
  })

  it('highlights only the code card still streaming in', async () => {
    await act(async () => root.render(<AssistantMarkdown streaming>{'Intro\n\n```js\nconst a = 1\n```\n\n```js\nlet b'}</AssistantMarkdown>))
    expect(Array.from(container.querySelectorAll('pre')).map((code) => code.dataset.streaming)).toEqual(['false', 'true'])
  })

  it('keeps one view per Markdown part on iOS', async () => {
    mocks.platform.OS = 'ios'
    await act(async () => root.render(<AssistantMarkdown streaming>{'Intro\n\nMore'}</AssistantMarkdown>))
    expect(paragraphs().map((paragraph) => paragraph.textContent)).toEqual(['Intro\n\nMore'])
  })
})
