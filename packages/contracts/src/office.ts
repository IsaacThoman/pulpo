import { z } from 'zod'
import { FILE_EXPORT_FORMATS, OFFICE_DOC_KINDS, type OfficeDocKind } from './doc-kinds.js'
import type { FileNode } from './files.js'

const schemaVersionSchema = z.number().int().positive()

/**
 * The Office kinds a server hosts as live documents, with the schema version it accepts for each.
 * A kind that is absent cannot be created, imported, or joined on this server; clients offer it
 * only when their bundled editor speaks the same version. Absent altogether: Markdown only.
 */
export const officeDocKindVersionsSchema = z.object(
  Object.fromEntries(OFFICE_DOC_KINDS.map((kind) => [kind, schemaVersionSchema.optional()])) as Record<OfficeDocKind, z.ZodOptional<typeof schemaVersionSchema>>,
)
export type OfficeDocKindVersions = z.infer<typeof officeDocKindVersionsSchema>

/**
 * Office capabilities as `/api/auth/settings` reports them to the web and desktop apps (the mobile
 * config carries the same under `capabilities.files`). Older servers omit both fields.
 */
export const publicOfficeSettingsSchema = z.object({
  /** See `officeDocKindVersionsSchema`; null when the server hosts Markdown documents only. */
  officeDocKinds: officeDocKindVersionsSchema.nullable().optional().default(null),
  /**
   * Whether the conversion service is configured and healthy: legacy and OpenDocument uploads can
   * be previewed and edited, and live documents downloaded as PDF from the server.
   */
  officeConversionEnabled: z.boolean().optional().default(false),
})
export type PublicOfficeSettings = z.infer<typeof publicOfficeSettingsSchema>

/**
 * Something an import changes or cannot keep, for the dialog before Edit. `code` lets clients word
 * known cases themselves (see `OFFICE_IMPORT_ISSUE_CODES`); `message` is the server's English
 * wording, for codes a client does not know. `count` is how many places it affects, when known.
 */
export const officeImportIssueSchema = z.object({
  code: z.string().min(1).max(64),
  message: z.string().max(500),
  count: z.number().int().nonnegative().optional(),
})
export type OfficeImportIssue = z.infer<typeof officeImportIssueSchema>

/** Issue codes clients may word themselves; servers can send others. */
export const OFFICE_IMPORT_ISSUE_CODES = [
  /** The file is renamed to the live extension (`Report.doc` → `Report.docx`). */
  'renamed',
  /** A legacy or OpenDocument file is converted to the Office format first. */
  'converted',
  /** Macros in a macro-enabled file are removed. */
  'macros_removed',
  /** A template becomes an ordinary document. */
  'template',
  /** A delimited text file becomes one sheet; it had no formatting, formulas, or other sheets. */
  'delimited',
  /** Content shown as a picture instead of being editable (SmartArt, charts, shapes, equations). */
  'shown_as_image',
  /** Content that is dropped. */
  'dropped',
  /** Fonts the editors do not have; text uses a similar font. */
  'fonts_substituted',
  /** Tracked changes are accepted; comments are kept. */
  'tracked_changes_accepted',
  /** Formulas whose functions the editor does not compute; their last values are kept. */
  'formulas_unsupported',
  /** Links to other workbooks or files keep their last values. */
  'external_links',
] as const
export type OfficeImportIssueCode = typeof OFFICE_IMPORT_ISSUE_CODES[number]

/** Dry run of Edit on an uploaded Office file (`GET /api/files/:id/import-preview`). */
export const fileImportPreviewSchema = z.object({
  kind: z.enum(OFFICE_DOC_KINDS),
  /** The name the live document will have, with the kind's extension (and a ` (n)` suffix if taken). */
  targetName: z.string(),
  /** Whether the upload goes through the conversion service first. */
  needsConverter: z.boolean(),
  /** Changes the import makes that keep the content (renaming, converting, substitutions). */
  warnings: z.array(officeImportIssueSchema),
  /** Content the editor cannot edit or keep. */
  unsupported: z.array(officeImportIssueSchema),
  /** One line about what was found, e.g. "12 pages, 3 tables, 4 images" (English). */
  summary: z.string(),
})
export type FileImportPreview = z.infer<typeof fileImportPreviewSchema>

/**
 * Edit on an uploaded Office file (`POST /api/files/:id/import`): turns it into a live document in
 * place. `expectedChecksum` is the upload's `contentChecksum` the preview was made from; the server
 * refuses with a conflict if the bytes changed since.
 */
