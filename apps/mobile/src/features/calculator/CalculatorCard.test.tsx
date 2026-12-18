// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { sentMessageReadableText } from '../files/messageReferences'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  View: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
  Text: ({ children }: { children?: ReactNode }) => createElement('span', null, children),
  Pressable: ({ children, onPress, disabled }: { children?: ReactNode; onPress: () => void; disabled?: boolean }) =>
    createElement('button', { onClick: onPress, disabled }, children),
}))
vi.mock('@expo/ui/community/slider', () => ({
  Slider: ({ onValueChange }: { onValueChange: (tick: number) => void }) =>
    createElement('button', { onClick: () => onValueChange(0) }, 'Zero'),
}))
vi.mock('../../theme', () => ({ useAppTheme: () => ({}) }))
vi.mock('../../mockup5/src/components/PrototypeUI', () => ({
  PrimaryButton: ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled: boolean }) =>
    createElement('button', { onClick: onPress, disabled }, label),
}))
vi.mock('../quiz/QuizCard', () => ({ QuizCard: () => null, QuizBuildingCard: () => null }))
vi.mock('../../components/SafeMarkdown', () => ({ SafeMarkdown: ({ children }: { children: string }) => createElement('p', null, children) }))
vi.mock('../../components/CodeBlockCard', () => ({ CodeBlockCard: () => null }))

const { CalculatorSendContext } = await import('./send')
const { AssistantMarkdown } = await import('../quiz/AssistantMarkdown')
const intro = 'Keep it at 5 min saved. That saves $500 a year.'
const source = JSON.stringify({
  version: 1, title: 'Upgrade cost',
  inputs: [{ id: 'saved', label: 'Time saved', unit: 'min', min: 0, max: 10, value: 5, step: 0.5 }],
  results: [
    { id: 'annual', label: 'Yearly savings', unit: '$', op: 'multiply', args: ['saved', 100] },
    { id: 'months', label: 'Payback', unit: 'mo', op: 'payback', args: [500, 'annual', 12] },
  ],
  compare: { id: 'annual', targets: [{ label: 'Upgrade', value: 500 }] },
})
const block = intro + '\n\n```calculator\n' + source + '\n```'

it('shows a native calculator after streaming, keeps changes local and sends only on press', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const container = document.createElement('div')
  const root = createRoot(container)
  const send = vi.fn()
  const render = async (children: string, streaming = false) => {
    await act(async () => root.render(createElement(CalculatorSendContext.Provider, { value: send },
      <AssistantMarkdown streaming={streaming}>{children}</AssistantMarkdown>)))
  }
  const press = async (label: string) => {
    const button = Array.from(container.querySelectorAll('button')).find((item) => item.textContent === label)!
    await act(async () => button.click())
  }
  await render(block.slice(0, -15), true)
  expect(container.textContent).toContain('Building calculator…')
  expect(container.textContent).toContain(intro)
  await render(block)
  expect(container.textContent).toContain('12 mo')
  await press('Zero')
  expect(container.textContent).toContain('No payback')
  await press('Reset')
  expect(container.textContent).toContain('12 mo')
  await press('Zero')
  expect(send).not.toHaveBeenCalled()
  expect(sentMessageReadableText('assistant', block)).toBe(intro)
  expect(sentMessageReadableText('user', block)).toBe(block)
  await press('Use these numbers')
  expect(send).toHaveBeenCalledExactlyOnceWith('Use these numbers and update your recommendation.\n- Time saved: 0 min')
  await render(block.replace(source, 'bad'))
  expect(container.textContent).toContain('bad')
  expect(container.querySelector('button')).toBeNull()
  await act(async () => root.unmount())
})
