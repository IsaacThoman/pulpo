import { chatPresetsSchema } from '@pulpo/contracts'

export function preflightModelBody(body: unknown): unknown {
  if (body && typeof body === 'object' && !Array.isArray(body) && 'presets' in body) {
    const presets = (body as Record<string, unknown>).presets
    if (presets !== undefined) chatPresetsSchema.parse(presets)
  }
  return body
}
