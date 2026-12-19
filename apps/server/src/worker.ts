import { refreshDiagnosticPolicy, closeDiagnostics } from './logging/provider-diagnostics.js'
import { retentionHealth, sampleRetentionBacklog } from './logging/retention-health.js'
import { safeErrorMessage } from './database/errors.js'
import { deleteAccountData, resumeAccountDeletions } from './account/deletion.js'
import { createServer } from 'node:http'
import { checkReadiness } from './runtime-health.js'
import { queryClient } from './database/client.js'
import { createRedis, redis } from './redis.js'
import { Worker, type Job } from 'bullmq'
import { and, inArray, isNull, eq, sql } from 'drizzle-orm'
import { getConfig } from './config.js'
import { db } from './database/client.js'
import { analyticsHourlyRollups, applicationSettings, chats, responses } from './database/schema.js'
import { analyticsQueue, generationQueue, maintenanceQueue, payloadRetentionQueue, type AnalyticsJob, type CodexLoginJob, type EmbeddingJob, type FileDocJob, type GenerationJob, type MaintenanceJob } from './jobs.js'
import { sweepRequestAnalytics } from './analytics/capture.js'
import { RECENT_ROLLUP_HOURS, refreshAnalyticsRollups } from './analytics/rollups.js'
import { compactDoc } from './files/doc-store.js'
import { cleanupFiles } from './files/tree-service.js'
import { purgeExpiredDetailedPayloads } from './logging/detailed-payload-retention.js'
import { processGeneration } from './responses/worker.js'
import { sweepAbandonedReservations } from './responses/abandoned-reservations.js'
import { closeAbandonedReservation } from './accounting/service.js'
import { createExport, rebuildDailyRollups, RESPONSE_BINARY_CONTEXT_SCRUB_SETTING_KEY, runCleanup, scrubPersistedResponseBinaryContext } from './maintenance.js'
import { createFullBackup, restoreFullBackup } from './admin/backup.js'
import { expireNormalChat, expireTemporaryChat, markExpiredChatsForPurge, purgePendingChats } from './chats/trash.js'
import { parseAgentSettings } from './settings/application-settings.js'
import { APPLICATION_SETTINGS_INVALIDATION_CHANNEL, handleApplicationSettingInvalidationMessage } from './settings/cache.js'
import { accessibleChatCondition } from './chats/temporary.js'
import { advanceMessageQueue, recoverMessageQueues } from './chats/message-queue.js'
import { isTerminalResponseStatus } from './chats/message-queue-policy.js'
import { reconcileBilling } from './billing/reconciliation.js'
import { reconcileAppStoreBilling } from './billing/app-store-sync.js'
import { acceptedAppStoreEnvironments } from './billing/app-store.js'
import { runAutoTopUp, sweepAutoTopUps } from './billing/auto-top-up.js'
import { processEmbeddingJob } from './episodic-memory/processor.js'
import { scheduleChatIndex } from './episodic-memory/queue.js'
import { readEpisodicMemorySettings, enqueueEpisodicReconciliation } from './episodic-memory/settings.js'
import { processCodexLogin } from './codex/login.js'
import { reconcileBackupJobs, runOffsiteBackupSchedule } from './admin/backup-scheduler.js'

const config = getConfig()
await refreshDiagnosticPolicy()
const readGenerationConcurrency = async (): Promise<number> => {
  const [row] = await db.select({ value: applicationSettings.value })
    .from(applicationSettings)
    .where(eq(applicationSettings.key, 'agent'))
    .limit(1)
  return parseAgentSettings(row?.value).generationConcurrency
}

const initialGenerationConcurrency = await readGenerationConcurrency()
const LIVE_GENERATION_JOB_STATES = new Set(['active', 'waiting', 'delayed', 'prioritized', 'waiting-children'])
const generationIsLive = async (responseId: string): Promise<boolean> =>
  LIVE_GENERATION_JOB_STATES.has(await generationQueue.getJobState(responseId))
console.info(JSON.stringify({
  level: 'info', service: 'pulpo-worker', event: 'worker.started',
  environment: config.NODE_ENV, generationConcurrency: initialGenerationConcurrency,
}))

