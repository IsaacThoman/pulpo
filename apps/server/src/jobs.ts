import { Queue, type JobsOptions } from 'bullmq'
import { getConfig } from './config.js'

export interface GenerationJob {
  responseId: string
}

export interface CodexLoginJob {
  attemptId: string
}

export interface AnalyticsJob {
  type: 'sweep' | 'rollup-recent' | 'rollup-full'
}

export interface MaintenanceJob {
  type: 'delete-account' | 'cleanup' | 'backup-schedule' | 'scrub-response-binary-context' | 'purge-chats' | 'expire-temporary-chat' | 'expire-normal-chat' | 'rollup' | 'export' | 'backup' | 'restore' | 'billing-reconcile' | 'app-store-sandbox-sync' | 'auto-top-up' | 'auto-top-up-sweep' | 'abandoned-reservations'
  payload?: Record<string, unknown>
}

export type EmbeddingJob =
  | { type: 'reconcile'; force?: boolean }
  | { type: 'index-chat'; chatId: string; userId: string }
  | { type: 'index-user'; userId: string }
  | { type: 'delete-user'; userId: string }

export interface FileDocJob {
  nodeId: string
}

const connection = { url: getConfig().REDIS_URL }

export const generationQueue = new Queue<GenerationJob>('generation', {
  connection,
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: 1_000,
    removeOnFail: 5_000,
  },
})

export const codexLoginQueue = new Queue<CodexLoginJob>('codex-login', {
  connection,
  defaultJobOptions: { attempts: 1, removeOnComplete: 1_000, removeOnFail: 5_000 },
})

const lightMaintenanceQueue = new Queue<MaintenanceJob>('maintenance', {
  connection,
  defaultJobOptions: {
    removeOnComplete: 1_000,
    removeOnFail: 5_000,
  },
})

/** Dedicated lane for long-running backup, restore, export, and account-deletion jobs. */
export const heavyMaintenanceQueue = new Queue<MaintenanceJob>('maintenance-heavy', {
  connection,
  defaultJobOptions: {
    removeOnComplete: 1_000,
    removeOnFail: 5_000,
  },
})

export const HEAVY_MAINTENANCE_JOB_TYPES = new Set<MaintenanceJob['type']>([
  'backup',
  'restore',
  'export',
  'delete-account',
])

const HEAVY_MAINTENANCE_JOB_ID_PREFIXES = ['backup-', 'restore-', 'export-', 'delete-account-'] as const

export function isHeavyMaintenanceJobType(type: MaintenanceJob['type']): boolean {
  return HEAVY_MAINTENANCE_JOB_TYPES.has(type)
}

export function enqueueMaintenanceJob(
  name: string,
  data: MaintenanceJob,
  opts?: JobsOptions,
) {
  const target = isHeavyMaintenanceJobType(data.type) ? heavyMaintenanceQueue : lightMaintenanceQueue
  return target.add(name, data, opts)
}

export const maintenanceQueue: Queue<MaintenanceJob> = new Proxy(lightMaintenanceQueue, {
  get(target, prop) {
    if (prop === 'add') {
      return (name: string, data: MaintenanceJob, opts?: JobsOptions) => enqueueMaintenanceJob(name, data, opts)
    }
    if (prop === 'getJob') {
      return async (jobId: string) => {
        if (HEAVY_MAINTENANCE_JOB_ID_PREFIXES.some((prefix) => jobId.startsWith(prefix))) {
          const heavy = await heavyMaintenanceQueue.getJob(jobId)
          if (heavy) return heavy
        }
        return target.getJob(jobId)
      }
    }
    const value = Reflect.get(target, prop, target)
    return typeof value === 'function' ? value.bind(target) : value
  },
})

/**
 * Purges the account's trash now: chats marked for purging, and chats and Files items past the
 * retention setting. (The job keeps its original name so jobs queued before upgrades still run.)
 */
export async function queueTrashPurge(userId: string, reason: string): Promise<void> {
  await maintenanceQueue.add('purge-chats', { type: 'purge-chats', payload: { userId } }, {
    jobId: `purge-chats-${reason}-${userId}-${Date.now()}`,
  })
}

export const embeddingQueue = new Queue<EmbeddingJob>('episodic-memory', {
  connection,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: 1_000,
    removeOnFail: 5_000,
  },
})

// Keep payload expiry independent of long-running backups and other maintenance.
export const payloadRetentionQueue = new Queue('payload-retention', {
  connection,
  defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 1_000 }, removeOnComplete: 100, removeOnFail: 100 },
})

// Analytics bookkeeping is frequent and cheap; keep it off the maintenance queue's single lane.
export const analyticsQueue = new Queue<AnalyticsJob>('analytics', {
  connection,
  defaultJobOptions: { attempts: 2, backoff: { type: 'exponential', delay: 5_000 }, removeOnComplete: 100, removeOnFail: 100 },
})

/** Folds collaborative document update logs into their snapshot and refreshes derived Markdown. */
export const fileDocQueue = new Queue<FileDocJob>('file-docs', {
  connection,
  defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 2_000 }, removeOnComplete: true, removeOnFail: 1_000 },
})
