import { encodePayloadRow } from '../database/lossless-json.js'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, eq, getTableName, inArray, is, ne, sql } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import type { BackupSnapshotManifest } from '@pulpo/contracts'
import * as schema from '../database/schema.js'
import { db } from '../database/client.js'
import { attachments, backupJobs, catalogIcons, fileDocAssets, fileNodes, fileRenditions, fileVersions, speechModels, users } from '../database/schema.js'
import { getBlobStore } from '../storage/index.js'
import { deleteRedisKeysByPattern } from '../redis-keys.js'
import { redis } from '../redis.js'
import { fillMissingUsernames } from '../profile/username.js'
import { markExpiredChatsForPurge, purgePendingChats } from '../chats/trash.js'
import {
  applyFullBackupCompatibilityDefaults,
  FULL_BACKUP_EXPLICIT_COLUMNS,
  FULL_BACKUP_TABLES,
  legacyChatFolderRows,
  OPTIONAL_TABLES_IN_LEGACY_BACKUPS,
  type FullBackupTable,
} from './backup-format.js'
import { stageBackupBlob, writeBackupArchive, type BackupArchiveEntry } from './backup-archive.js'
import { exportBackupDatabase } from './backup-export.js'
import { B2BackupStore } from './b2-backup-store.js'
import { ageRecipientDetails, readStoredBackupSettings, resolveBackupSettings } from './backup-settings.js'
import { createAgeEncryptionStream } from './backup-encryption.js'
import { ensureOffsiteBlobs } from './backup-blobs.js'
import { extractRestoreArchive, readSmallRestoreTable, restoreBatches, restoreRows, splitRestoreDatabase, type RestoreRow } from './restore-archive.js'
import { finishRestoreUpload, openRestoreUpload } from './restore-uploads.js'

const LOCK_SAFETY_MARGIN_MS = 3_600_000
const json = (value: unknown) => JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() : item)
const backupColumns = new Map((Object.values(schema) as unknown[]).filter((value): value is PgTable => is(value, PgTable))
  .map(table => [getTableName(table), getTableConfig(table).columns.filter(column => !column.generated).map(column => column.name)]))

/** Offsite locks are fixed when a job is queued; a run delayed past them must not upload. */
function assertLockAhead(lockedUntil: Date): void {
  if (lockedUntil.getTime() - Date.now() < LOCK_SAFETY_MARGIN_MS) {
    throw new Error('This backup was delayed past its retention window; the next scheduled run will replace it')
  }
}