const generationWorker = new Worker<GenerationJob>('generation', async (job) => {
  try {
    await processGeneration(job.data.responseId)
  } finally {
    const [response] = await db.select({ chatId: responses.chatId, userId: responses.userId, status: responses.status })
      .from(responses).where(eq(responses.id, job.data.responseId)).limit(1)
    if (response && isTerminalResponseStatus(response.status)) {
      // This job owns the reservation, and some endings (a cancel before the job
      // started, an unexpected error) skip settlement.
      await closeAbandonedReservation(job.data.responseId).catch((error: unknown) => {
        console.error(JSON.stringify({
          level: 'error', service: 'pulpo-worker', event: 'reservation.close_failed',
          responseId: job.data.responseId, error: safeErrorMessage(error),
        }))
      })
      await advanceMessageQueue(response.chatId)
      if (response.status === 'completed') await scheduleChatIndex(response.chatId, response.userId, 'response-completed')
    }
  }
}, {
  connection: { url: config.REDIS_URL },
  concurrency: initialGenerationConcurrency,
})

const refreshGenerationConcurrency = async () => {
  try {
    const generationConcurrency = await readGenerationConcurrency()
    if (generationConcurrency === generationWorker.concurrency) return
    const previousGenerationConcurrency = generationWorker.concurrency
    generationWorker.concurrency = generationConcurrency
    console.info(JSON.stringify({
      level: 'info', service: 'pulpo-worker', event: 'worker.concurrency_updated',
      previousGenerationConcurrency, generationConcurrency,
    }))
  } catch (error) {
    console.error(JSON.stringify({
      level: 'error', service: 'pulpo-worker', event: 'worker.concurrency_refresh_failed',
      error: safeErrorMessage(error),
    }))
  }
}

const settingsSubscriber = createRedis()
settingsSubscriber.on('message', (channel: string, message: string) => {
  if (channel !== APPLICATION_SETTINGS_INVALIDATION_CHANNEL) return
  handleApplicationSettingInvalidationMessage(message)
  try {
    const parsed = JSON.parse(message) as { all?: boolean; keys?: unknown }
    if (parsed.all || (Array.isArray(parsed.keys) && parsed.keys.includes('agent'))) {
      void refreshGenerationConcurrency()
    }
  } catch {
    void refreshGenerationConcurrency()
  }
})
await settingsSubscriber.subscribe(APPLICATION_SETTINGS_INVALIDATION_CHANNEL)

const concurrencyRefreshInterval = setInterval(() => {
  void refreshGenerationConcurrency()
}, 5 * 60 * 1_000)
concurrencyRefreshInterval.unref()

const payloadRetentionWorker = new Worker('payload-retention', async () => {
  const { result, backlog } = await db.transaction(async tx => {
    await tx.execute(sql`set local statement_timeout = '5s'`)
    const result = await purgeExpiredDetailedPayloads(query => tx.execute(query))
    const backlog = await sampleRetentionBacklog(query => tx.execute(query))
    return { result, backlog }
  })
  await db.execute(sql`insert into application_settings (key, value) values ('diagnosticCleanup', ${JSON.stringify({ ...result, ...backlog, lastSuccessAt: new Date().toISOString(), consecutiveFailures: 0 })}::jsonb)
    on conflict (key) do update set value = application_settings.value || excluded.value || jsonb_build_object('previousOverdueRecords', coalesce((application_settings.value->>'overdueRecords')::int, 0)), updated_at = now()`)
  const health = await retentionHealth()
  if (health.alert) console.error(JSON.stringify({ level: 'error', event: 'payload_retention.alert', ...health }))
}, { connection: { url: config.REDIS_URL }, concurrency: 1 })
payloadRetentionWorker.on('failed', (job, error) => {
  void db.execute(sql`insert into application_settings (key, value) values ('diagnosticCleanup', ${JSON.stringify({ lastFailureAt: new Date().toISOString(), consecutiveFailures: 1 })}::jsonb)
    on conflict (key) do update set value = application_settings.value || excluded.value || jsonb_build_object('consecutiveFailures', coalesce((application_settings.value->>'consecutiveFailures')::int, 0) + 1), updated_at = now()`)
    .catch(() => undefined)
  console.error(JSON.stringify({
    level: 'error', service: 'pulpo-worker', event: 'payload_retention.failed', jobId: job?.id, error: safeErrorMessage(error),
  }))
})

