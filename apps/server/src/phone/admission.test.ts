import { phoneSelectionSchema } from '@pulpo/contracts'
import { describe, expect, it } from 'vitest'
import { admitPhone, type PhoneAdmissionInput } from './admission.js'

const phone = phoneSelectionSchema.parse({
  sessionId: '00000000-0000-4000-8000-000000000001',
  platform: 'android',
  capabilities: ['clock'],
})
const allowed: PhoneAdmissionInput = {
  phone, origin: 'web', clientFeatures: ['phone-tools'], phoneToolsAccess: true, model: { agentEnabled: true },
}

describe('admitPhone', () => {
  it('returns null for an ordinary send, including on an unsupported client', () => {
    expect(admitPhone({ ...allowed, phone: undefined, origin: 'api', clientFeatures: undefined })).toBeNull()
  })

  it('admits a fresh phone selection without requiring cloud Agent mode or workspace configuration', () => {
    expect(admitPhone(allowed)).toBe(phone)
  })

  it.each<Partial<PhoneAdmissionInput>>([
    { phone: { ...phone, platform: 'ios' } },
    { origin: 'api' }, { origin: 'admin_chat' }, { clientFeatures: ['computer'] },
    { clientFeatures: undefined }, { phoneToolsAccess: false }, { model: { agentEnabled: false } },
  ])('rejects a selection when admission fails for %j', (overrides) => {
    expect(() => admitPhone({ ...allowed, ...overrides })).toThrow(expect.objectContaining({
      statusCode: 400, code: 'phone_tools_unavailable', param: 'phone',
    }))
  })
})
