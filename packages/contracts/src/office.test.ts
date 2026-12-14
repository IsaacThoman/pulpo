import { describe, expect, it } from 'vitest'
import { createFileDocSchema, fileNodeSchema } from './files.js'
import { mobileConfigSchema } from './index.js'
import {
  fileDocAssetSchema,
  fileExportQuerySchema,
  fileImportPreviewSchema,
  fileRenditionQuerySchema,
  fileRenditionStatusSchema,
  FILE_DOC_ASSET_MAX_BYTES,
  importOfficeFileSchema,
  isFileDocAssetSha256,
  officeDocKindVersionsSchema,
  publicOfficeSettingsSchema,
  reserveFileDocAssetSchema,
} from './office.js'

const ID = '00000000-0000-4000-8000-000000000001'
const SHA = 'a'.repeat(64)

function node(extra: Record<string, unknown> = {}) {
  return {
    id: ID, parentId: null, kind: 'doc', name: 'Report.docx', status: 'ready', mimeType: null, sizeBytes: 0,
    revision: 1, trashedAt: null, createdAt: '2026-12-14T00:00:00Z', updatedAt: '2026-12-14T00:00:00Z', ...extra,
  }
}

const mobileConfig = (files: Record<string, unknown>) => ({
  mobileApiVersion: 1,
  instance: { name: 'Pulpo', version: '1.0.0', publicUrl: 'https://pulpo.baby' },
  setupRequired: false,
  auth: { signupEnabled: true, pendingDetails: true, adminEmail: '', pendingMessage: 'Pending' },
  capabilities: { bearerSessions: true, realtime: true, chatDuplication: true, publicSharing: true, attachments: true, folders: true, files },
})

