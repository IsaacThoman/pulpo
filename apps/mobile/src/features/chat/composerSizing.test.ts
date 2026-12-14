import { describe, expect, it } from 'vitest'
import { composerInputMaxHeight, composerTranscriptReserve } from './composerSizing'

describe('composerInputMaxHeight', () => {
  it('shows about eight lines on a portrait phone', () => {
    expect(composerInputMaxHeight(915, 0, 1, 22, 2)).toBe(176)
    expect(composerInputMaxHeight(915, 320, 1, 22, 2)).toBe(176)
  })
  it('keeps the lines it shows as text grows, up to the window share', () => {
    expect(composerInputMaxHeight(915, 0, 1.5, 22, 2)).toBe(264)
    expect(composerInputMaxHeight(915, 0, 2, 22, 2)).toBe(320)
    expect(composerInputMaxHeight(915, 0, 3, 22, 2)).toBe(320)
  })
  it('shrinks to a third of the space above the keyboard on a landscape phone', () => {
    expect(composerInputMaxHeight(411, 0, 1, 22, 2)).toBe(144)
    expect(composerInputMaxHeight(411, 200, 1, 22, 2)).toBe(74)
  })
  it('never drops below two lines', () => {
    expect(composerInputMaxHeight(411, 330, 1, 22, 2)).toBe(44)
    expect(composerInputMaxHeight(300, 400, 2, 22, 2)).toBe(88)
  })
})

describe('composerTranscriptReserve', () => {
  it('follows a short landscape composer in whole dp', () => {
    expect(composerTranscriptReserve(96.4, 12, 156)).toBe(109)
    expect(composerTranscriptReserve(100, 12, 156)).toBe(112)
  })
  it('stops at the fixed reserve, past which the keyboard controller pads the rest', () => {
    expect(composerTranscriptReserve(144, 12, 156)).toBe(156)
    expect(composerTranscriptReserve(260, 12, 156)).toBe(156)
  })
})
