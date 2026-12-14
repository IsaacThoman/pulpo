import { beforeEach, describe, expect, it, vi } from 'vitest'

const platform = vi.hoisted(() => ({ OS: 'android' }))
vi.mock('react-native', () => ({ Platform: platform }))

import { materialSelectionColors } from './selectionColors'

beforeEach(() => { platform.OS = 'android' })

describe('Material text selection colors', () => {
  it('uses primary for the cursor and handles and 40% of it for the highlight', () => {
    expect(materialSelectionColors('#4455FF')).toEqual({ cursor: '#4455FF', handle: '#4455FF', highlight: '#4455FF66' })
  })

  it('replaces an existing alpha channel instead of appending to it', () => {
    expect(materialSelectionColors('#4455FFFF')?.highlight).toBe('#4455FF66')
  })

  it('leaves the system tint alone off Android', () => {
    platform.OS = 'ios'
    expect(materialSelectionColors('#4455FF')).toBeNull()
  })
})