const runHeavyMaintenanceJob = async (job: Job<MaintenanceJob>) => {
  if (job.data.type === 'export') await createExport(String(job.data.payload?.exportId))
  if (job.data.type === 'delete-account') await deleteAccountData(String(job.data.payload?.userId))
  if (job.data.type === 'backup') {
    const finalAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1)
    await createFullBackup(String(job.data.payload?.jobId), finalAttempt)
  }
  if (job.data.type === 'restore') await restoreFullBackup(String(job.data.payload?.jobId))
}

const heavyMaintenanceWorker = new Worker<MaintenanceJob>('maintenance-heavy', runHeavyMaintenanceJob, {
  connection: { url: config.REDIS_URL },
  concurrency: 1,
})

const maintenanceWorker = new Worker<MaintenanceJob>('maintenance', async (job) => {
  if (job.data.type === 'export' || job.data.type === 'delete-account' || job.data.type === 'backup' || job.data.type === 'restore') {
    await runHeavyMaintenanceJob(job)
    return
  }
  if (job.data.type === 'cleanup') { await resumeAccountDeletions(); await runCleanup() }
  if (job.data.type === 'backup-schedule') {
    // Also recover jobs stranded by a restore or crash without waiting for a worker restart.
    await reconcileBackupJobs()
    await runOffsiteBackupSchedule()
  }
  if (job.data.type === 'scrub-response-binary-context') {
    const result = await scrubPersistedResponseBinaryContext()
    const payload = { completedAt: new Date().toISOString(), ...result }
    await db.insert(applicationSettings).values({
      key: RESPONSE_BINARY_CONTEXT_SCRUB_SETTING_KEY,
      value: payload,
    }).onConflictDoUpdate({
      target: applicationSettings.key,
      set: { value: payload, updatedAt: new Date() },
    })
  }
  if (job.data.type === 'purge-chats') {
    const userId = typeof job.data.payload?.userId === 'string' ? job.data.payload.userId : undefined
    await markExpiredChatsForPurge(new Date(), userId)
    await purgePendingChats(userId)
    // A changed retention setting applies to Files items in the trash right away too.
    if (userId) await cleanupFiles(new Date(), userId)
  }
  if (job.data.type === 'expire-temporary-chat') {
    const chatId = typeof job.data.payload?.chatId === 'string' ? job.data.payload.chatId : ''
    const userId = typeof job.data.payload?.userId === 'string' ? job.data.payload.userId : ''
    if (chatId && userId && await expireTemporaryChat(chatId, userId)) await purgePendingChats(userId)
  }
  if (job.data.type === 'expire-normal-chat') {
    const chatId = typeof job.data.payload?.chatId === 'string' ? job.data.payload.chatId : ''
    const userId = typeof job.data.payload?.userId === 'string' ? job.data.payload.userId : ''
    const expectedValue = typeof job.data.payload?.expectedExpiresAt === 'string'
      ? new Date(job.data.payload.expectedExpiresAt)
      : undefined
    const expectedExpiresAt = expectedValue && !Number.isNaN(expectedValue.getTime()) ? expectedValue : undefined
    if (chatId && userId && await expireNormalChat(chatId, userId, new Date(), expectedExpiresAt)) {
      await purgePendingChats(userId)
    }
  }
  if (job.data.type === 'rollup') await rebuildDailyRollups()
  if (job.data.type === 'billing-reconcile') await reconcileBilling()
  if (job.data.type === 'app-store-sandbox-sync') await reconcileAppStoreBilling({ sandboxRenewals: true })
  if (job.data.type === 'auto-top-up' && typeof job.data.payload?.userId === 'string') await runAutoTopUp(job.data.payload.userId)
  if (job.data.type === 'auto-top-up-sweep') await sweepAutoTopUps()
  if (job.data.type === 'abandoned-reservations') await sweepAbandonedReservations({ generationIsLive })
}, { connection: { url: config.REDIS_URL }, concurrency: 1 })

