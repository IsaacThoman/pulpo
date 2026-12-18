import type { CompactionItem } from '@pulpo/contracts'

const OMITTED_IMAGE_TEXT = '[Image data omitted from persisted context]'

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function sanitizeValue(value: unknown, ancestors: WeakSet<object>): unknown {
  if (Array.isArray(value)) {
    if (ancestors.has(value)) return '[Circular context omitted]'
    ancestors.add(value)
    let copy: unknown[] | undefined
    for (let i = 0; i < value.length; i += 1) {
      const entry = value[i]
      const next = sanitizeValue(entry, ancestors)
      if (copy) {
        copy[i] = next
      } else if (next !== entry) {
        copy = value.slice(0, i)
        copy.push(next)
      }
    }
    ancestors.delete(value)
    return copy ?? value
  }

  const item = record(value)
  if (!item) return value
  if (ancestors.has(item)) return '[Circular context omitted]'

  if (item.type === 'image' && typeof item.data === 'string') {
    return { type: 'text', text: OMITTED_IMAGE_TEXT }
  }
  if (
    item.type === 'input_image'
    && typeof item.image_url === 'string'
    && item.image_url.startsWith('data:image/')
  ) {
    return { type: 'input_text', text: OMITTED_IMAGE_TEXT }
  }

  ancestors.add(item)
  let copy: Record<string, unknown> | undefined
  for (const key of Object.keys(item)) {
    const entry = item[key]
    const next = sanitizeValue(entry, ancestors)
    if (copy) {
      copy[key] = next
    } else if (next !== entry) {
      copy = { ...item, [key]: next }
    }
  }
  ancestors.delete(item)
  return copy ?? item
}

/** Remove transient binary model context before it reaches durable JSON state. */
export function sanitizeContextForStorage<T>(value: T): T {
  return sanitizeValue(value, new WeakSet()) as T
}

/** Withhold server-only continuation context while preserving display metadata. */
export function sanitizeOutputForClient(output: unknown[]): unknown[] {
  const sanitized = sanitizeContextForStorage(output)
  let copy: unknown[] | undefined
  for (let i = 0; i < sanitized.length; i += 1) {
    const raw = sanitized[i]
    const item = record(raw)
    if (item?.type === 'pulpo_compaction') {
      const next = {
        ...item,
        retained_context: [],
        retained_context_turns: [],
      } satisfies Partial<CompactionItem>
      if (!copy) copy = sanitized.slice(0, i)
      copy.push(next)
    } else if (copy) {
      copy.push(raw)
    }
  }
  return copy ?? sanitized
}