export async function createFullBackup(jobId: string, finalAttempt = true): Promise<void> {
  const [job] = await db.select().from(backupJobs).where(eq(backupJobs.id, jobId)).limit(1)
  // A leftover queue entry must not revive a backup that already finished or was given up on.
  if (!job || (job.status !== 'queued' && job.status !== 'in_progress')) return
  await db.update(backupJobs).set({ status: 'in_progress', progress: 1, updatedAt: new Date() }).where(eq(backupJobs.id, jobId))
  const offsite = job.destination === 'backblaze_b2'
  const objectKey = offsite ? job.objectKey : `backups/${job.userId}/${job.id}.tar.gz`
  let temporaryDirectory: string | undefined
  let uploaded = false
  let offsiteStore: B2BackupStore | undefined
  let offsiteRecipient: string | undefined
  let offsiteRecipientFingerprint: string | undefined
  let offsitePrefix: string | undefined
  try {
    if (!objectKey) throw new Error('Backup object key is missing')
    if (offsite) {
      const settings = resolveBackupSettings(await readStoredBackupSettings())
      if (job.storageEndpoint !== settings.endpoint || job.storageBucket !== settings.bucket) {
        throw new Error('Backblaze destination changed while this backup was queued')
      }
      const recipient = ageRecipientDetails(settings.recipient)
      if (job.recipientFingerprint !== recipient.fingerprint) {
        throw new Error('Age recipient changed while this backup was queued')
      }
      if (!job.lockedUntil) throw new Error('Backup retention date is missing')
      assertLockAhead(job.lockedUntil)
      offsiteStore = new B2BackupStore(settings)
      offsiteRecipient = settings.recipient
      offsiteRecipientFingerprint = recipient.fingerprint
      offsitePrefix = settings.prefix
      const existing = await offsiteStore.head(objectKey)
      if (existing) {
        if (existing.jobId !== job.id || existing.recipientFingerprint !== recipient.fingerprint) {
          throw new Error('Backblaze object key is already occupied by another backup')
        }
        // An earlier attempt may have stopped before confirming the lock. Replace
        // an unlocked object; a locked one refuses deletion and fails the job.
        const store = offsiteStore
        const locked = await store.verifyRetention(objectKey, job.lockedUntil).then(() => true, async (error: unknown) => {
          await store.delete(objectKey).catch(() => { throw error })
          return false
        })
        if (locked) {
          await db.update(backupJobs).set({
            status: 'completed', progress: 100, archiveSizeBytes: existing.sizeBytes,
            completedAt: new Date(), error: null, updatedAt: new Date(),
          }).where(eq(backupJobs.id, jobId))
          return
        }
      }
    }
    try {
      await markExpiredChatsForPurge(new Date())
      await purgePendingChats()
    } catch (error) {
      console.warn(JSON.stringify({
        level: 'warn', service: 'pulpo-worker', event: 'backup.preflight_chat_cleanup_failed', jobId,
        error: error instanceof Error ? error.message : String(error),
      }))
    }
    temporaryDirectory = await mkdtemp(join(tmpdir(), 'pulpo-backup-'))
    const archivePath = join(temporaryDirectory, `${job.id}.tar.gz`)
    const uploadOffsite = async (lockedUntil: Date) => {
      if (!offsiteStore || !offsiteRecipient || !offsiteRecipientFingerprint) throw new Error('Offsite backup configuration is unavailable')
      const inputSize = (await stat(archivePath)).size
      await db.update(backupJobs).set({ progress: 92, updatedAt: new Date() }).where(eq(backupJobs.id, jobId))
      // putEncrypted releases the archive on failure, so nothing may fail between opening it and the upload.
      const encrypted = await createAgeEncryptionStream(createReadStream(archivePath), inputSize, offsiteRecipient)
      await offsiteStore.putEncrypted(objectKey, encrypted.body, encrypted.sizeBytes, job.id, offsiteRecipientFingerprint, lockedUntil)
      uploaded = true
      await db.update(backupJobs).set({
        status: 'completed', progress: 100, archiveSizeBytes: encrypted.sizeBytes,
        archiveChecksum: await encrypted.checksum, completedAt: new Date(), error: null, updatedAt: new Date(),
      }).where(eq(backupJobs.id, jobId))
    }
    const databasePath = join(temporaryDirectory, 'database.json')
    const { attachmentBlobs, avatarBlobRows, iconRows, speechBlobRows, fileBlobRows, fileAssetRows } = await db.transaction(async (tx) => {
      // Rows stream to disk: the whole database no longer fits in the worker's heap.
      const attachmentBlobs = await exportBackupDatabase(tx, databasePath, async (index) => {
        await db.update(backupJobs).set({ progress: Math.round(((index + 1) / FULL_BACKUP_TABLES.length) * 55), updatedAt: new Date() }).where(eq(backupJobs.id, jobId))
      })
      return {
        attachmentBlobs,
        avatarBlobRows: await tx.select({ objectKey: users.avatarObjectKey }).from(users).where(sql`${users.avatarObjectKey} is not null`),
        iconRows: await tx.select().from(catalogIcons),
        speechBlobRows: (await tx.select({ previews: speechModels.voicePreviews, assets: speechModels.voiceAssets }).from(speechModels)).flatMap(row => [...row.previews, ...row.assets.flatMap(asset => [asset.clone, asset.watermark].filter((blob): blob is NonNullable<typeof blob> => Boolean(blob)))]),
        fileBlobRows: await tx.select({ objectKey: fileNodes.objectKey, checksum: fileNodes.checksum }).from(fileNodes)
          .where(and(eq(fileNodes.kind, 'blob'), eq(fileNodes.status, 'ready'))),
        // Documents' assets are verified against their SHA-256 digest, as uploads are.
        fileAssetRows: await tx.select({ objectKey: fileDocAssets.objectKey, sha256: fileDocAssets.sha256 }).from(fileDocAssets)
          .where(eq(fileDocAssets.status, 'ready')),
      }
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
    const databaseSize = (await stat(databasePath)).size
    const blobRows = [
      ...attachmentBlobs,
      ...fileBlobRows.map(row => ({ objectKey: row.objectKey!, checksum: row.checksum })),
      ...fileAssetRows.map(row => ({ objectKey: row.objectKey, checksum: row.sha256 })),
      ...speechBlobRows.map(row => ({ objectKey: row.objectKey!, checksum: row.checksum })),
      ...avatarBlobRows.map((avatar) => ({ objectKey: avatar.objectKey!, checksum: null })),
      ...iconRows.flatMap((icon) => [
        { objectKey: icon.originalObjectKey, checksum: icon.originalChecksum },
        { objectKey: icon.monochromeLightObjectKey, checksum: icon.monochromeLightChecksum },
        { objectKey: icon.monochromeDarkObjectKey, checksum: icon.monochromeDarkChecksum },
      ]),
    ]
    if (offsite && job.format === 'snapshot') {
      if (!offsiteStore || !offsiteRecipient || !offsiteRecipientFingerprint || !offsitePrefix || !job.lockedUntil) throw new Error('Offsite backup configuration is unavailable')
      const lockedUntil = job.lockedUntil
      let reportedProgress = 55
      const { blobs, uploadedCount, uploadedBytes } = await ensureOffsiteBlobs({
        jobId,
        store: offsiteStore,
        destination: {
          endpoint: job.storageEndpoint!, bucket: job.storageBucket!, prefix: offsitePrefix,
          recipient: offsiteRecipient, recipientFingerprint: offsiteRecipientFingerprint,
        },
        lockedUntil,
        retentionMs: lockedUntil.getTime() - job.createdAt.getTime(),
        sources: blobRows,
        directory: temporaryDirectory,
        readSource: (key) => getBlobStore().getStream(key),
        onProgress: async (completed, total) => {
          const progress = 55 + Math.floor((completed / total) * 35)
          if (progress <= reportedProgress) return
          reportedProgress = progress
          await db.update(backupJobs).set({ progress, updatedAt: new Date() }).where(eq(backupJobs.id, jobId))
        },
      })
      console.info(JSON.stringify({
        level: 'info', service: 'pulpo-worker', event: 'backup.snapshot_blobs', jobId,
        referenced: blobs.length, uploaded: uploadedCount, uploadedBytes,
      }))
      // Cleanup may remove blobs once this lock passes, so never publish a snapshot that late.
      assertLockAhead(lockedUntil)
      const manifest: BackupSnapshotManifest = {
        format: 'pulpo-instance-snapshot', version: 1, createdAt: new Date().toISOString(), tables: [...FULL_BACKUP_TABLES], blobs,
      }
      await writeBackupArchive(archivePath, (async function* (): AsyncGenerator<BackupArchiveEntry> {
        yield { name: 'database.json', body: createReadStream(databasePath), sizeBytes: databaseSize }
        yield { name: 'manifest.json', body: Buffer.from(json(manifest)) }
      })())
      await uploadOffsite(lockedUntil)
      return
    }
    async function* archiveEntries(): AsyncGenerator<BackupArchiveEntry> {
      const blobs: Array<{ entry: string; objectKey: string; checksum: string }> = []
      const includedKeys = new Set<string>()
      yield { name: 'database.json', body: createReadStream(databasePath), sizeBytes: databaseSize }
      for (const [index, blob] of blobRows.entries()) {
        if (includedKeys.has(blob.objectKey)) continue
        includedKeys.add(blob.objectKey)
        const blobPath = join(temporaryDirectory!, `blob-${index}`)
        const metadata = await stageBackupBlob(blobPath, await getBlobStore().getStream(blob.objectKey), blob.checksum)
        const entry = `blobs/${Buffer.from(blob.objectKey).toString('base64url')}`
        blobs.push({ entry, objectKey: blob.objectKey, checksum: metadata.checksum })
        yield { name: entry, body: createReadStream(blobPath), sizeBytes: metadata.sizeBytes }
        await rm(blobPath)
        await db.update(backupJobs).set({ progress: 55 + Math.round(((index + 1) / Math.max(blobRows.length, 1)) * 35), updatedAt: new Date() }).where(eq(backupJobs.id, jobId))
      }
      const manifest = { format: 'pulpo-instance-backup', version: 1, createdAt: new Date().toISOString(), tables: FULL_BACKUP_TABLES, blobs }
      yield { name: 'manifest.json', body: Buffer.from(json(manifest)) }
    }
    const { sizeBytes: archiveSizeBytes, checksum: archiveChecksum } = await writeBackupArchive(archivePath, archiveEntries())
    if (offsite) {
      if (!job.lockedUntil) throw new Error('Offsite backup configuration is unavailable')
      await uploadOffsite(job.lockedUntil)
    } else {
      await getBlobStore().putStream(objectKey, createReadStream(archivePath), {
        contentType: 'application/gzip', contentLength: archiveSizeBytes, contentDisposition: 'attachment',
      })
      uploaded = true
      await db.update(backupJobs).set({
        status: 'completed', progress: 100, objectKey, archiveSizeBytes, archiveChecksum,
        expiresAt: new Date(Date.now() + 7 * 86_400_000), completedAt: new Date(), error: null, updatedAt: new Date(),
      }).where(eq(backupJobs.id, jobId))
    }
  } catch (error) {
    if (uploaded && !offsite && objectKey) await getBlobStore().delete(objectKey).catch(() => undefined)
    await db.update(backupJobs).set({
      status: finalAttempt ? 'failed' : 'queued',
      error: error instanceof Error ? error.message : 'Backup failed',
      updatedAt: new Date(),
    }).where(eq(backupJobs.id, jobId))
    throw error
  } finally {
    if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function restoreFullBackup(jobId: string): Promise<void> {
  const [job] = await db.select().from(backupJobs).where(eq(backupJobs.id, jobId)).limit(1)
  if (!job || job.status === 'completed') return
  await db.update(backupJobs).set({ status: 'in_progress', progress: 1, updatedAt: new Date() }).where(eq(backupJobs.id, jobId))
  const stagedKeys: string[] = []
  let directory: string | undefined
  let committed = false
  let importStarted = false
  try {
    directory = await mkdtemp(join(tmpdir(), 'pulpo-restore-'))
    const source = job.objectKey ? await getBlobStore().getStream(job.objectKey) : await openRestoreUpload(jobId)
    const { files, manifest, databasePath } = await extractRestoreArchive(source, directory, {
      size: job.archiveSizeBytes, checksum: job.archiveChecksum,
    })
    const tables = await splitRestoreDatabase(databasePath, directory)
    const optional = new Set<string>([
      'management_tokens', 'catalog_icons', 'user_totp_credentials', 'two_factor_recovery_codes',
      'friendships', 'user_blocks', ...OPTIONAL_TABLES_IN_LEGACY_BACKUPS,
    ])
    for (const table of FULL_BACKUP_TABLES) if (!tables.has(table) && !optional.has(table)) throw new Error(`Backup is missing ${table}`)
    const usernames = new Set<string>()
    let restoredAdminId: string | undefined
    for await (const user of restoreRows(tables.get('users'))) {
      if (user.role === 'admin' && typeof user.id === 'string') restoredAdminId ??= user.id
      if (typeof user.username === 'string' && user.username.trim()) usernames.add(user.username.trim().toLowerCase())
    }
    if (!restoredAdminId) throw new Error('Backup must contain at least one administrator')
    const settings = await readSmallRestoreTable(tables.get('application_settings'))
    const archivePolicy = await readSmallRestoreTable(tables.get('diagnostic_policy'))
    const restoredEpoch = Date.now()

    // Keep reference IDs/decisions only; detailed payloads stay on disk. This
    // preserves legacy logging defaults across separately streamed tables.
    const ocrPayloadLogs = new Set<string>()
    for await (const row of restoreRows(tables.get('ocr_attempts'))) {
      if (typeof row.request_log_id === 'string' && (row.request_payload != null || row.response_payload != null)) ocrPayloadLogs.add(row.request_log_id)
    }
    const logCapture = new Map<string, boolean>()
    const blobKeys = new Map<string, string>()
    const fileBlobKeys = new Set<string>()
    const rootFileNames = new Map<string, Set<string>>()
    for await (const row of restoreRows(tables.get('file_doc_assets'))) {
      if (typeof row.object_key === 'string') fileBlobKeys.add(row.object_key)
    }
    for await (const row of restoreRows(tables.get('file_nodes'))) {
      if (typeof row.object_key === 'string') fileBlobKeys.add(row.object_key)
      if (row.parent_id == null && row.trashed_at == null) {
        const owner = String(row.owner_user_id)
        rootFileNames.set(owner, (rootFileNames.get(owner) ?? new Set()).add(String(row.name).toLowerCase()))
      }
    }
    const legacyChatFolders = legacyChatFolderRows(await readSmallRestoreTable(tables.get('folders')), rootFileNames, randomUUID)
    for (const [index, blob] of manifest.blobs.entries()) {
      const file = files.get(blob.entry)!
      // Bound the filename even when the source key came from a previous
      // restore. Encoding the entire key grows it on every backup/restore cycle.
      const staged = `restored/${jobId}/${fileBlobKeys.has(blob.objectKey) ? 'files/' : ''}${createHash('sha256').update(blob.objectKey).digest('hex')}`
      // Record before writing so even an interrupted/partially successful put
      // is included in rollback cleanup.
      stagedKeys.push(staged)
      await getBlobStore().putStream(staged, createReadStream(file.path), { contentType: 'application/octet-stream', contentLength: file.size })
      blobKeys.set(blob.objectKey, staged)
      await db.update(backupJobs).set({ progress: 5 + Math.round(((index + 1) / Math.max(manifest.blobs.length, 1)) * 35), updatedAt: new Date() }).where(eq(backupJobs.id, jobId))
    }
    async function* compatibleRows(table: FullBackupTable): AsyncGenerator<RestoreRow> {
      for await (const row of restoreRows(tables.get(table))) {
        const data: Record<string, RestoreRow[]> = { [table]: [row], application_settings: settings, ...(table !== 'diagnostic_policy' ? { diagnostic_policy: archivePolicy } : {}) }
        if (table === 'users') {
          fillMissingUsernames([row], () => {
            let number: number
            do number = randomInt(1, 2_147_483_647)
            while (usernames.has(`pulpo${number}`))
            return number
          })
          usernames.add(String(row.username).toLowerCase())
        }
        if (table === 'request_logs') {
          data.ocr_attempts = ocrPayloadLogs.has(String(row.id)) ? [{ request_log_id: row.id, request_payload: true }] : []
        }
        applyFullBackupCompatibilityDefaults(data)
        // BullMQ/provider execution state is outside the archive. Keep partial
        // output, but terminate abandoned jobs so restored chats can send again.
        if ((table === 'responses' && ['queued', 'in_progress'].includes(String(row.status)))
          || ((table === 'agent_runs' || table === 'tool_executions') && ['queued', 'running'].includes(String(row.status)))) {
          row.status = 'cancelled'
          row.completed_at ??= new Date().toISOString()
          row.error ??= table === 'responses'
            ? { code: 'instance_restored', message: 'This response was interrupted by instance recovery.' }
            : 'This execution was interrupted by instance recovery.'
        }
        if (table === 'diagnostic_policy') row.epoch = restoredEpoch
        if (table === 'provider_diagnostics') {
          if (new Date(String(row.created_at)).getTime() + 90 * 86_400_000 <= Date.now()) continue
          row.payload_epoch = restoredEpoch
        }
        if (table === 'request_logs') logCapture.set(String(row.id), row.capture_detailed_payloads === true)
        if (table === 'ocr_attempts' && logCapture.get(String(row.request_log_id)) === false) {
          row.request_payload = null; row.response_payload = null
        }
        const blobFields = table === 'users' ? ['avatar_object_key'] : table === 'attachments' || table === 'file_nodes' || table === 'file_doc_assets' ? ['object_key']
          : table === 'speech_models' ? ['preview_object_key'] : table === 'catalog_icons' ? ['original_object_key', 'monochrome_light_object_key', 'monochrome_dark_object_key'] : []
        for (const field of blobFields) {
          if (row[field] == null) continue
          const replacement = blobKeys.get(String(row[field]))
          if (!replacement && (table === 'attachments' || table === 'file_nodes' || table === 'file_doc_assets') && row.status !== 'ready') continue
          if (!replacement) throw new Error(`Backup is missing a blob referenced by ${table}`)
          row[field] = replacement
        }
        if (table === 'speech_models') {
          const assets = row.voice_assets as Array<{ clone?: { objectKey: string }; watermark?: { objectKey: string } }>
          for (const clip of [...row.voice_previews as Array<{ objectKey: string }>, ...assets.flatMap(asset => [asset.clone, asset.watermark].filter((blob): blob is NonNullable<typeof blob> => Boolean(blob)))]) {
            const replacement = blobKeys.get(clip.objectKey)
            if (!replacement) throw new Error('Backup is missing a speech voice preview blob')
            clip.objectKey = replacement
          }
        }
        yield row
      }
      if (table === 'file_nodes') yield* legacyChatFolders
    }
    const oldAttachmentBlobs = await db.select({ key: attachments.objectKey }).from(attachments)
    const oldFileBlobs = await db.select({ key: fileNodes.objectKey }).from(fileNodes).where(sql`${fileNodes.objectKey} is not null`)
    // Kept versions of uploaded files and renditions are not in backups; the restore truncates
    // them with their files.
    const oldFileVersionBlobs = await db.select({ key: fileVersions.objectKey }).from(fileVersions)
    const oldFileAssetBlobs = await db.select({ key: fileDocAssets.objectKey }).from(fileDocAssets)
    const oldFileRenditionBlobs = await db.select({ key: fileRenditions.objectKey }).from(fileRenditions).where(sql`${fileRenditions.objectKey} is not null`)
    const oldAvatarBlobs = await db.select({ key: users.avatarObjectKey }).from(users).where(sql`${users.avatarObjectKey} is not null`)
    const oldIconRows = await db.select().from(catalogIcons)
    const oldSpeechBlobs = (await db.select({ previews: speechModels.voicePreviews, assets: speechModels.voiceAssets }).from(speechModels)).flatMap(row => [...row.previews, ...row.assets.flatMap(asset => [asset.clone, asset.watermark].filter((blob): blob is NonNullable<typeof blob> => Boolean(blob)))].map(clip => ({ key: clip.objectKey })))
    const oldBlobs = [
      ...oldAttachmentBlobs,
      ...oldFileBlobs.map(row => ({ key: row.key! })),
      ...oldFileVersionBlobs,
      ...oldFileAssetBlobs,
      ...oldFileRenditionBlobs.map(row => ({ key: row.key! })),
      ...oldSpeechBlobs.map(row => ({ key: row.key! })),
      ...oldAvatarBlobs.map((avatar) => ({ key: avatar.key! })),
      ...oldIconRows.flatMap((icon) => [
        { key: icon.originalObjectKey }, { key: icon.monochromeLightObjectKey }, { key: icon.monochromeDarkObjectKey },
      ]),
    ]
    importStarted = true
    await db.transaction(async (tx) => {
      // Offsite objects outlive this database. Keep their history so retained
      // snapshots stay tracked and are deleted, with their blobs, on schedule.
      const offsiteJobs = await tx.select().from(backupJobs).where(and(eq(backupJobs.destination, 'backblaze_b2'), ne(backupJobs.id, jobId)))
      await tx.delete(backupJobs).where(ne(backupJobs.id, jobId))
      await tx.execute(sql.raw(`truncate table ${[...FULL_BACKUP_TABLES].reverse().join(', ')} restart identity cascade`))
      // One final INSERT lets PostgreSQL validate self-referencing parents after
      // the whole tree exists, even when children precede parents across batches.
      await tx.execute(sql`create temporary table pulpo_restore_file_nodes (like file_nodes including defaults) on commit drop`)
      for (const [index, table] of FULL_BACKUP_TABLES.entries()) {
        for await (const batch of restoreBatches(compatibleRows(table))) await insertBackupRows(tx, table, batch)
        if (table === 'file_nodes') await tx.execute(sql`insert into file_nodes select * from pulpo_restore_file_nodes`)
        if (table === 'users') {
          await tx.insert(backupJobs).values({ ...job, userId: restoredAdminId!, status: 'in_progress', progress: 40, error: null, updatedAt: new Date() })
          const requesters = [...new Set(offsiteJobs.flatMap(offsiteJob => offsiteJob.userId ? [offsiteJob.userId] : []))]
          const restoredUsers = new Set(requesters.length
            ? (await tx.select({ id: users.id }).from(users).where(inArray(users.id, requesters))).map(user => user.id)
            : [])
          // Batch to stay under PostgreSQL's bind-parameter limit with years of history.
          for (let start = 0; start < offsiteJobs.length; start += 500) {
            await tx.insert(backupJobs).values(offsiteJobs.slice(start, start + 500).map(offsiteJob => ({
              ...offsiteJob, userId: offsiteJob.userId && restoredUsers.has(offsiteJob.userId) ? offsiteJob.userId : null,
            })))
          }
        }
        await tx.update(backupJobs).set({ progress: 40 + Math.round(((index + 1) / FULL_BACKUP_TABLES.length) * 55), updatedAt: new Date() }).where(eq(backupJobs.id, jobId))
      }
      await tx.execute(sql`select setval(pg_get_serial_sequence('file_doc_updates', 'seq'), coalesce((select max(seq) from file_doc_updates), 0) + 1, false)`)
      // A dispatch that already produced a response must not be sent twice.
      await tx.execute(sql`delete from queued_messages where status = 'dispatching'
        and exists (select 1 from responses where responses.id = queued_messages.dispatch_response_id)`)
      await tx.execute(sql`update queued_messages set status = 'pending', error = null where status = 'dispatching'`)
      const restoredLogging = settings.find(row => row.key === 'logging')?.value as { logDetailedPayloads?: boolean; payloadRetention?: string } | undefined
      const durations: Record<string, number> = { '1h': 3600, '24h': 86400, '7d': 604800, '30d': 2592000, '90d': 7776000 }
      await tx.execute(sql`insert into diagnostic_policy (id, epoch, enabled, retention_seconds, expired_before) values (1, ${restoredEpoch}, ${restoredLogging?.logDetailedPayloads === true}, ${restoredLogging?.payloadRetention === 'indefinite' ? null : durations[restoredLogging?.payloadRetention ?? '7d'] ?? 604800}, ${typeof archivePolicy[0]?.expired_before === 'string' ? archivePolicy[0].expired_before : null})
        on conflict (id) do update set epoch = excluded.epoch, enabled = excluded.enabled, retention_seconds = excluded.retention_seconds, expired_before = excluded.expired_before`)
      // Persist the completion marker with the imported data. A worker crash
      // after COMMIT must not cause BullMQ to import the same backup again.
      await tx.update(backupJobs).set({ status: 'completed', progress: 100, completedAt: new Date(), expiresAt: new Date(Date.now() + 7 * 86_400_000), updatedAt: new Date() }).where(eq(backupJobs.id, jobId))
    })
    committed = true
    // BullMQ shares Redis; preserve the active queue job when invalidating caches.
    await deleteRedisKeysByPattern(redis, 'pulpo:*')
    const restoredKeys = new Set(stagedKeys)
    for (const blob of oldBlobs) if (!restoredKeys.has(blob.key)) await getBlobStore().delete(blob.key).catch(() => undefined)
    await db.update(backupJobs).set({ status: 'completed', progress: 100, expiresAt: new Date(Date.now() + 7 * 86_400_000), updatedAt: new Date() }).where(eq(backupJobs.id, jobId))
  } catch (error) {
    // Once committed, the new database owns these blobs. A cache/cleanup error
    // must never remove the successfully restored attachments.
    let safeToRemoveStaged = !importStarted
    if (importStarted && !committed) {
      try {
        const [persisted] = await db.select({ status: backupJobs.status }).from(backupJobs).where(eq(backupJobs.id, jobId))
        committed = persisted?.status === 'completed'
        safeToRemoveStaged = Boolean(persisted && !committed)
      } catch { /* An unknown COMMIT outcome must retain potentially live blobs. */ }
    }
    if (!committed && safeToRemoveStaged) for (const key of stagedKeys) await getBlobStore().delete(key).catch(() => undefined)
    await db.update(backupJobs).set({
      status: committed ? 'completed' : 'failed', progress: committed ? 100 : undefined,
      error: committed ? 'Data restored, but post-restore cleanup failed' : error instanceof Error ? error.message : 'Restore failed',
      expiresAt: new Date(Date.now() + 7 * 86_400_000), updatedAt: new Date(),
    }).where(committed ? eq(backupJobs.id, jobId) : and(eq(backupJobs.id, jobId), ne(backupJobs.status, 'completed')))
    throw error
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined)
    if (!job.objectKey) await finishRestoreUpload(jobId).catch(() => undefined)
  }
}

async function insertBackupRows(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  table: FullBackupTable,
  rows: Array<Record<string, unknown>>,
): Promise<void> {
  rows = rows.map(row => encodePayloadRow(table, row))
  // Omit absent archive properties so PostgreSQL applies current defaults.
  // Explicit null remains null; malformed required values still fail atomically.
  const columns = FULL_BACKUP_EXPLICIT_COLUMNS[table] ?? backupColumns.get(table)!
  const groups = new Map<string, { columns: string[]; rows: typeof rows }>()
  for (const row of rows) {
    const present = columns.filter(column => Object.hasOwn(row, column))
    const key = present.join(', ')
    const group = groups.get(key) ?? { columns: present, rows: [] }
    group.rows.push(row); groups.set(key, group)
  }
  for (const group of groups.values()) {
    if (!group.columns.length) throw new Error(`Backup contains an empty ${table} row`)
    const target = table === 'file_nodes' ? 'pulpo_restore_file_nodes' : table
    const columnList = sql.join(group.columns.map(column => sql.identifier(column)), sql`, `)
    await tx.execute(sql`insert into ${sql.identifier(target)} (${columnList}) ${sql.raw(table === 'file_doc_updates' ? 'overriding system value' : '')}
      select ${columnList} from json_populate_recordset(null::${sql.identifier(table)}, ${json(group.rows)}::json)`)
  }
}