const analyticsWorker = new Worker<AnalyticsJob>('analytics', async (job) => {
  if (job.data.type === 'sweep') await sweepRequestAnalytics()
  if (job.data.type === 'rollup-recent') await refreshAnalyticsRollups(new Date(Date.now() - RECENT_ROLLUP_HOURS * 3_600_000))
  if (job.data.type === 'rollup-full') await refreshAnalyticsRollups(null)
}, { connection: { url: config.REDIS_URL }, concurrency: 1 })
analyticsWorker.on('failed', (job, error) => {
  console.error(JSON.stringify({
    level: 'error', service: 'pulpo-worker', event: 'analytics.failed', jobId: job?.id, type: job?.data.type, error: safeErrorMessage(error),
  }))
})

const embeddingWorker = new Worker<EmbeddingJob>('episodic-memory', async (job) => {
  await processEmbeddingJob(job.data)
}, { connection: { url: config.REDIS_URL }, concurrency: 1 })

const fileDocWorker = new Worker<FileDocJob>('file-docs', async (job) => {
  await compactDoc(job.data.nodeId)
}, { connection: { url: config.REDIS_URL }, concurrency: 4 })

const codexLoginWorker = new Worker<CodexLoginJob>('codex-login', async (job) => {
  await processCodexLogin(job.data)
}, { connection: { url: config.REDIS_URL }, concurrency: 10 })

await payloadRetentionQueue.upsertJobScheduler('expire-payloads', { every: 60 * 1_000 }, { name: 'expire-payloads' })
await payloadRetentionQueue.add('startup-expiry', {})
await maintenanceQueue.upsertJobScheduler('abandoned-reservations', { every: 5 * 60 * 1_000 }, { name: 'abandoned-reservations', data: { type: 'abandoned-reservations' } })
await maintenanceQueue.upsertJobScheduler('payload-cleanup', { every: 15 * 60 * 1_000 }, { name: 'cleanup', data: { type: 'cleanup' } })
await maintenanceQueue.upsertJobScheduler('offsite-backup-schedule', { every: 5 * 60 * 1_000 }, { name: 'backup-schedule', data: { type: 'backup-schedule' } })
await maintenanceQueue.upsertJobScheduler('daily-rollup', { pattern: '15 2 * * *' }, { name: 'rollup', data: { type: 'rollup' } })
await analyticsQueue.upsertJobScheduler('analytics-sweep', { every: 60 * 1_000 }, { name: 'sweep', data: { type: 'sweep' } })
await analyticsQueue.upsertJobScheduler('analytics-rollup-recent', { every: 10 * 60 * 1_000 }, { name: 'rollup-recent', data: { type: 'rollup-recent' } })
await analyticsQueue.upsertJobScheduler('analytics-rollup-full', { pattern: '30 2 * * *' }, { name: 'rollup-full', data: { type: 'rollup-full' } })
const [existingAnalyticsRollup] = await db.select({ hour: analyticsHourlyRollups.hour }).from(analyticsHourlyRollups).limit(1)
if (existingAnalyticsRollup) {
  await analyticsQueue.add('startup-rollup-recent', { type: 'rollup-recent' }, { jobId: `startup-analytics-rollup-${Date.now()}` })
} else {
  await analyticsQueue.add('startup-rollup-full', { type: 'rollup-full' }, { jobId: `startup-analytics-rollup-${Date.now()}` })
}
if (config.PULPO_BILLING_ENABLED) {
  await maintenanceQueue.upsertJobScheduler('billing-reconcile', { every: 60 * 60 * 1_000 }, {
    name: 'billing-reconcile', data: { type: 'billing-reconcile' },
  })
  await maintenanceQueue.upsertJobScheduler('auto-top-up-sweep', { every: 15 * 60 * 1_000 }, {
    name: 'auto-top-up-sweep', data: { type: 'auto-top-up-sweep' },
  })
}
if (config.PULPO_BILLING_ENABLED && acceptedAppStoreEnvironments(config).includes('sandbox')) {
  // Sandbox subscriptions renew every few minutes and this server may not get their notifications.
  await maintenanceQueue.upsertJobScheduler('app-store-sandbox-sync', { every: 5 * 60 * 1_000 }, {
    name: 'app-store-sandbox-sync', data: { type: 'app-store-sandbox-sync' },
  })
} else {
  await maintenanceQueue.removeJobScheduler('app-store-sandbox-sync')
}
await maintenanceQueue.add('startup-cleanup', { type: 'cleanup' }, { jobId: `startup-cleanup-${Date.now()}` })
const [scrubFlag] = await db.select({ value: applicationSettings.value })
  .from(applicationSettings)
  .where(eq(applicationSettings.key, RESPONSE_BINARY_CONTEXT_SCRUB_SETTING_KEY))
  .limit(1)
