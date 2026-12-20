// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createElement, type ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { UsageLimits } from '@pulpo/contracts'
const mocks = vi.hoisted(() => ({ platform: 'ios', usageLimits: vi.fn(), useWeeklyUsageReset: vi.fn(), alert: vi.fn(), credits: vi.fn(() => false) }))
const { passthrough } = vi.hoisted(() => ({ passthrough: ({ children }: { children?: unknown }) => children }))
vi.mock('react-native', () => ({
  Alert: { alert: mocks.alert },
  Platform: { get OS() { return mocks.platform } },
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
  Text: ({ children }: { children: ReactNode }) => createElement('span', null, children),
  View: ({ children, accessibilityLabel, accessibilityValue }: { children?: ReactNode; accessibilityLabel?: string; accessibilityValue?: { text?: string } }) => createElement('div', { 'aria-label': accessibilityLabel, 'aria-valuetext': accessibilityValue?.text }, children),
}))
vi.mock('../../platform/AppPressable', () => ({
  AppPressable: ({ children, onPress, disabled: isDisabled }: { children?: ReactNode; onPress?: () => void; disabled?: boolean }) => createElement('button', { onClick: onPress, disabled: isDisabled }, children),
}))
vi.mock('@expo/ui/swift-ui', () => ({
  Section: ({ title, children, footer }: { title: string; children: ReactNode; footer?: ReactNode }) => createElement('section', { 'aria-label': title }, children, footer),
  LabeledContent: ({ label, children }: { label: string; children: ReactNode }) => createElement('div', null, createElement('span', null, label), children),
  Text: ({ children }: { children: ReactNode }) => createElement('span', null, children),
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => createElement('button', { onClick: onPress }, label),
  ProgressView: ({ value }: { value: number }) => createElement('progress', { value }),
  HStack: passthrough, VStack: passthrough, Spacer: () => null,
}))
vi.mock('@expo/ui/swift-ui/modifiers', () => Object.fromEntries(['accessibilityElement', 'accessibilityLabel', 'accessibilityValue', 'disabled', 'font', 'foregroundStyle', 'monospacedDigit', 'tint'].map(name => [name, vi.fn()])))
vi.mock('../../api/client', () => ({ mobileApi: { usageLimits: mocks.usageLimits, useWeeklyUsageReset: mocks.useWeeklyUsageReset } }))
vi.mock('../../store/session', () => ({ useSessionStore: (selector: (state: unknown) => unknown) => selector({ instanceUrl: 'https://pulpo.test', user: { id: 'user' } }) }))
vi.mock('../../mockup5/src/theme', () => ({ useAppTheme: () => ({ secondary: 'gray', text: 'black', green: 'green', orange: 'orange', blue: 'blue', fillStrong: 'gray', separator: 'gray' }) }))
vi.mock('../../mockup5/src/components/PrototypeUI', () => ({
  Card: passthrough,
  SectionTitle: ({ children }: { children: ReactNode }) => createElement('h2', null, children),
  LoadError: ({ title, onRetry }: { title: string; onRetry: () => void }) => createElement('div', { role: 'alert' }, title, createElement('button', { onClick: onRetry }, 'Retry')),
  LoadingState: ({ label }: { label: string }) => createElement('div', { role: 'progressbar', 'aria-label': label }),
  ListRow: ({ title, value, detail, onPress }: { title: string; value?: string; detail?: string; onPress?: () => void }) => createElement(onPress ? 'button' : 'div', { onClick: onPress }, ...[title, value, detail].filter(Boolean).map(text => createElement('span', { key: text }, text))),
}))
vi.mock('../app-store/AppStoreSubscriptionSection', () => ({ AppStoreSubscriptionSection: () => null }))
vi.mock('../credits/useCredits', () => ({ useCreditsAvailable: mocks.credits }))
vi.mock('../credits/CreditsSettings', () => ({ NativeCreditsSections: () => createElement('section', null, 'Credits sections') }))
import { UsageLimitsSettings } from './UsageLimitsSettings'

