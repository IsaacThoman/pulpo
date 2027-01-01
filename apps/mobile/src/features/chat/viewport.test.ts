import { describe, expect, it } from 'vitest'
import {
  CHAT_BOTTOM_FOLLOW_THRESHOLD,
  CHAT_RESUME_FOLLOW_THRESHOLD,
  CHAT_SCROLL_TO_BOTTOM_THRESHOLD,
  chatBottomDistance,
  chatKeyboardBlankSpace,
  chatLandingKeyboardTranslation,
  chatResizeTiming,
  chatTailOffset,
  isNearChatBottom,
  resolveKeyboardLayoutProgress,
  shouldFollowChatContent,
  shouldResumeChatFollow,
} from './viewport'

describe('chat viewport following', () => {
  it('waits out a branch replacement that briefly measures taller than the phone', () => {
    // iOS 26.5, switching from one answer to an answer with a follow-up.
    expect(chatResizeTiming(false, false, false)).toBe('settle')
    expect(chatTailOffset(874, 1372, 0, 4)).toBe(502)
    expect(chatTailOffset(874, 806, 0, 4)).toBe(0)
    expect(chatTailOffset(874, 806, 275, 4)).toBe(211)
  })

  it('keeps streaming and explicit sends responsive without fighting native anchoring', () => {
    expect(chatResizeTiming(false, false, true)).toBe('frame')
    expect(chatResizeTiming(false, true, false)).toBe('frame')
    expect(chatResizeTiming(true, true, false)).toBe('frame')
    expect(chatResizeTiming(true, false, true)).toBe('native')
    expect(chatResizeTiming(true, false, false)).toBe('native')
  })

  it('follows short transcripts and readers already near the end', () => {
    expect(isNearChatBottom({ offsetY: 0, contentHeight: 500, viewportHeight: 700 })).toBe(true)
    expect(isNearChatBottom({ offsetY: 1210, contentHeight: 2000, viewportHeight: 700 })).toBe(true)
  })

  it('does not pull a reader back after they move away from the end', () => {
    expect(isNearChatBottom({ offsetY: 900, contentHeight: 2000, viewportHeight: 700 })).toBe(false)
  })

  it('measures bottom-anchored transcripts from the native keyboard inset', () => {
    const metrics = { inverted: true, contentHeight: 10000, viewportHeight: 800, insetTop: 300 }
    expect(isNearChatBottom({ ...metrics, offsetY: -300 })).toBe(true)
    expect(isNearChatBottom({ ...metrics, offsetY: -250 })).toBe(true)
    expect(isNearChatBottom({ ...metrics, offsetY: 0 })).toBe(false)
    expect(isNearChatBottom({ ...metrics, insetTop: 0, offsetY: 110 })).toBe(false)
  })

  it('offers a jump to the tail only once the reader is clearly away from it', () => {
    expect(CHAT_SCROLL_TO_BOTTOM_THRESHOLD).toBeGreaterThan(CHAT_BOTTOM_FOLLOW_THRESHOLD)
    const metrics = { contentHeight: 2000, viewportHeight: 700 }
    expect(isNearChatBottom({ ...metrics, offsetY: 1150 }, CHAT_SCROLL_TO_BOTTOM_THRESHOLD)).toBe(true)
    expect(isNearChatBottom({ ...metrics, offsetY: 1000 }, CHAT_SCROLL_TO_BOTTOM_THRESHOLD)).toBe(false)
    const inverted = { ...metrics, inverted: true, insetTop: 300 }
    expect(isNearChatBottom({ ...inverted, offsetY: -150 }, CHAT_SCROLL_TO_BOTTOM_THRESHOLD)).toBe(true)
    expect(isNearChatBottom({ ...inverted, offsetY: 0 }, CHAT_SCROLL_TO_BOTTOM_THRESHOLD)).toBe(false)
  })

  it('detaches a reader whose short swipe ends away from the tail', () => {
    expect(CHAT_RESUME_FOLLOW_THRESHOLD).toBeLessThan(CHAT_BOTTOM_FOLLOW_THRESHOLD)
    const inverted = { inverted: true, contentHeight: 10000, viewportHeight: 800, insetTop: 300 }
    expect(chatBottomDistance({ ...inverted, offsetY: -300 })).toBe(0)
    expect(chatBottomDistance({ ...inverted, offsetY: -240 })).toBeGreaterThan(CHAT_RESUME_FOLLOW_THRESHOLD)
    expect(chatBottomDistance({ offsetY: 1240, contentHeight: 2000, viewportHeight: 700 })).toBe(60)
    expect(chatBottomDistance({ offsetY: 0, contentHeight: 500, viewportHeight: 700 })).toBe(0)
  })

  it('resumes following only at the tail or when heading back toward it', () => {
    expect(shouldResumeChatFollow(0, 60)).toBe(false)
    expect(shouldResumeChatFollow(0, 12)).toBe(true)
    expect(shouldResumeChatFollow(400, 60)).toBe(true)
    expect(shouldResumeChatFollow(400, 150)).toBe(false)
  })

  it('pauses following as soon as a drag or momentum sequence begins', () => {
    expect(shouldFollowChatContent(true, true)).toBe(false)
    expect(shouldFollowChatContent(true, false)).toBe(true)
    expect(shouldFollowChatContent(false, false)).toBe(false)
  })

  it('lets an explicit send override stale proximity without overriding the reader', () => {
    expect(shouldFollowChatContent(false, false, true)).toBe(true)
    expect(shouldFollowChatContent(false, true, true)).toBe(false)
  })

  it('freezes keyboard-responsive chat layout while another surface owns the keyboard', () => {
    expect(resolveKeyboardLayoutProgress(1, false)).toBe(0)
    expect(resolveKeyboardLayoutProgress(0.45, false)).toBe(0)
    expect(resolveKeyboardLayoutProgress(0.45, true)).toBe(0.45)
  })

  it('absorbs keyboard movement into unused space below short transcripts', () => {
    expect(chatKeyboardBlankSpace(800, 460)).toBe(340)
    expect(chatKeyboardBlankSpace(800, 800)).toBe(0)
    expect(chatKeyboardBlankSpace(800, 1200)).toBe(0)
  })

  it('waits for valid measurements before applying keyboard blank space', () => {
    expect(chatKeyboardBlankSpace(0, 460)).toBe(0)
    expect(chatKeyboardBlankSpace(800, 0)).toBe(0)
  })

  it('keeps a short chat at the top as a reply gains an error card and version controls', () => {
    for (const keyboardLift of [0, 300]) {
      expect([395, 470, 501, 395].map(height => chatTailOffset(874, height, keyboardLift, 0)))
        .toEqual([0, 0, 0, 0])
    }
  })

  it('moves only the part of a growing reply obscured by the keyboard or expanded composer', () => {
    expect(chatTailOffset(874, 520, 300, 54)).toBe(0)
    expect(chatTailOffset(874, 595, 300, 54)).toBe(75)
    expect(chatTailOffset(874, 595, 0, 54)).toBe(0)
    expect(chatTailOffset(874, 2_000, 300, 54)).toBe(1_480)
    expect(chatTailOffset(874, 2_000, 0, 0)).toBe(1_126)
  })

  it('does not scroll before the list and its content are both measured', () => {
    expect(chatTailOffset(0, 520, 300, 54)).toBe(0)
    expect(chatTailOffset(300, 0, 300, 54)).toBe(0)
  })
})

describe('empty chat keyboard centering', () => {
  it('keeps equal space above and below the identity as different keyboards lift the composer', () => {
    const headerBottom = 100, restingComposerTop = 750
    const restingIdentityCenter = (headerBottom + restingComposerTop) / 2
    for (const keyboardHeight of [280, 360, 420]) {
      for (const progress of [0, 0.25, 0.5, 1]) {
        const composerOffset = 12
        const lift = -keyboardHeight * progress
        const center = restingIdentityCenter + chatLandingKeyboardTranslation(lift, progress, composerOffset, true)
        const composerTop = restingComposerTop + lift + progress * composerOffset
        expect(center - headerBottom).toBe(composerTop - center)
      }
    }
  })

  it('leaves background chat content in place when another surface owns the keyboard', () => {
    expect(chatLandingKeyboardTranslation(-360, 1, 12, false)).toBe(0)
  })

  it('does not shift down when a restored screen has no visible keyboard', () => {
    expect(chatLandingKeyboardTranslation(0, 0, 12, true)).toBe(0)
    expect(chatLandingKeyboardTranslation(0, 1, 12, true)).toBe(0)
  })
})
