import { afterEach, describe, expect, it, vi } from 'vitest'
import { DOWNLOAD_NOTICE_DELAY_MS, trackAttachmentDownload, useAttachmentDownloads, withDelayedNotice } from './attachmentDownloads'

afterEach(() => {
  vi.useRealTimers()
  useAttachmentDownloads.setState({ active: {} })
})

describe('attachment downloads', () => {
  it('marks an attachment as downloading until its download settles', async () => {
    let finish!: (uri: string) => void
    const download = trackAttachmentDownload('a', () => new Promise<string>((resolve) => { finish = resolve }))
    expect(useAttachmentDownloads.getState().active).toEqual({ a: 1 })

    finish('file:///a')
    await expect(download).resolves.toBe('file:///a')
    expect(useAttachmentDownloads.getState().active).toEqual({})
  })

  it('ignores a repeated tap while the attachment is downloading, and clears after a failure', async () => {
    let fail!: (error: Error) => void
    const first = trackAttachmentDownload('a', () => new Promise<string>((_, reject) => { fail = reject }))
    const task = vi.fn(async () => 'again')
    expect(trackAttachmentDownload('a', task)).toBeNull()
    expect(task).not.toHaveBeenCalled()

    fail(new Error('offline'))
    await expect(first).rejects.toThrow('offline')
    expect(useAttachmentDownloads.getState().active).toEqual({})
    await expect(trackAttachmentDownload('a', task)).resolves.toBe('again')
  })

  it('lets a different action wait for the same download, and keeps the card busy until both settle', async () => {
    let finishOpen!: (uri: string) => void
    let finishShare!: (uri: string) => void
    const open = trackAttachmentDownload('a', () => new Promise<string>((resolve) => { finishOpen = resolve }))
    const share = trackAttachmentDownload('a', () => new Promise<string>((resolve) => { finishShare = resolve }), 'share')
    expect(share).not.toBeNull()
    expect(trackAttachmentDownload('a', vi.fn(async () => 'twice'), 'share')).toBeNull()
    expect(useAttachmentDownloads.getState().active).toEqual({ a: 2 })

    finishOpen('file:///a')
    await open
    expect(useAttachmentDownloads.getState().active).toEqual({ a: 1 })
    finishShare('file:///a')
    await share
    expect(useAttachmentDownloads.getState().active).toEqual({})
  })

  it('shows no notice for a download that finishes quickly', async () => {
    vi.useFakeTimers()
    const show = vi.fn(() => () => undefined)
    await expect(withDelayedNotice(Promise.resolve('cached'), show)).resolves.toBe('cached')
    vi.advanceTimersByTime(DOWNLOAD_NOTICE_DELAY_MS * 2)
    expect(show).not.toHaveBeenCalled()
  })

  it('shows a notice for a slow download and dismisses it when the download settles', async () => {
    vi.useFakeTimers()
    const dismiss = vi.fn()
    const show = vi.fn(() => dismiss)
    let fail!: (error: Error) => void
    const download = withDelayedNotice(new Promise<string>((_, reject) => { fail = reject }), show)

    vi.advanceTimersByTime(DOWNLOAD_NOTICE_DELAY_MS)
    expect(show).toHaveBeenCalledTimes(1)
    expect(dismiss).not.toHaveBeenCalled()

    fail(new Error('offline'))
    await expect(download).rejects.toThrow('offline')
    expect(dismiss).toHaveBeenCalledTimes(1)
  })
})