const limits: UsageLimits = {
  plan: 'eight',
  subscription: null,
  plans: null,
  weekly: { remainingPercentage: 60, availableBarPercentage: 60, pendingBarPercentage: 10, resetsAt: '2026-11-09T00:00:00.000Z' },
  fiveHour: { remainingPercentage: 25, availableBarPercentage: 25, pendingBarPercentage: 0, resetsAt: null },
  custom: [],
}
const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><UsageLimitsSettings /></QueryClientProvider>)
afterEach(() => { cleanup(); vi.clearAllMocks(); mocks.credits.mockReturnValue(false) })

it.each(['ios', 'android'])('shows the plan and remaining usage without amounts on %s', async platform => {
  mocks.platform = platform
  mocks.usageLimits.mockResolvedValue(limits)
  const view = mount()
  await screen.findByText('Pulpo Eight')
  expect(screen.getByText('Weekly usage')).toBeTruthy()
  expect(screen.getByText('60% left')).toBeTruthy()
  expect(screen.getByText('5-hour usage')).toBeTruthy()
  expect(screen.getByText('25% left')).toBeTruthy()
  expect(screen.getByText('Starts on first use')).toBeTruthy()
  expect(view.container.textContent).not.toMatch(/\$|credit|balance/i)
})

it.each(['ios', 'android'])('shows only the plan when it has no usage limits on %s', async platform => {
  mocks.platform = platform
  mocks.usageLimits.mockResolvedValue({ plan: 'baby', weekly: null, fiveHour: null, custom: [] })
  mount()
  await screen.findByText('Pulpo Baby')
  expect(screen.queryByText('Usage limits')).toBeNull()
})

it.each(['ios', 'android'])('retries after a failed load on %s', async platform => {
  mocks.platform = platform
  mocks.usageLimits.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(limits)
  mount()
  fireEvent.click(await screen.findByText(platform === 'ios' ? /Usage limits could not be loaded/ : 'Retry'))
  await screen.findByText('Pulpo Eight')
  expect(mocks.usageLimits).toHaveBeenCalledTimes(2)
})

it('shows progress, not a placeholder plan, while Android loads the limits', async () => {
  mocks.platform = 'android'
  mocks.usageLimits.mockReturnValue(new Promise(() => {}))
  mount()
  expect(screen.getByRole('progressbar', { name: 'Loading usage limits' })).toBeTruthy()
  expect(screen.queryByText('Loading…')).toBeNull()
})

it('adds credits to the iOS form where the app shows them', async () => {
  mocks.platform = 'ios'
  mocks.credits.mockReturnValue(true)
  mocks.usageLimits.mockResolvedValue(limits)
  mount()
  await screen.findByText('Pulpo Eight')
  expect(screen.getByText('Credits sections')).toBeTruthy()
})

it.each(['ios', 'android'])('shows and redeems an available weekly usage reset on %s', async platform => {
  mocks.platform = platform
  mocks.usageLimits.mockResolvedValue({
    ...limits,
    weeklyResets: { availableCount: 1, nextExpiresAt: '2026-12-01T23:59:59.000Z', canUse: true },
  })
  mocks.useWeeklyUsageReset.mockResolvedValue({
    resetId: '00000000-0000-0000-0000-000000000001',
    usedAt: '2026-11-05T12:00:00.000Z',
    weeklyResetsAt: '2026-11-09T00:00:00.000Z',
    availableCount: 0,
    nextExpiresAt: null,
  })
  mount()
  expect(await screen.findByText(/1 weekly usage reset available/)).toBeTruthy()
  fireEvent.click(screen.getByText('Reset weekly usage'))
  expect(mocks.alert).toHaveBeenCalledWith('Reset weekly usage?', expect.stringContaining('100% left'), expect.any(Array))
  const buttons = mocks.alert.mock.calls[0]?.[2] as Array<{ text: string; onPress?: () => void }>
  buttons.find(b => b.text === 'Reset weekly usage')?.onPress?.()
  await waitFor(() => expect(mocks.useWeeklyUsageReset).toHaveBeenCalledTimes(1))
})
