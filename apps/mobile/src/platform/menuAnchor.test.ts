import { describe, expect, it, vi } from 'vitest'
import { pressMenuAnchor } from './menuAnchor'

describe('press menu anchor', () => {
  it('opens at the touch', () => {
    const open = vi.fn()
    const button = { measureInWindow: vi.fn() }
    pressMenuAnchor({ pageX: 120, pageY: 640 }, button, open)
    expect(open).toHaveBeenCalledWith({ x: 120, y: 640 })
    expect(button.measureInWindow).not.toHaveBeenCalled()
  })

  it('opens below the button for a press without a pointer', () => {
    const open = vi.fn()
    pressMenuAnchor({}, { measureInWindow: (callback) => callback(24, 600, 48, 48) }, open)
    expect(open).toHaveBeenCalledWith({ x: 24, y: 648 })
  })

  it('opens unanchored when the button is gone', () => {
    const open = vi.fn()
    pressMenuAnchor({}, null, open)
    expect(open).toHaveBeenCalledWith()
  })
})
