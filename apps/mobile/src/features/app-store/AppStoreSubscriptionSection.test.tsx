// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, type ReactNode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { UsageLimits } from '@pulpo/contracts'
const mocks = vi.hoisted(() => ({
  offer: { eight: 'pulpoEight', fat: 'pulpoFat' } as { eight: string; fat: string } | null,
  credits: false,
  open: vi.fn(),
}))
vi.mock('@expo/ui/swift-ui', () => ({
  Section: ({ title, children }: { title: string; children: ReactNode }) => createElement('section', { 'aria-label': title }, children),
  Text: ({ children }: { children: ReactNode }) => createElement('span', null, children),
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => createElement('button', { onClick: onPress }, label),
}))
vi.mock('@expo/ui/swift-ui/modifiers', () => ({ disabled: vi.fn(), foregroundStyle: vi.fn() }))
vi.mock('../credits/useCredits', () => ({ useCreditsAvailable: () => mocks.credits, useOpenWebBilling: () => ({ open: mocks.open, opening: null }) }))
vi.mock('./storeKit', () => ({ storeKit: {} }))
vi.mock('./useAppStoreOffer', () => ({ useAppStoreOffer: () => mocks.offer }))
import { AppStoreSubscriptionSection } from './AppStoreSubscriptionSection'

const subscription = { provider: 'stripe' as const, plan: 'eight' as const, pendingPlan: null, status: 'active' as const, cancelAtPeriodEnd: false, currentPeriodEnd: '2026-12-01T12:00:00.000Z' }
const limits: UsageLimits = { plan: 'eight', subscription, plans: null, weekly: null, fiveHour: null, custom: [] }

afterEach(() => { cleanup(); mocks.offer = { eight: 'pulpoEight', fat: 'pulpoFat' }; mocks.credits = false; mocks.open.mockReset() })

describe('App Store subscription note on the Usage form', () => {
  it('explains that a web subscription is managed outside the App Store', () => {
    render(<AppStoreSubscriptionSection limits={limits} />)
    expect(screen.getByText('Your subscription is managed outside the App Store.')).toBeTruthy()
    expect(screen.queryByText('Manage Subscription on Web')).toBeNull()
  })

  it('links to Billing on the web where the app shows credits', () => {
    mocks.credits = true
    render(<AppStoreSubscriptionSection limits={limits} />)
    fireEvent.click(screen.getByText('Manage Subscription on Web'))
    expect(mocks.open).toHaveBeenCalledWith()
  })

  it('shows nothing for App Store subscribers, Pulpo Baby, plans an administrator set, or builds that can’t buy', () => {
    for (const value of [
      { ...limits, subscription: { ...subscription, provider: 'app_store' as const } },
      { ...limits, plan: 'baby' as const, subscription: null },
      { ...limits, plan: 'fat' as const, subscription: null },
    ]) {
      render(<AppStoreSubscriptionSection limits={value} />)
      expect(document.body.textContent).toBe('')
      cleanup()
    }
    mocks.offer = null
    render(<AppStoreSubscriptionSection limits={limits} />)
    expect(document.body.textContent).toBe('')
  })
})
