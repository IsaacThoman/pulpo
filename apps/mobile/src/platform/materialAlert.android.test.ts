import { beforeEach, describe, expect, it, vi } from 'vitest'

const keyboard = vi.hoisted(() => ({ dismiss: vi.fn() }))
vi.mock('react-native', () => ({ Keyboard: keyboard }))

import { closeAlert, getMaterialAlert, materialAlertButtons, showAlert, subscribe } from './materialActions.android'

beforeEach(() => {
  for (let alert = getMaterialAlert(); alert; alert = getMaterialAlert()) closeAlert(alert.id)
  keyboard.dismiss.mockClear()
})

describe('Material alert buttons', () => {
  it('defaults to a single OK button', () => {
    expect(materialAlertButtons()).toEqual([{ text: 'OK' }])
    expect(materialAlertButtons([])).toEqual([{ text: 'OK' }])
  })
  it('keeps the order of buttons without a cancel style, confirming last', () => {
    expect(materialAlertButtons([{ text: 'Later' }, { text: 'Open' }]).map((button) => button.text)).toEqual(['Later', 'Open'])
  })
  it('moves the cancel button to the dismissive position wherever it was listed', () => {
    expect(materialAlertButtons([{ text: 'Delete', style: 'destructive' }, { text: 'Cancel', style: 'cancel' }]).map((button) => button.text)).toEqual(['Cancel', 'Delete'])
    expect(materialAlertButtons([{ text: 'Accept All' }, { text: 'Reject All', style: 'destructive' }, { text: 'Cancel', style: 'cancel' }]).map((button) => button.text)).toEqual(['Cancel', 'Accept All', 'Reject All'])
  })
  it('shows at most three buttons, as the platform alert does', () => {
    expect(materialAlertButtons([{ text: 'A' }, { text: 'B' }, { text: 'C' }, { text: 'D' }]).map((button) => button.text)).toEqual(['A', 'B', 'C'])
  })
})

describe('Material alert queue', () => {
  it('presents one alert at a time in the order requested and dismisses the keyboard', () => {
    const changed = vi.fn()
    const unsubscribe = subscribe(changed)
    showAlert('First', 'Details')
    showAlert('Second')
    expect(keyboard.dismiss).toHaveBeenCalledTimes(2)
    expect(changed).toHaveBeenCalledTimes(2)
    const first = getMaterialAlert()!
    expect(first).toMatchObject({ title: 'First', message: 'Details', buttons: [{ text: 'OK' }] })
    expect(getMaterialAlert()).toBe(first)
    closeAlert(first.id)
    expect(getMaterialAlert()).toMatchObject({ title: 'Second' })
    closeAlert(getMaterialAlert()!.id)
    expect(getMaterialAlert()).toBeNull()
    unsubscribe()
  })
  it('can only be dismissed without a button when cancelable is set', () => {
    const onDismiss = vi.fn()
    showAlert('Locked', undefined, undefined, { onDismiss })
    expect(getMaterialAlert()).toMatchObject({ cancelable: false, onDismiss })
    closeAlert(getMaterialAlert()!.id)
    showAlert('Open', undefined, undefined, { cancelable: true })
    expect(getMaterialAlert()!.cancelable).toBe(true)
  })
})
