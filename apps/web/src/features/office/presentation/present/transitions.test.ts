import { describe, expect, it } from 'vitest'
import { planTransition, transitionDuration } from './transitions'

describe('slide show transitions', () => {
  it('plays fade and push, and nothing for cut or none', () => {
    expect(planTransition({ type: 'fade' })).toMatchObject({ incoming: [{ opacity: 0 }, { opacity: 1 }], duration: 700 })
    const push = planTransition({ type: 'push', options: { dir: 'l' }, durationMs: 400 })!
    expect(push.incoming[0]).toEqual({ transform: 'translate(100%, 0)' })
    expect(push.outgoing![1]).toEqual({ transform: 'translate(-100%, 0)' })
    expect(push.duration).toBe(400)
    expect(planTransition({ type: 'push', options: { dir: 'u' } })!.incoming[0]).toEqual({ transform: 'translate(0, 100%)' })
    expect(planTransition({ type: 'cut' })).toBeNull()
    expect(planTransition({ type: 'none' })).toBeNull()
    expect(planTransition(undefined)).toBeNull()
  })

  it('plays effects it has no animation for as a fade, and only fades with reduced motion', () => {
    expect(planTransition({ type: 'vortex' })!.incoming).toEqual([{ opacity: 0 }, { opacity: 1 }])
    expect(planTransition({ type: 'push' }, true)!.outgoing).toBeUndefined()
    expect(planTransition({ type: 'wipe', options: { dir: 'r' } })!.incoming[0]).toEqual({ clipPath: 'inset(0 100% 0 0)' })
  })

  it('takes the duration from the transition or its speed', () => {
    expect(transitionDuration({ type: 'fade', speed: 'slow' })).toBe(1000)
    expect(transitionDuration({ type: 'fade', speed: 'fast' })).toBe(500)
    expect(transitionDuration({ type: 'fade', durationMs: 99_999 })).toBe(10_000)
  })
})