if (!(scrubFlag?.value as { completedAt?: unknown } | undefined)?.completedAt) {
  await maintenanceQueue.add('startup-response-context-scrub', { type: 'scrub-response-binary-context' }, {
    jobId: 'response-context-scrub-v1',
    attempts: 3,
    removeOnFail: true,
  })
}
await reconcileBackupJobs()

generationWorker.on('failed', (job, error) => {
  console.error(JSON.stringify({
    level: 'error', service: 'pulpo-worker', event: 'generation.failed',
    responseId: job?.data.responseId, error: safeErrorMessage(error),
  }))
})

const onBackupCompleted = (job: Job<MaintenanceJob>) => {
  if (job.data.type !== 'backup') return
  console.info(JSON.stringify({
    level: 'info', service: 'pulpo-worker', event: 'backup.completed', jobId: job.data.payload?.jobId,
  }))
}
const onBackupFailed = (job: Job<MaintenanceJob> | undefined, error: Error) => {
  if (job?.data.type !== 'backup') return
  console.error(JSON.stringify({
    level: 'error', service: 'pulpo-worker', event: 'backup.failed', jobId: job.data.payload?.jobId,
    attempt: job.attemptsMade, error: safeErrorMessage(error),
  }))
}

maintenanceWorker.on('completed', onBackupCompleted)
maintenanceWorker.on('failed', onBackupFailed)
heavyMaintenanceWorker.on('completed', onBackupCompleted)
heavyMaintenanceWorker.on('failed', onBackupFailed)

const recoverable = await db
  .select({ id: responses.id })
  .from(responses)
  .innerJoin(chats, eq(chats.id, responses.chatId))
  .where(and(inArray(responses.status, ['queued', 'in_progress']), isNull(chats.deletedAt), accessibleChatCondition()))
for (const response of recoverable) {
  const existing = await generationQueue.getJob(response.id)
  if (!existing) await generationQueue.add('recover', { responseId: response.id }, { jobId: response.id })
}
await recoverMessageQueues()
if ((await readEpisodicMemorySettings()).enabled) await enqueueEpisodicReconciliation()

const workers = [generationWorker, codexLoginWorker, embeddingWorker, maintenanceWorker, heavyMaintenanceWorker, payloadRetentionWorker, fileDocWorker, analyticsWorker]
await Promise.all(workers.map((worker) => worker.waitUntilReady()))
let stopping = false
// Private health endpoint used by Docker/Coolify, never routed publicly.
const healthServer = createServer((_request, response) => {
  void (async () => {
    try {
      if (stopping || workers.some((worker) => !worker.isRunning())) throw new Error('Worker is stopping')
      await checkReadiness([() => queryClient`select 1`, () => redis.ping()])
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ status: 'ok', service: 'pulpo-worker' }))
    } catch {
      response.writeHead(503)
      response.end('unavailable')
    }
  })()
})
if (process.env.PULPO_WORKER_HEALTH_PORT) {
  healthServer.listen(Number(process.env.PULPO_WORKER_HEALTH_PORT), '0.0.0.0')
}

const shutdown = async (signal: string) => {
  if (stopping) return
  stopping = true
  console.info(JSON.stringify({ level: 'info', service: 'pulpo-worker', event: 'worker.stopping', signal }))
  clearInterval(concurrencyRefreshInterval)
  settingsSubscriber.disconnect()
  healthServer.close()
  // Stop all consumers from taking more jobs immediately, then drain them
  // together. Sequential close could keep accepting work during shutdown.
  await Promise.all(workers.map((worker) => worker.close()))
  await closeDiagnostics()
  process.exit(0)
}

process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
