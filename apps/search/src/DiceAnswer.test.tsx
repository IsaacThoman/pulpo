// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DiceAnswer } from './DiceAnswer'
import { parseDiceQuery } from './dev-tools'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('DiceAnswer', () => {
  it('parses dice notation, modifiers and inclusive signed ranges', () => {
    expect(parseDiceQuery('roll 2d6')).toEqual({ kind: 'dice', count: 2, sides: 6, modifier: 0 })
    expect(parseDiceQuery('roll d20')).toEqual({ kind: 'dice', count: 1, sides: 20, modifier: 0 })
    expect(parseDiceQuery('roll 3d8-4')).toEqual({ kind: 'dice', count: 3, sides: 8, modifier: -4 })
    expect(parseDiceQuery('random number 1 to 100')).toEqual({ kind: 'random', min: 1, max: 100 })
    expect(parseDiceQuery('rng -2 50')).toEqual({ kind: 'random', min: -2, max: 50 })
    expect(parseDiceQuery('rng 50 1')).toBeUndefined()
    expect(parseDiceQuery('roll 99d6')).toBeUndefined()
  })

  it('shows individual dice, the modifier, and the updated total', () => {
    const random = vi.fn().mockReturnValueOnce(2).mockReturnValueOnce(6).mockReturnValue(1)
    render(<DiceAnswer dice={parseDiceQuery('roll 2d6+4')!} random={random} />)
    const result = screen.getByRole('status', { name: 'Result' })
    expect(result.getAttribute('aria-live')).toBe('polite')
    expect(result.textContent).toBe('2 + 6 + 4 = 12')
    fireEvent.click(screen.getByRole('button', { name: 'Roll again' }))
    expect(result.textContent).toBe('1 + 1 + 4 = 6')
    expect(random).toHaveBeenCalledWith(1, 6)
  })

  it('uses the cryptographic random source and includes both ends of a range', () => {
    let value = 0
    const random = vi.spyOn(crypto, 'getRandomValues').mockImplementation(bytes => {
      (bytes as Uint32Array)[0] = value++
      return bytes
    })
    render(<DiceAnswer dice={parseDiceQuery('rng -1 0')!} />)
    expect(screen.getByRole('status').textContent).toBe('-1')
    fireEvent.click(screen.getByRole('button', { name: 'Generate again' }))
    expect(screen.getByRole('status').textContent).toBe('0')
    expect(random).toHaveBeenCalledTimes(2)
  })
})
