// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CalculatorSendContext } from './calculator-send'
import { Markdown } from './Markdown'

vi.hoisted(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
})

const intro = 'Keep it at 5 min saved. That saves $500 a year.'
const source = JSON.stringify({
  version: 1, title: 'Upgrade cost',
  inputs: [{ id: 'saved', label: 'Time saved', unit: 'min', min: 0, max: 10, value: 5, step: 1 }],
  results: [
    { id: 'annual', label: 'Yearly savings', unit: '$', op: 'multiply', args: ['saved', 100] },
    { id: 'months', label: 'Payback', unit: 'mo', op: 'payback', args: [500, 'annual', 12] },
  ],
  compare: { id: 'annual', targets: [{ label: 'Upgrade', value: 500 }] },
})
const block = `${intro}\n\n` + '```calculator\n' + source + '\n```'

afterEach(cleanup)

it('adjusts and resets locally, sends only on explicit action and keeps Markdown intact', () => {
  const send = vi.fn()
  render(<CalculatorSendContext.Provider value={send}><Markdown assistant content={block} /></CalculatorSendContext.Provider>)
  const slider = screen.getByRole('slider', { name: 'Time saved' })
  const button = screen.getByRole('button', { name: 'Use these numbers' }) as HTMLButtonElement
  expect(screen.getByText('12 mo')).toBeTruthy()
  expect(button.disabled).toBe(true)
  fireEvent.change(slider, { target: { value: '0' } })
  expect(screen.getByText('No payback')).toBeTruthy()
  expect(screen.getByText(intro)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  expect(screen.getByText('12 mo')).toBeTruthy()
  fireEvent.change(slider, { target: { value: '10' } })
  expect(screen.getByText('6 mo')).toBeTruthy()
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(button)
  expect(send).toHaveBeenCalledExactlyOnceWith('Use these numbers and update your recommendation.\n- Time saved: 10 min')
})

it('keeps readable text during streaming and never sends from a read-only view', () => {
  const view = render(<Markdown assistant streaming content={block.slice(0, -30)} />)
  expect(screen.getByText('Building calculator…')).toBeTruthy()
  expect(screen.getByText(intro)).toBeTruthy()
  view.rerender(<Markdown assistant content={block} />)
  expect(screen.getByRole('slider')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Use these numbers' })).toBeNull()
  view.rerender(<Markdown content={block} />)
  expect(screen.queryByRole('slider')).toBeNull()
  view.rerender(<Markdown assistant content={block.replace(source, 'invalid')} />)
  expect(screen.queryByRole('slider')).toBeNull()
  expect(screen.getByText(intro)).toBeTruthy()
})
