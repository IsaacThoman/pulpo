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
  it('dismisses with Back or a tap outside through its cancel button', () => {
    const cancel = vi.fn()
    const confirm = vi.fn()
    showAlert('Trash all chats?', undefined, [{ text: 'Trash all', style: 'destructive', onPress: confirm }, { text: 'Cancel', style: 'cancel', onPress: cancel }])
    const alert = getMaterialAlert()!
    expect(alert.cancelable).toBe(true)
    alert.onDismiss?.()
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(confirm).not.toHaveBeenCalled()
  })
  it('lets Back acknowledge an alert with a single button', () => {
    showAlert('Couldn’t print')
    expect(getMaterialAlert()).toMatchObject({ cancelable: true, onDismiss: undefined })
    closeAlert(getMaterialAlert()!.id)
    const done = vi.fn()
    showAlert('Password updated', undefined, [{ text: 'Done', onPress: done }])
    getMaterialAlert()!.onDismiss?.()
    expect(done).toHaveBeenCalledTimes(1)
  })
  it('must be answered when it offers several choices and none is a cancel', () => {
    const later = vi.fn()
    showAlert('Update ready', undefined, [{ text: 'Later', onPress: later }, { text: 'Install' }])
    expect(getMaterialAlert()!.cancelable).toBe(false)
  })
  it('follows an explicit cancelable and prefers onDismiss to the cancel button', () => {
    const onDismiss = vi.fn()
    const cancel = vi.fn()
    showAlert('Locked', undefined, [{ text: 'Cancel', style: 'cancel', onPress: cancel }, { text: 'Go' }], { cancelable: false })
    expect(getMaterialAlert()!.cancelable).toBe(false)
    closeAlert(getMaterialAlert()!.id)
    showAlert('Open', undefined, [{ text: 'Not now', style: 'cancel', onPress: cancel }, { text: 'Continue' }], { cancelable: true, onDismiss })
    expect(getMaterialAlert()).toMatchObject({ cancelable: true, onDismiss })
    closeAlert(getMaterialAlert()!.id)
    showAlert('Choose', undefined, [{ text: 'A' }, { text: 'B' }], { cancelable: true })
    expect(getMaterialAlert()!.cancelable).toBe(true)
  })
})