describe('Office contracts', () => {
  it('carries a document kind on nodes and shortcut targets, absent for older servers', () => {
    expect(fileNodeSchema.parse(node()).docKind).toBeUndefined()
    expect(fileNodeSchema.parse(node({ docKind: null })).docKind).toBeNull()
    expect(fileNodeSchema.parse(node({ docKind: 'spreadsheet' })).docKind).toBe('spreadsheet')
    expect(fileNodeSchema.safeParse(node({ docKind: 'sheet' })).success).toBe(false)
    const target = { kind: 'doc', id: ID, name: 'Deck.pptx', mimeType: null, systemRole: null, available: true, docKind: 'presentation' }
    expect(fileNodeSchema.parse(node({ kind: 'shortcut', target })).target?.docKind).toBe('presentation')
  })

  it('creates documents of a kind with matching names', () => {
    expect(createFileDocSchema.parse({ docKind: 'document' })).toEqual({ parentId: null, docKind: 'document' })
    expect(createFileDocSchema.safeParse({ docKind: 'document', name: 'Report.docx' }).success).toBe(true)
    expect(createFileDocSchema.safeParse({ docKind: 'spreadsheet', name: 'Budget.XLSX' }).success).toBe(true)
    expect(createFileDocSchema.safeParse({ docKind: 'document', name: 'Report.md' }).success).toBe(false)
    expect(createFileDocSchema.safeParse({ docKind: 'markdown', name: 'Report.docx' }).success).toBe(false)
    expect(createFileDocSchema.safeParse({ docKind: 'presentation', markdown: '# Hi' }).success).toBe(false)
    // Requests from clients before kinds keep their shape; the server checks those names itself.
    expect(createFileDocSchema.safeParse({ name: 'notes.txt', markdown: 'x' }).success).toBe(true)
    expect(createFileDocSchema.safeParse({ docKind: 'richtext' }).success).toBe(false)
  })

  it('advertises Office kinds in the mobile config, optionally', () => {
    const legacy = mobileConfigSchema.parse(mobileConfig({ enabled: true, docSchemaVersion: 2 }))
    expect(legacy.capabilities.files).toEqual({ enabled: true, docSchemaVersion: 2, urlImport: false, officeConversion: false })
    const current = mobileConfigSchema.parse(mobileConfig({
      enabled: true, docSchemaVersion: 2, docKinds: { document: 101, spreadsheet: 201, future: 401 }, officeConversion: true,
    }))
    expect(current.capabilities.files?.docKinds).toEqual({ document: 101, spreadsheet: 201 })
    expect(current.capabilities.files?.officeConversion).toBe(true)
    expect(officeDocKindVersionsSchema.safeParse({ document: 0 }).success).toBe(false)
  })

  it('defaults the web settings for servers without Office', () => {
    expect(publicOfficeSettingsSchema.parse({})).toEqual({ officeDocKinds: null, officeConversionEnabled: false })
    expect(publicOfficeSettingsSchema.parse({ officeDocKinds: { presentation: 301 }, officeConversionEnabled: true }))
      .toEqual({ officeDocKinds: { presentation: 301 }, officeConversionEnabled: true })
  })

  it('validates import previews and requests', () => {
    const preview = {
      kind: 'document', targetName: 'Report.docx', needsConverter: true,
      warnings: [{ code: 'renamed', message: 'Renamed to Report.docx' }, { code: 'converted', message: 'Converted from Word 97-2003' }],
      unsupported: [{ code: 'shown_as_image', message: 'SmartArt becomes a picture', count: 2 }],
      summary: '7 pages, 1 table',
    }
    expect(fileImportPreviewSchema.parse(preview)).toEqual(preview)
    expect(fileImportPreviewSchema.safeParse({ ...preview, kind: 'markdown' }).success).toBe(false)
    expect(fileImportPreviewSchema.safeParse({ ...preview, warnings: [{ code: '', message: 'x' }] }).success).toBe(false)
    expect(importOfficeFileSchema.parse({})).toEqual({})
    expect(importOfficeFileSchema.parse({ expectedChecksum: 'abc' })).toEqual({ expectedChecksum: 'abc' })
  })

  it('validates export and rendition requests', () => {
    expect(fileExportQuerySchema.parse({})).toEqual({ format: 'native' })
    expect(fileExportQuerySchema.parse({ format: 'csv', sheet: 'Q1' })).toEqual({ format: 'csv', sheet: 'Q1' })
    expect(fileExportQuerySchema.safeParse({ format: 'exe' }).success).toBe(false)
    expect(fileRenditionQuerySchema.parse({ format: 'pdf' })).toEqual({ format: 'pdf', retry: false })
    expect(fileRenditionQuerySchema.parse({ format: 'pdf', retry: '1' })).toEqual({ format: 'pdf', retry: true })
    expect(fileRenditionQuerySchema.safeParse({ format: 'pdf', retry: 'no' }).success).toBe(false)
    expect(fileRenditionQuerySchema.safeParse({ format: 'md' }).success).toBe(false)
    expect(fileRenditionStatusSchema.parse({ status: 'ready', url: '/api/files/x/rendition/pdf/content', truncated: true }).status).toBe('ready')
    expect(fileRenditionStatusSchema.safeParse({ status: 'done' }).success).toBe(false)
    expect(fileRenditionStatusSchema.parse({ status: 'failed', error: 'Locked', code: 'office_file_encrypted' }).code).toBe('office_file_encrypted')
    expect(fileRenditionStatusSchema.parse({ status: 'failed', code: 'office_converter_busy', retryAfterSeconds: 4 }).retryAfterSeconds).toBe(4)
  })

  it('validates asset reservations by content address', () => {
    expect(reserveFileDocAssetSchema.parse({ sha256: SHA, mimeType: 'image/png', sizeBytes: 10, width: 4, height: 3 }).sha256).toBe(SHA)
    expect(reserveFileDocAssetSchema.safeParse({ sha256: SHA.toUpperCase(), mimeType: 'image/png', sizeBytes: 10 }).success).toBe(false)
    expect(reserveFileDocAssetSchema.safeParse({ sha256: SHA, mimeType: 'image/png', sizeBytes: 0 }).success).toBe(false)
    expect(reserveFileDocAssetSchema.safeParse({ sha256: SHA, mimeType: 'image/png', sizeBytes: FILE_DOC_ASSET_MAX_BYTES + 1 }).success).toBe(false)
    expect(fileDocAssetSchema.safeParse({ sha256: SHA, mimeType: 'image/png', sizeBytes: 10, width: null, height: null, url: `/api/files/${ID}/assets/${SHA}` }).success).toBe(true)
    expect(isFileDocAssetSha256(SHA)).toBe(true)
    expect(isFileDocAssetSha256('../etc/passwd')).toBe(false)
  })
})
