import { expect, it, vi } from 'vitest'

vi.mock('expo-file-system', () => ({ File: class {} }))
vi.mock('../../api/client', () => ({ apiRequest: vi.fn() }))
const { transcriptionTimeoutMs } = await import('./transcribeAudio')

it('keeps the 45 second floor for short clips and allows slow uplinks time for larger ones', () => {
  expect(transcriptionTimeoutMs(0)).toBe(45_000)
  expect(transcriptionTimeoutMs(360_000)).toBe(45_000)
  expect(transcriptionTimeoutMs(1_440_000)).toBe(110_000)
  expect(transcriptionTimeoutMs(10 * 1024 * 1024)).toBe(675_360)
})
