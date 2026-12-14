import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SnackbarOptions } from '../../platform/snackbar'

const snackbars = vi.hoisted(() => ({ shown: [] as SnackbarOptions[], dismissed: [] as string[] }))
vi.mock('../../platform/snackbar', () => ({
  hasSnackbarSurface: () => true,
  showSnackbar: (options: SnackbarOptions) => {
    snackbars.shown.push(options)
    return () => { snackbars.dismissed.push(options.message) }
  },
}))

import { useFilesToasts } from './toasts'

beforeEach(() => {
  useFilesToasts.getState().dismiss()
  snackbars.shown = []
  snackbars.dismissed = []
})

describe('Files toasts on the Material snackbar', () => {
  it('shows the message as a snackbar instead of the Files capsule', () => {
    useFilesToasts.getState().show({ message: 'Link copied', tone: 'error' })
    expect(snackbars.shown).toEqual([{ message: 'Link copied' }])
    expect(useFilesToasts.getState().toast).toBeNull()
  })

  it('offers Undo as the snackbar action', () => {
    const undo = vi.fn(async () => undefined)
    useFilesToasts.getState().show({ message: 'Moved to Trash', undo })
    expect(snackbars.shown[0]).toMatchObject({ message: 'Moved to Trash', actionLabel: 'Undo' })
    snackbars.shown[0]!.onAction!()
    expect(undo).toHaveBeenCalledOnce()
  })

  it('replaces the previous toast and clears the last one on dismiss', () => {
    useFilesToasts.getState().show({ message: 'Uploading 2 files…' })
    useFilesToasts.getState().show({ message: 'Uploaded 2 files' })
    expect(snackbars.dismissed).toEqual(['Uploading 2 files…'])
    useFilesToasts.getState().dismiss()
    expect(snackbars.dismissed).toEqual(['Uploading 2 files…', 'Uploaded 2 files'])
    useFilesToasts.getState().dismiss()
    expect(snackbars.dismissed).toHaveLength(2)
  })
})
