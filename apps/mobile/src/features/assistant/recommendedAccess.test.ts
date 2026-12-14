import { describe, expect, it, vi } from 'vitest'
import type { PhoneCapability, PhoneCapabilityPolicy } from '@pulpo/contracts'
import { DEFAULT_PHONE_TOOLS_SETTINGS } from '../phone-tools/settings'
import { capabilitiesNeedingAccess, requestAccessInTurn, type AccessChoice } from './recommendedAccess'

const policies = (overrides: Partial<Record<PhoneCapability, PhoneCapabilityPolicy>>) => ({ ...DEFAULT_PHONE_TOOLS_SETTINGS.capabilities, ...overrides })

describe('capabilitiesNeedingAccess', () => {
  it('keeps tools that are on and still need a prompt, in display order', () => {
    const result = capabilitiesNeedingAccess(['contacts', 'calendar', 'device', 'reminders'], policies({ calendar: 'allow', contacts: 'ask', device: 'allow', reminders: 'off' }), {
      calendar: { supported: true, permission: 'undetermined' },
      contacts: { supported: true, permission: 'undetermined' },
      device: { supported: true, permission: 'granted' },
      reminders: { supported: true, permission: 'undetermined' },
    })
    expect(result).toEqual(['contacts', 'calendar'])
  })

  it('leaves out tools whose access was denied or whose status is unknown', () => {
    const result = capabilitiesNeedingAccess(['calendar', 'contacts'], policies({ calendar: 'allow', contacts: 'allow' }), {
      calendar: { supported: true, permission: 'denied' },
    })
    expect(result).toEqual([])
  })
})

describe('requestAccessInTurn', () => {
  const run = async (choices: AccessChoice[]) => {
    const explained: PhoneCapability[] = []
    const requested: PhoneCapability[] = []
    const answers = [...choices]
    await requestAccessInTurn(
      ['calendar', 'contacts', 'device'],
      async (capability) => { explained.push(capability); return answers.shift() ?? 'skip' },
      async (capability) => { requested.push(capability) },
    )
    return { explained, requested }
  }

  it('asks for each tool only after the user agrees to that one', async () => {
    expect(await run(['allow', 'skip', 'allow'])).toEqual({ explained: ['calendar', 'contacts', 'device'], requested: ['calendar', 'device'] })
  })

  it('stops at the first dismissal', async () => {
    expect(await run(['allow', 'stop', 'allow'])).toEqual({ explained: ['calendar', 'contacts'], requested: ['calendar'] })
  })

  it('waits for each system prompt before explaining the next tool', async () => {
    const order: string[] = []
    let finishRequest = () => {}
    const request = vi.fn((capability: PhoneCapability) => new Promise<void>((resolve) => {
      order.push(`request ${capability}`)
      finishRequest = () => { order.push(`answered ${capability}`); resolve() }
    }))
    const done = requestAccessInTurn(['calendar', 'contacts'], async (capability) => { order.push(`explain ${capability}`); return 'allow' }, request)
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1))
    expect(order).toEqual(['explain calendar', 'request calendar'])
    finishRequest()
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    finishRequest()
    await done
    expect(order).toEqual(['explain calendar', 'request calendar', 'answered calendar', 'explain contacts', 'request contacts', 'answered contacts'])
  })
})
