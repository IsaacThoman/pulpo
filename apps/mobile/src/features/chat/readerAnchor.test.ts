import { expect, it, vi } from 'vitest'
import { createReaderAnchor } from './readerAnchor'

it('starts released and notifies subscribers only when the value changes', () => {
  const anchor = createReaderAnchor()
  const listener = vi.fn()
  anchor.subscribe(listener)
  expect(anchor.get()).toBe(false)

  anchor.set(false)
  expect(listener).not.toHaveBeenCalled()

  anchor.set(true)
  anchor.set(true)
  expect(anchor.get()).toBe(true)
  expect(listener).toHaveBeenCalledTimes(1)

  anchor.set(false)
  expect(listener).toHaveBeenCalledTimes(2)
})

it('stops notifying after unsubscribe', () => {
  const anchor = createReaderAnchor()
  const listener = vi.fn()
  const unsubscribe = anchor.subscribe(listener)
  unsubscribe()
  anchor.set(true)
  expect(listener).not.toHaveBeenCalled()
  expect(anchor.get()).toBe(true)
})