export const importOfficeFileSchema = z.object({
  expectedChecksum: z.string().min(1).max(128).optional(),
})
export type ImportOfficeFile = z.input<typeof importOfficeFileSchema>

export interface FileImportResult {
  /** The same node, now a live document. */
  node: FileNode
  warnings: OfficeImportIssue[]
  unsupported: OfficeImportIssue[]
}

export const fileExportFormatSchema = z.enum(FILE_EXPORT_FORMATS)

/** `GET /api/files/:id/export`: `sheet` picks the sheet a CSV export holds (by name; default the first). */
export const fileExportQuerySchema = z.object({
  format: fileExportFormatSchema.default('native'),
  sheet: z.string().min(1).max(255).optional(),
})
export type FileExportQuery = z.input<typeof fileExportQuerySchema>

/** Derived files the server makes and caches: PDF previews, conversions, and thumbnails. */
export const FILE_RENDITION_FORMATS = ['pdf', 'docx', 'xlsx', 'pptx', 'png'] as const
export const fileRenditionFormatSchema = z.enum(FILE_RENDITION_FORMATS)
export type FileRenditionFormat = z.infer<typeof fileRenditionFormatSchema>

export const fileRenditionQuerySchema = z.object({
  format: fileRenditionFormatSchema,
  /** Explicit user-triggered retry of a retryable failure (`?retry=1`). */
  retry: z.enum(['1', 'true']).optional().transform((value) => value !== undefined),
})

/**
 * `GET /api/files/:id/rendition?format=`: asking queues a missing rendition. `unavailable` means it
 * cannot be made here (no conversion service, or a format it does not read); `failed` that making
 * it failed for this version of the file. `url` streams a ready one.
 */
export const fileRenditionStatusSchema = z.object({
  status: z.enum(['pending', 'ready', 'failed', 'unavailable']),
  url: z.string().optional(),
  /** Why it failed or is unavailable, in English. */
  error: z.string().optional(),
  /**
   * The reason as a code clients can word themselves (the `office_*` error codes, e.g.
   * `office_file_encrypted`, `office_converter_busy`); absent when the server doesn't know it.
   */
  code: z.string().max(64).optional(),
  /** A PDF that holds only the first pages of a long file. */
  truncated: z.boolean().optional(),
  /** Seconds to wait before another explicit retry is accepted (when throttled). */
  retryAfterSeconds: z.number().int().positive().optional(),
})
export type FileRenditionStatus = z.infer<typeof fileRenditionStatusSchema>

/** Images and other binary parts of documents and presentations, stored outside the Yjs state. */
export const FILE_DOC_ASSET_MAX_BYTES = 50 * 1024 * 1024

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, 'Expected a lowercase SHA-256 hex digest')

/**
 * Reserves a document asset (`POST /api/files/:docId/assets`). Assets are addressed by content, so
 * one already stored for the document is returned without an upload URL.
 */
export const reserveFileDocAssetSchema = z.object({
  sha256: sha256Schema,
  mimeType: z.string().min(1).max(255),
  sizeBytes: z.number().int().positive().max(FILE_DOC_ASSET_MAX_BYTES),
  width: z.number().int().positive().max(100_000).optional(),
  height: z.number().int().positive().max(100_000).optional(),
})
export type ReserveFileDocAsset = z.input<typeof reserveFileDocAssetSchema>

export const fileDocAssetSchema = z.object({
  sha256: sha256Schema,
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  /** `GET /api/files/:docId/assets/:sha256`, which needs the owner's session. */
  url: z.string(),
})
export type FileDocAsset = z.infer<typeof fileDocAssetSchema>

export interface FileDocAssetReservation {
  asset: FileDocAsset
  /** Null when the document already has these bytes: nothing to upload or confirm. */
  uploadUrl: string | null
  uploadHeaders: Record<string, string>
}

/** Whether a string is an asset's address: a lowercase SHA-256 hex digest. */
export function isFileDocAssetSha256(value: string): boolean {
  return sha256Schema.safeParse(value).success
}

/**
 * The upload a live Office document was imported from (`GET /api/files/:id/original`), kept for a
 * while after Edit so it can be downloaded (`…/original/content`) or restored next to the document
 * as an ordinary file (`POST …/original/restore`).
 */
export interface FileOriginalVersion {
  /** The upload's name, e.g. `Report.doc`. */
  name: string
  mimeType: string | null
  sizeBytes: number
  createdAt: string
  /** When the server deletes it. */
  expiresAt: string
}
