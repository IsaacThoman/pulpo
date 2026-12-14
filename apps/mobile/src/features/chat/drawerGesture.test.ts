// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { drawerPanDecision, modalDrawerTranslation } from './drawerGesture'

describe('Android drawer pan activation', () => {
  it('waits while the drag is still small', () => {
    expect(drawerPanDecision(0, 0, true, false)).toBe('wait')
    expect(drawerPanDecision(8, 4, true, false)).toBe('wait')
    expect(drawerPanDecision(-8, 4, true, false)).toBe('wait')
  })

  it('arms on the first clearly horizontal move and activates on the next', () => {
    expect(drawerPanDecision(14, 3, true, false)).toBe('arm')
    expect(drawerPanDecision(22, 5, true, true)).toBe('activate')
    expect(drawerPanDecision(-14, 3, false, false)).toBe('arm')
    expect(drawerPanDecision(-22, 5, false, true)).toBe('activate')
  })

  it('never opens the drawer from a drag the other way', () => {
    expect(drawerPanDecision(-11, 0, true, false)).toBe('fail')
    expect(drawerPanDecision(-30, 2, true, true)).toBe('fail')
  })

  it('leaves diagonal and vertical drags to scrolling', () => {
    // About 30 degrees off horizontal.
    expect(drawerPanDecision(26, 15, true, false)).toBe('fail')
    expect(drawerPanDecision(20, 10, true, true)).toBe('wait')
    expect(drawerPanDecision(2, 13, true, false)).toBe('fail')
    expect(drawerPanDecision(2, -13, false, true)).toBe('fail')
  })

  it('keeps a horizontal drag with some vertical drift', () => {
    expect(drawerPanDecision(40, 13, true, true)).toBe('activate')
  })
})

describe('Android modal drawer position', () => {
  it('slides in from off screen as the drawer opens', () => {
    expect(modalDrawerTranslation(0, 320)).toBe(-320)
    expect(modalDrawerTranslation(120, 320)).toBe(-200)
    expect(modalDrawerTranslation(320, 320)).toBe(0)
  })

  it('stays within its closed and open positions', () => {
    expect(modalDrawerTranslation(-40, 320)).toBe(-320)
    expect(modalDrawerTranslation(360, 320)).toBe(0)
  })
})
