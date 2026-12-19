import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  queues: new Map<string, { add: ReturnType<typeof vi.fn>; getJob: ReturnType<typeof vi.fn> }>(),
}))

vi.mock('bullmq', () => ({
  Queue: class {
    add = vi.fn(async () => ({ id: 'job' }))
    getJob = vi.fn(async () => undefined)
    constructor(readonly name: string) {
      mocks.queues.set(name, this)
    }
  },
}))
vi.mock('./config.js', () => ({ getConfig: () => ({ REDIS_URL: 'redis://127.0.0.1:6379' }) }))

const { enqueueMaintenanceJob, heavyMaintenanceQueue, isHeavyMaintenanceJobType, maintenanceQueue } = await import('./jobs.js')

describe('maintenance queue routing', () => {
  beforeEach(() => {
    for (const queue of mocks.queues.values()) {
      queue.add.mockClear()
      queue.getJob.mockReset().mockResolvedValue(undefined)
    }
  })

  it('routes backup, restore, export, and delete-account to heavyMaintenanceQueue', async () => {
    const light = mocks.queues.get('maintenance')!
    const heavy = mocks.queues.get('maintenance-heavy')!
    expect(heavy).toBe(heavyMaintenanceQueue)

    for (const type of ['backup', 'restore', 'export', 'delete-account'] as const) {
      expect(isHeavyMaintenanceJobType(type)).toBe(true)
      await maintenanceQueue.add(type, { type, payload: { id: '1' } }, { jobId: `${type}-1` })
    }
    expect(heavy.add).toHaveBeenCalledTimes(4)
    expect(light.add).not.toHaveBeenCalled()

    await enqueueMaintenanceJob('cleanup', { type: 'cleanup' })
    await maintenanceQueue.add('purge-chats', { type: 'purge-chats' })
    expect(light.add).toHaveBeenCalledTimes(2)
    expect(heavy.add).toHaveBeenCalledTimes(4)
  })

  it('checks heavyMaintenanceQueue first for heavy jobIds and falls back to maintenance', async () => {
    const light = mocks.queues.get('maintenance')!
    const heavy = mocks.queues.get('maintenance-heavy')!

    heavy.getJob.mockResolvedValueOnce({ id: 'backup-1' })
    await expect(maintenanceQueue.getJob('backup-1')).resolves.toEqual({ id: 'backup-1' })
    expect(heavy.getJob).toHaveBeenCalledWith('backup-1')
    expect(light.getJob).not.toHaveBeenCalled()

    // Pre-upgrade job still sitting in light maintenance queue is found via fallback.
    heavy.getJob.mockResolvedValueOnce(undefined)
    light.getJob.mockResolvedValueOnce({ id: 'restore-old' })
    await expect(maintenanceQueue.getJob('restore-old')).resolves.toEqual({ id: 'restore-old' })
    expect(heavy.getJob).toHaveBeenCalledWith('restore-old')
    expect(light.getJob).toHaveBeenCalledWith('restore-old')

    // Light job ID skips heavy queue completely.
    light.getJob.mockResolvedValueOnce({ id: 'cleanup-1' })
    await expect(maintenanceQueue.getJob('cleanup-1')).resolves.toEqual({ id: 'cleanup-1' })
    expect(heavy.getJob).toHaveBeenCalledTimes(2)
  })
})
