// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PhoneConfirmationItem } from '@pulpo/contracts'

const mocks = vi.hoisted(() => ({
  answerPhoneConfirmation: vi.fn(),
}))

vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  View: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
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
}))

vi.mock('expo-haptics', () => ({
  selectionAsync: vi.fn(async () => undefined),
}))

vi.mock('lucide-react-native', () => {
  const icon = (name: string) => () => createElement('span', { 'data-icon': name })
  return {
    AlarmClock: icon('AlarmClock'),
    Bell: icon('Bell'),
    Calendar: icon('Calendar'),
    Check: icon('Check'),
    Clock: icon('Clock'),
    Compass: icon('Compass'),
    Smartphone: icon('Smartphone'),
    Users: icon('Users'),
    X: icon('X'),
    Zap: icon('Zap'),
  }
})

vi.mock('../../theme', () => ({
  useAppTheme: () => ({
    isDark: false,
    background: '#fff',
    elevated: '#f9f9fb',
    elevated2: '#eee',
    glass: '#fff',
    text: '#111',
    secondary: '#666',
    tertiary: '#999',
    separator: '#ddd',
    accent: '#111',
    accentText: '#fff',
    blue: '#075FBE',
    green: '#0B7735',
    orange: '#A24B00',
    red: '#C5221F',
    disabledBackground: '#eee',
    disabledText: '#666',
    fill: '#f4f4f6',
    fillStrong: '#e9e9ed',
    shadow: '#000',
  }),
}))

vi.mock('./service', () => ({
  answerPhoneConfirmation: mocks.answerPhoneConfirmation,
}))

import { PhoneConfirmationCard } from './PhoneConfirmationCard'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

function makeItem(status: PhoneConfirmationItem['status'] = 'awaiting_decision'): PhoneConfirmationItem {
  return {
    id: 'resp-1:phone-confirmation:1',
    type: 'pulpo_phone_confirmation',
    status,
    tool: 'calendar_create_event',
    capability: 'calendar',
    title: 'Create calendar event',
    summary: 'Dentist appointment on Thu Dec 10 at 2:00 PM',
    details: [
      { label: 'Title', value: 'Dentist appointment' },
      { label: 'When', value: 'Thu Dec 10, 2:00 PM' },
    ],
    requested_at: '2026-12-07T01:00:00.000Z',
    expires_at: '2026-12-07T01:02:00.000Z',
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  mocks.answerPhoneConfirmation.mockReset()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('PhoneConfirmationCard', () => {
  it('renders title, summary, details, and Allow / Cancel actions for awaiting_decision', async () => {
    mocks.answerPhoneConfirmation.mockResolvedValue({ responseId: 'resp-1' })
    const onAnswered = vi.fn()
    await act(async () =>
      root.render(<PhoneConfirmationCard responseId="resp-1" item={makeItem()} onAnswered={onAnswered} />),
    )

    expect(container.textContent).toContain('Create calendar event')
    expect(container.textContent).toContain('Dentist appointment on Thu Dec 10 at 2:00 PM')
    expect(container.textContent).toContain('Title')
    expect(container.textContent).toContain('Dentist appointment')
    expect(container.textContent).toContain('When')

    const allowButton = container.querySelector<HTMLButtonElement>('[aria-label="Allow Create calendar event"]')!
    expect(allowButton).toBeTruthy()
    await act(async () => allowButton.click())

    expect(mocks.answerPhoneConfirmation).toHaveBeenCalledWith('resp-1', 'resp-1:phone-confirmation:1', 'allow')
    expect(onAnswered).toHaveBeenCalledWith('allow')
  })

  it('calls answerPhoneConfirmation with deny when Cancel is tapped', async () => {
    mocks.answerPhoneConfirmation.mockResolvedValue({ responseId: 'resp-1' })
    await act(async () =>
      root.render(<PhoneConfirmationCard responseId="resp-1" item={makeItem()} />),
    )

    const cancelButton = container.querySelector<HTMLButtonElement>('[aria-label="Cancel Create calendar event"]')!
    await act(async () => cancelButton.click())

    expect(mocks.answerPhoneConfirmation).toHaveBeenCalledWith('resp-1', 'resp-1:phone-confirmation:1', 'deny')
  })

  it('shows Allowed, Cancelled, and Expired badges and hides action buttons for settled items', async () => {
    await act(async () => root.render(<PhoneConfirmationCard responseId="resp-1" item={makeItem('allowed')} />))
    expect(container.textContent).toContain('Allowed')
    expect(container.querySelectorAll('button')).toHaveLength(0)

    await act(async () => root.render(<PhoneConfirmationCard responseId="resp-1" item={makeItem('denied')} />))
    expect(container.textContent).toContain('Cancelled')
    expect(container.querySelectorAll('button')).toHaveLength(0)

    await act(async () => root.render(<PhoneConfirmationCard responseId="resp-1" item={makeItem('expired')} />))
    expect(container.textContent).toContain('Expired')
    expect(container.querySelectorAll('button')).toHaveLength(0)
  })

  it('displays an error message when answerPhoneConfirmation fails', async () => {
    mocks.answerPhoneConfirmation.mockRejectedValueOnce(new Error('Server unreachable'))
    await act(async () => root.render(<PhoneConfirmationCard responseId="resp-1" item={makeItem()} />))

    const allowButton = container.querySelector<HTMLButtonElement>('[aria-label="Allow Create calendar event"]')!
    await act(async () => allowButton.click())

    expect(container.textContent).toContain('Server unreachable')
    expect(allowButton.disabled).toBe(false)
  })
})
