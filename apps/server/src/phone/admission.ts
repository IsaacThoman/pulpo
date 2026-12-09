import type { PhoneSelection } from '@pulpo/contracts'
import { AppError } from '../lib/errors.js'

export interface PhoneAdmissionInput {
  phone: PhoneSelection | null | undefined
  origin: 'web' | 'api' | 'admin_chat'
  clientFeatures: readonly string[] | null | undefined
  phoneToolsAccess: boolean
  model: { agentEnabled: boolean }
}

/** A fresh selection lends one phone session to the reply, including replies without Agent mode. */
export function admitPhone(input: PhoneAdmissionInput): PhoneSelection | null {
  if (!input.phone) return null
  if (input.phone.platform === 'ios') {
    throw new AppError(400, 'phone_tools_unavailable', 'Phone tools are not available on iOS', 'invalid_request_error', 'phone')
  }
  if (input.origin !== 'web' || !input.clientFeatures?.includes('phone-tools')) {
    throw new AppError(400, 'phone_tools_unavailable', 'This phone requires a Pulpo app that supports phone tools', 'invalid_request_error', 'phone')
  }
  if (!input.phoneToolsAccess) {
    throw new AppError(400, 'phone_tools_unavailable', 'Using this phone is turned off on this Pulpo server', 'invalid_request_error', 'phone')
  }
  if (!input.model.agentEnabled) {
    throw new AppError(400, 'phone_tools_unavailable', 'The selected model is not enabled for phone tools', 'invalid_request_error', 'phone')
  }
  return input.phone
}
