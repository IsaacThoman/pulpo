import type { PhoneCapability, PhoneCapabilityPolicy } from '@pulpo/contracts'
import type { CapabilityStatus, PhonePermissionKey } from '../phone-tools/nativeBridge'

/** The user's answer to the explainer shown before a permission prompt. */
export type AccessChoice = 'allow' | 'skip' | 'stop'

/** Tools that are on but still need a permission the system can prompt for, in display order. */
export function capabilitiesNeedingAccess(
  capabilities: readonly PhoneCapability[],
  policies: Record<PhoneCapability, PhoneCapabilityPolicy>,
  statuses: Partial<Record<PhonePermissionKey, CapabilityStatus>>,
): PhoneCapability[] {
  return capabilities.filter((capability) => policies[capability] !== 'off' && statuses[capability]?.permission === 'undetermined')
}

/**
 * Explains each tool's access one at a time and opens the system prompt only after the user
 * agrees to that one. Skipping moves to the next tool; stopping ends the run.
 */
export async function requestAccessInTurn(
  capabilities: readonly PhoneCapability[],
  explain: (capability: PhoneCapability) => Promise<AccessChoice>,
  request: (capability: PhoneCapability) => Promise<void>,
): Promise<void> {
  for (const capability of capabilities) {
    const choice = await explain(capability)
    if (choice === 'stop') return
    if (choice === 'allow') await request(capability)
  }
}
