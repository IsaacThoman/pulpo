import { getTableName, is } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import * as schema from '../database/schema.js'
import { FULL_BACKUP_TABLES } from './backup-format.js'

// Every exclusion needs an explicit reason. New application tables must make a
// deliberate durability decision instead of silently disappearing on restore.
const excluded = {
  sessions: 'Existing sessions must be invalidated on recovery',
  passkey_ceremonies: 'Short-lived authentication challenges',
  mobile_passkey_auth_codes: 'Short-lived authentication exchanges',
  search_auth_codes: 'Short-lived authentication exchanges',
  billing_handoff_codes: 'Short-lived authentication exchanges',
  search_requests: 'Search timing diagnostics, kept only 30 days',
  password_reset_tokens: 'Short-lived password reset grants',
  user_totp_enrollments: 'Unfinished second-factor enrollment',
  codex_login_attempts: 'Unfinished provider login exchanges',
  provider_upstream_models: 'Rebuilt provider catalog cache',
  provider_health_checks: 'Live provider health probes',
  budget_reservations: 'Reservations belong to live generation jobs',
  budget_reservation_funders: 'Live generation reservation accounting',
  budget_reservation_allowance_funders: 'Live generation reservation accounting',
  budget_reservation_custom_funders: 'Live generation reservation accounting',
  export_jobs: 'Operational transfer jobs',
  backup_jobs: 'Operational transfer jobs',
  backup_blobs: 'Tracks offsite copies that outlive any restore of this database',
  restore_uploads: 'The active restore transfer must survive its own import',
  file_changes: 'Undo history and pending agent suggestions for Files; inline document suggestions are kept in file_docs',
  file_versions: 'Earlier and proposed contents of uploaded files, kept only for undo and review, and imported originals kept for 30 days',
  file_renditions: 'Derived previews and conversions of Files items, made again on demand',
}
const tables = (Object.values(schema) as unknown[]).filter((value): value is PgTable => is(value, PgTable))

describe('full backup schema coverage', () => {
  it('classifies every application table exactly once', () => {
    expect([...FULL_BACKUP_TABLES, ...Object.keys(excluded)].sort()).toEqual(tables.map(getTableName).sort())
    expect(new Set(FULL_BACKUP_TABLES).size).toBe(FULL_BACKUP_TABLES.length)
  })

  it('restores referenced tables before their dependents', () => {
    for (const table of tables) {
      const name = getTableName(table)
      const index = (FULL_BACKUP_TABLES as readonly string[]).indexOf(name)
      if (index < 0) continue
      for (const key of getTableConfig(table).foreignKeys) {
        const dependency = getTableName(key.reference().foreignTable)
        if (dependency === name) continue
        const dependencyIndex = (FULL_BACKUP_TABLES as readonly string[]).indexOf(dependency)
        expect(dependencyIndex, `${name} depends on ${dependency}`).toBeGreaterThanOrEqual(0)
        expect(dependencyIndex, `${name} depends on ${dependency}`).toBeLessThan(index)
      }
    }
  })
})
